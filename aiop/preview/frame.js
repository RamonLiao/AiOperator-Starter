// 預覽外框：沙箱 iframe 與本機閘道之間的橋。權威檢查是 frame-guard.mjs 的 validateMessage。
// handleMessage 是純函式（依賴全由 deps 注入），方便不開瀏覽器測試。

const enc = new TextEncoder();
const FETCH_TIMEOUT_MS = 290000; // 整趟（送出＋讀完 body）時限：要比後端最壞的處理時間更長、又小於 bridge 的 300 秒；後端卡住時才釋放名額

// 鎖定切換只改 hash：解鎖用 '#'（空 fragment），讓瀏覽器做同文件 fragment 導覽，不重新載入 iframe
export function iframeSrcFor(base, locked) {
  return base + (locked ? '#locked' : '#');
}

function reply(deps, id, status, headers, body) {
  const msg = { aiop: 1, id, type: 'response', status, headers, body };
  deps.post(msg, body ? [body] : []);
}

function errorReply(deps, id, status, code) {
  const buf = enc.encode(JSON.stringify({ error: code })).buffer;
  reply(deps, id, status, { 'content-type': 'application/json' }, buf);
}

// 外框頁卸載（pagehide）時中止所有進行中的上傳；平台外框在 src 變更與卸載時也這樣做。
// iframe 重新載入不看 load 事件（新頁面可能在 load 前就已送出 upload），改由 bridge 的 hello 訊息觸發，見 handleMessage。
export function abortOnReload({ win, uploader }) {
  win.addEventListener('pagehide', () => uploader.abortAll());
}

// ---- 扣點確認（模擬平台外框：同樣的詢問、免詢問與取消規則，金額用 US$）----

export const CHARGE_CONFIRM_MS = 60000; // 確認框最多等多久，沒按就自動取消（不計入連續取消）
const ARM_MS = 500; // 框出現後這段時間內不收「確認扣點」（連點、打字中跳出）
const MAX_GAP_MS = 250; // 兩次焦點檢查相隔超過這麼久，中間可能離開過視窗而沒看到：當作離開過
const MAX_AUTO = 20; // 勾了不再詢問後最多連續免問幾次
const RETURN_POLL_MS = 200; // 逾時後多久看一次使用者回來操作了沒
const MAX_DECLINES = 3; // 連續取消這麼多次後不再跳框

// 閘道的報價標頭；id＝端點樣板（同一個動作的代號）。讀不懂回 null（當一般回應轉給頁面）
export function parseQuote(raw) {
  let v;
  try { v = JSON.parse(raw); } catch (e) { return null; }
  if (v === null || typeof v !== 'object') return null;
  const { id, usd: n, approx, extra, points } = v;
  const amountOk = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  if (typeof id !== 'string' || id === '' || !amountOk(n) || (points !== undefined && !amountOk(points))
    || typeof approx !== 'boolean' || typeof extra !== 'boolean') return null;
  return { id, usd: n, approx, extra, ...(points === undefined ? {} : { points }) };
}

// 確認框固定小字（逐字同平台外框）：項目改不了
const CHARGE_NOTE = '沒有成功完成時不扣項目費；如有使用平台的 AI、搜尋等能力，已使用的費用仍會計算';

export function quoteText(itemName, q, balanceUsd) {
  const points = q.points ?? 0;
  const charged = q.usd > 0 || points > 0;
  const line = q.approx ? '「' + itemName + '」這個動作約扣 ' + amount(points, q.usd) + '，依實際用量計算，可能略有增減'
    : !charged ? '「' + itemName + '」這個動作依實際用量扣點'
      : '「' + itemName + '」這個動作會扣 ' + amount(points, q.usd);
  return {
    line,
    extra: q.extra && charged ? '如有使用平台的 AI、搜尋等能力，費用另計' : '',
    note: charged ? CHARGE_NOTE : '',
    balance: '目前餘額 ' + (typeof balanceUsd === 'number' ? usd(balanceUsd) : '--'),
  };
}

// 同意只存在外框記憶體，不寫瀏覽器儲存、不告訴項目頁。
// showDialog(quote, { accept(remember), decline() }) 要回傳關框函式。
// activation()：使用者此刻有沒有在操作（點在項目頁裡也算，項目頁的程式偽造不了）；瀏覽器不支援回 undefined。
export function createCharge({ showDialog, confirmMs = CHARGE_CONFIRM_MS, now = Date.now, onBlocked = () => {}, onTimedOut = () => {}, activation = () => undefined }) {
  const remembered = new Map(); // 端點 id → { limit: { usd, points }, used }
  const running = new Map(); // 進行中的請求 id → { aborted }
  let declines = 0;
  let asking = null; // 開著的框：{ reqId, decline }
  let page = 0; // hello 之後，舊頁面的請求不可再詢問或重送
  let returnTimer; // 逾時後等使用者回來操作過才再問：不讓項目頁趁沒人時一直跳框
  const stopWaiting = () => { clearInterval(returnTimer); returnTimer = undefined; };
  const away = () => {
    if (returnTimer !== undefined && activation()) stopWaiting();
    return returnTimer !== undefined;
  };
  return {
    running,
    get page() { return page; },
    get asking() { return asking !== null; },
    get blocked() { return declines >= MAX_DECLINES; },
    // 逾時後等使用者回來操作過才再問；別種確認框共用同一個狀態，項目頁才不能改跳另一種框
    get away() { return away(); },
    // 回 false＝瀏覽器回報不出有沒有操作，不能等（會永遠問不出來），呼叫端照取消計次
    startAway() {
      if (activation() === undefined) return false;
      stopWaiting();
      returnTimer = setInterval(away, RETURN_POLL_MS);
      return true;
    },
    // 這次可能會扣點：先前逾時那次的「沒有扣點」不可留著
    sending() { onTimedOut(false); },
    // 免詢問 → 回同意上限並計次；較貴、沒勾過、已連續用滿 → null（要問）
    autoOk(q) {
      const c = remembered.get(q.id);
      if (!c || q.usd > c.limit.usd || (q.points ?? 0) > c.limit.points) return null;
      if (c.used >= MAX_AUTO) { remembered.delete(q.id); return null; }
      c.used++;
      return c.limit;
    },
    // 開框並等結果：同意回 true；取消、逾時回 false
    ask(reqId, q) {
      if (away()) return Promise.resolve(false);
      onTimedOut(false);
      return new Promise((resolve) => {
        const shownAt = now();
        let close = () => {};
        let timer;
        const mine = { reqId, decline: () => done(false) };
        const done = (accepted, remember, timedOut = false) => {
          if (asking !== mine) return; // 已結束的框，按鈕不可作用到後面那一個
          asking = null;
          clearTimeout(timer);
          close();
          if (accepted) {
            declines = 0;
            if (remember) remembered.set(q.id, { limit: { usd: q.usd, points: q.points ?? 0 }, used: 0 });
            else remembered.delete(q.id);
          } else if (timedOut) {
            if (activation() !== undefined) returnTimer = setInterval(away, RETURN_POLL_MS);
            onTimedOut(true);
          } else declines++;
          onBlocked(declines >= MAX_DECLINES);
          resolve(accepted);
        };
        asking = mine;
        // 瀏覽器回報不出使用者有沒有操作時，沒辦法等人回來：照取消計次
        timer = setTimeout(() => done(false, false, activation() !== undefined), confirmMs);
        close = showDialog(q, {
          accept: (remember) => { if (now() - shownAt >= ARM_MS) done(true, remember === true); },
          decline: mine.decline,
        });
      });
    },
    // 實扣超過同意值、或結果不明：這個動作下次再問
    forget(id) { remembered.delete(id); },
    // 頁面不再等這個請求：開著的框是它的 → 算一次取消（否則項目可以反覆「跳框→中止」）
    abort(reqId, tool = false) {
      if (tool) { if (asking?.reqId === reqId) asking.decline(); return; }
      const target = running.get(reqId);
      if (!target) return;
      target.aborted = true;
      if (asking?.reqId === reqId) asking.decline();
    },
    // hello 是項目頁自己就能送的訊息：只讓事情更嚴（開著的框算一次取消、收回不再詢問），不清取消計數
    // ---- 平台工具確認：與扣點確認共用「一次一個框」與取消計數 ----
    // 佔住位子（讀確認單起）；已經有框回 null。回傳的函式放掉位子，只有第一次回 true
    claim(reqId, drop) {
      if (asking !== null) return null;
      const mine = { reqId, decline: drop };
      asking = mine;
      return () => { if (asking !== mine) return false; asking = null; return true; };
    },
    cancelled() { declines++; onBlocked(declines >= MAX_DECLINES); },
    accepted(q, remember) {
      declines = 0;
      if (remember) remembered.set(q.id, { limit: { usd: q.usd, points: q.points }, used: 0 });
      else remembered.delete(q.id);
      onBlocked(false);
    },
    blockedAgain() { onBlocked(true); },
    hello() {
      page++;
      asking?.decline();
      remembered.clear();
    },
  };
}

// 回傳 'dropped' | 'resized' | 'replied' | 'upload' | 'upload_abort' | 'hello' | 'fetch_abort'
export async function handleMessage(event, deps) {
  if (event.source !== deps.iframeWindow) {
    deps.warn('外框丟棄來源不明的訊息');
    return 'dropped';
  }
  const data = event.data;
  const v = deps.validate(data, deps.item);
  if (!v.ok) {
    deps.warn('外框丟棄不合規的訊息:' + v.reason);
    // id 合法的 upload 失敗一定要回應（頁面等著結果、佔著上傳名額）：狀態碼與代碼由 validateMessage 給
    if (v.replyId !== undefined && typeof v.status === 'number') {
      errorReply(deps, v.replyId, v.status, v.reason);
      return 'replied';
    }
    // 帶 id 的 fetch 一定要回應，否則 iframe 內的請求會一直佔名額
    if (data && data.aiop === 1 && data.type === 'fetch' && typeof data.id === 'string' && data.id.length > 0 && data.id.length <= 64) {
      errorReply(deps, data.id, 400, v.reason);
      return 'replied';
    }
    return 'dropped';
  }
  const msg = v.msg;
  if (msg.type === 'tool_confirm') {
    // 先回 ack：頁面靠它分辨「使用者還在看」與「舊版外框不認得」
    deps.post({ aiop: 1, type: 'tool_confirm_ack', id: msg.id }, []);
    deps.toolConfirm(msg);
    return 'tool_confirm';
  }
  if (msg.type === 'tool_confirm_abort') {
    deps.charge.abort(msg.id, true);
    return 'tool_confirm_abort';
  }
  if (msg.type === 'resize') {
    deps.setHeight(msg.height);
    return 'resized';
  }
  // 上傳與 fetch 分開計（上傳同時數由 uploader 自己限制）；訊息已由 validateMessage 驗過，網址由外框自己組
  if (msg.type === 'upload') {
    deps.uploader.start(msg);
    return 'upload';
  }
  if (msg.type === 'hello') {
    deps.uploader.abortAll(); // 新頁面的 bridge 載入：舊頁面留下的上傳中止（abortAll 會回 499 aborted 給仍在的發起頁）
    deps.charge.hello();
    return 'hello';
  }
  if (msg.type === 'upload_abort') {
    deps.uploader.abort(msg.id);
    return 'upload_abort';
  }
  if (msg.type === 'fetch_abort') {
    deps.charge.abort(msg.id); // 不中止送往後端的請求：可能已在扣點
    return 'fetch_abort';
  }
  if (deps.inflight.n >= deps.maxInflight) {
    errorReply(deps, msg.id, 429, 'busy');
    return 'replied';
  }
  deps.inflight.n++;
  const { charge } = deps;
  const state = { aborted: false };
  charge.running.set(msg.id, state);
  const page = charge.page;
  const reject = (status, reason, message) =>
    reply(deps, msg.id, status, { 'content-type': 'application/json' }, enc.encode(JSON.stringify({ detail: { reason, message } })).buffer);
  const declined = () => reject(428, 'charge_declined', '已取消，沒有扣點');
  let ok; // 使用者同意的上限 { usd, points }
  let seen = null; // 這一次送出收到回應時的實扣；null＝沒收到回應
  const chatPost = deps.chat === true && msg.method === 'POST'; // 對話不帶同意，一樣可能已扣
  // 收回免詢問；舊頁面（hello 之前）的結果不動新頁面的同意
  const revoke = () => { if (ok !== undefined && page === charge.page) charge.forget(okId); };
  const recheck = () => { try { deps.onRecheck?.(); } catch (e) { /* 顯示用，不影響回應 */ } };
  let okId; // 同意的是哪個動作（報價的 id）

  // 沒收到回應標頭就斷線／逾時：後端可能已扣點
  const noResponse = () => {
    if (ok !== undefined) {
      revoke();
      try { deps.onUnknown?.(); } catch (e) { /* 顯示用，不影響回應 */ }
    } else if (chatPost) recheck();
  };

  // 送出一次。時限只涵蓋這一次，詢問使用者的時間不算在內
  const attempt = async () => {
    // X-Aiop-Frame：閘道只收外框發出的請求（跨站 POST 帶自訂標頭會被 preflight 擋下）
    // x-aip-charge-ask：外框會詢問使用者。項目自己的標頭早被 validateMessage 濾掉
    const headers = { ...msg.headers, 'x-aiop-frame': '1', 'x-aip-charge-ask': '1' };
    // 同意只對框裡那個動作有效：閘道比對 id，重送時換了動作就不算同意
    if (ok !== undefined) {
      headers['x-aip-charge-ok'] = String(ok.usd);
      if (ok.points > 0) headers['x-aip-charge-ok-points'] = String(ok.points);
      headers['x-aip-charge-id'] = encodeURIComponent(okId);
      try { deps.onSend?.(); } catch (e) { /* 顯示用，不影響回應 */ }
    }
    if (ok !== undefined || chatPost) charge.sending();
    const init = { method: msg.method, headers, credentials: 'omit' };
    if (msg.body !== null && msg.method !== 'GET') init.body = msg.body;
    const ac = new AbortController();
    init.signal = ac.signal;
    const ms = typeof deps.timeoutMs === 'number' ? deps.timeoutMs : FETCH_TIMEOUT_MS;
    // 同一個計時器涵蓋「送出＋讀完 body」全程：後端先回標頭、body 卻不結束，一樣要逾時並釋放名額
    let timer;
    seen = null;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => { ac.abort(); rej(new Error('timeout')); }, ms);
    });
    try {
      const work = (async () => {
        const res = await deps.doFetch(msg.path, init);
        const charged = readCharge(res, deps); // 在讀 body 之前：body 讀不完，錢一樣扣了
        seen = charged;
        if (charged.usd > 0 || charged.points > 0) {
          // 金額取 6 位再比：浮點誤差不算超過
          if (ok !== undefined && (Number(charged.usd.toFixed(6)) > ok.usd || charged.points > ok.points)) revoke();
        } else if (res.status >= 500 && (ok !== undefined || chatPost)) {
          // 中間層逾時會自己回 5xx，後端可能仍在執行並扣點；也可能沒扣，所以不下結論
          revoke();
          recheck();
        }
        const headers = {};
        for (const h of deps.responseHeaders) {
          const val = res.headers.get(h);
          if (val !== null && val !== undefined) headers[h] = val;
        }
        const body = res.status === 204 || res.status === 304 ? null : await res.arrayBuffer();
        return { res, headers, body };
      })();
      work.catch(() => {}); // 逾時後它才失敗時不要變成 unhandled rejection
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
  const notify = (success) => {
    try { deps.onReply?.({ method: msg.method, ok: success, ...(ok === undefined ? {} : { confirmed: true }) }); } catch (e) { /* 顯示用，不影響回應 */ }
  };

  try {
    let got = await attempt();
    // 免詢問只用在第一次：重送後又要確認（費率剛變）一定問人，不會自己一直重送
    for (let first = true; ; first = false) {
      const quote = got.res.status === 428 ? parseQuote(got.res.headers.get('x-aip-charge-quote')) : null;
      if (!quote) break;
      if (page !== charge.page || state.aborted) { declined(); return 'replied'; }
      if (charge.asking) { reject(429, 'paid_in_flight', '同一帳號已有計費工作進行中，請稍候'); return 'replied'; }
      if (charge.blocked) { declined(); return 'replied'; }
      let agreed = first ? charge.autoOk(quote) : null;
      if (agreed === null) {
        if (!(await charge.ask(msg.id, quote)) || page !== charge.page) { declined(); return 'replied'; }
        agreed = { usd: quote.usd, points: quote.points ?? 0 };
      }
      ok = agreed;
      okId = quote.id;
      got = await attempt();
    }
    reply(deps, msg.id, got.res.status, got.headers, got.body);
    notify(got.res.ok);
  } catch (e) {
    errorReply(deps, msg.id, e instanceof Error && e.message === 'timeout' ? 504 : 502, 'frame_fetch_failed'); // 逾時 504，其他失敗 502
    if (ok !== undefined) notify(false); // 同意過的請求可能已扣點：顯示要更新
    if (seen === null) noResponse();
  } finally {
    deps.inflight.n--;
    charge.running.delete(msg.id);
  }
  return 'replied';
}

// 「本次扣點：US$x（項目 y＋平台能力 z）」；last 為 null（還沒有 paid 結算）→ 空字串
const usd = (n) => 'US$' + String(Number(n.toFixed(6)));
// 固定點數與美元分開列
const amount = (points, n) => (points > 0 ? String(Number(points.toFixed(3))) + ' 點' + (n > 0 ? '＋' + usd(n) : '') : usd(n));
export function chargeText(last) {
  if (!last || typeof last.chargedUsd !== 'number') return '';
  const own = last.points > 0 ? amount(last.points, 0) : usd(last.estUsd);
  return '本次扣點：' + amount(last.points ?? 0, last.chargedUsd) + '（項目 ' + own + '＋平台能力 ' + usd(last.capUsd) + '）';
}

// 外框「本次」文字：只描述本頁最近一次 paid 請求；outcome 為 null（本頁還沒有 paid 請求）→ 空字串
const BLOCK_WHY = {
  insufficient_points: '點數不足',
  paid_in_flight: '已有計費工作進行中',
  charge_unavailable: '暫時無法扣點',
  payload_too_large: '資料太大',
  pricing_missing: '暫時無法計算用量',
};
// page＝本頁已扣的金額與次數：扣到第二次起加「本頁累計」（同平台頁首）；出現後不因這次沒扣而消失
const cumulative = (page) => (page.count >= 2 && (page.total > 0 || page.points > 0) ? '本頁累計 ' + amount(page.points ?? 0, page.total) : '');
const withCumulative = (text, page) => [text, cumulative(page)].filter(Boolean).join('・');
export function outcomeText(oc, page = { total: 0, points: 0, count: 0 }) {
  if (!oc) return '';
  if (oc.type === 'blocked') return withCumulative('本次未扣點（' + (BLOCK_WHY[oc.reason] ?? '被擋下') + '）', page);
  const last = oc.last;
  if (!last || typeof last.chargedUsd !== 'number') return '';
  if (oc.gate && last.chargedUsd === 0) return withCumulative('本次未扣點（' + (BLOCK_WHY[oc.gate] ?? '結果未提供') + '）', page);
  const t = chargeText(last);
  const own = last.capEstimated ? t.replace(/）$/, '，能力費為估價）') : t;
  return withCumulative(own, page);
}

// 標題列餘額：本機預覽一律用美元（與用量 API 的 leftusd 同單位）；正式平台顯示的是點數，換算由平台處理
export function balanceText(balanceUsd) {
  return typeof balanceUsd === 'number' ? '可用餘額 ' + usd(balanceUsd) : '';
}

// 閘道在這一次回應上給的實扣金額、固定點數與明細（後端的同名標頭已被閘道丟掉）。回傳 { usd, points }
function readCharge(res, deps) {
  const positive = (name) => { const n = Number(res.headers.get(name)); return Number.isFinite(n) && n > 0 ? n : 0; };
  const charged = { points: 0, usd: 0 };
  try {
    charged.usd = positive('x-aip-charged');
    charged.points = positive('x-aip-charged-points');
    if (charged.usd > 0 || charged.points > 0) deps.onCharged?.(charged.usd, charged.points);
    const outcome = res.headers.get('x-aiop-outcome');
    if (outcome) deps.onOutcome?.(JSON.parse(outcome));
  } catch (e) { /* 顯示用，不影響回應 */ }
  return charged;
}

// 平台判定「寫入成功」：回應 ok 且方法不是 GET／HEAD→ 才重抓餘額
export function isWriteOk(method, ok) {
  const m = String(method).toUpperCase();
  return ok === true && m !== 'GET' && m !== 'HEAD';
}


// 頁首的餘額、「本次」與本頁累計：只算這個外框自己收到的回應；重新整理整頁才歸零（hello 不歸零）
// 立即之外，再於這些時間點各抓一次餘額（閘道可能還在結算；時點同平台）
const RECHECK_AT_MS = [10000, 60000, 180000];
export function createStatusView({ getStatus, showPoints, showLast, later = setTimeout, clearLater = clearTimeout, win = globalThis.window }) {
  // 重抓序號（同平台）：比已顯示的舊就丟掉；較新的那次失敗時，較早的有效值照樣顯示
  let seq = 0;
  let reported = 0;
  let stop = () => {}; // 停掉目前那一組排程（同時只有一組）
  let balance = null; // 確認框顯示用
  const page = { total: 0, points: 0, count: 0 };
  // 回傳 true＝這次沒讀到，而且沒有更新的值蓋過它
  async function readPoints() {
    const mine = ++seq;
    const s = await getStatus();
    if (mine <= reported) return false;
    if (!s) return true;
    reported = mine;
    balance = s.balanceUsd;
    showPoints(balanceText(balance));
    return false;
  }
  // 一次性的讀取失敗（例如剛好離線）→ 走分次重抓。排程裡的讀取用 readPoints，不會自己一直重排
  async function refreshPoints() {
    if (await readPoints()) recheck();
  }
  function stopRecheck() {
    stop();
    stop = () => {};
  }
  function recheck() {
    stopRecheck();
    const timers = RECHECK_AT_MS.map((ms, i) => later(() => {
      readPoints();
      if (i === RECHECK_AT_MS.length - 1) stopRecheck();
    }, ms));
    win?.addEventListener('online', readPoints);
    stop = () => {
      for (const t of timers) clearLater(t);
      win?.removeEventListener('online', readPoints);
    };
    readPoints();
  }
  return {
    get balance() { return balance; },
    recheck,
    stopRecheck,
    start: refreshPoints,
    // 有實扣就累加並重抓餘額（同平台：不看回應成敗）
    onCharged(chargedUsd, chargedPoints = 0) {
      page.total += chargedUsd;
      page.points += chargedPoints;
      page.count += 1;
      refreshPoints();
    },
    onOutcome(oc) { showLast(outcomeText(oc, page)); },
    // 同意扣點後送出：上一次的「本次」與「請看餘額」不可留著當成這次的結果
    onSend() { showLast(cumulative(page)); },
    // 同意扣點後沒收到結果：不猜金額
    onUnknown() {
      showLast(withCumulative('扣點結果請看餘額', page));
      recheck();
    },
    // 沒有扣點標頭的寫入成功、同意扣點後的請求也重抓（同平台：預扣不顯示、扣款後才變）
    onReply(r) {
      if (r.confirmed || isWriteOk(r.method, r.ok)) refreshPoints();
    },
  };
}

// 兩種確認框（扣點、平台工具）共用的防誤按。
// 框真的畫出來（第二個 frame）再過 ARM_MS 才收確認；從開框起算會把主執行緒被佔住、還沒畫出來的時間也算進去。
// 另外比對點擊發生的時間：卡頓時排隊的舊點擊，處理到時按鈕可能已經啟用。
// 整個視窗失焦後回來、分頁回前景時重新起算：項目頁可開小視窗蓋住框騙使用者連按兩下，關掉後第二下會落在確認鈕上。
// 逐 frame 看 hasFocus，不用 window 的 focus 事件：焦點從 iframe 回到外框也會觸發，項目頁一直搶焦點就永遠按不到確認。
// 回傳清理函式（停掉逐 frame 檢查、計時器與 visibilitychange），關框時一定要呼叫
export function armButton(button, doc, win, onAccept) {
  let armedFrom = Infinity;
  let raf = 0;
  let frames = 0;
  let away = false;
  let last = -Infinity; // 上一次逐 frame 檢查的時間
  let armTimer;
  const disarm = () => {
    win.clearTimeout(armTimer);
    armedFrom = Infinity;
    frames = 0;
    button.disabled = true;
  };
  const tick = () => {
    raf = win.requestAnimationFrame(tick);
    const now = win.performance.now();
    if (now - last > MAX_GAP_MS) disarm();
    last = now;
    if (!doc.hasFocus()) {
      if (!away) { away = true; disarm(); }
      return;
    }
    away = false;
    if (frames < 2 && ++frames === 2) {
      armedFrom = now + ARM_MS;
      armTimer = win.setTimeout(() => { button.disabled = false; }, ARM_MS);
    }
  };
  const onVisible = () => { if (doc.visibilityState === 'visible') disarm(); };
  disarm();
  raf = win.requestAnimationFrame(tick);
  doc.addEventListener('visibilitychange', onVisible);
  // 點擊可能比下一次檢查先處理到，所以按下的當下也要看焦點與「上次檢查是不是太久以前」
  button.addEventListener('click', (e) => {
    if (e.timeStamp >= armedFrom && doc.hasFocus() && win.performance.now() - last <= MAX_GAP_MS) onAccept();
  });
  return () => {
    win.cancelAnimationFrame(raf);
    doc.removeEventListener('visibilitychange', onVisible);
    disarm();
  };
}

// 確認框的 DOM（畫在外框，項目頁在沙箱裡碰不到；只放平台文字與項目名稱）。回傳關框函式。
// 每次開一個新元素，舊按鈕跟著丟掉
export function openChargeDialog(doc, t, { accept, decline }, win = doc.defaultView) {
  const el = (tag, text, parent) => {
    const n = doc.createElement(tag);
    n.textContent = text;
    parent?.append(n);
    return n;
  };
  const dialog = el('dialog', '');
  dialog.id = 'chargedialog';
  dialog.setAttribute('aria-labelledby', 'chargetitle');
  dialog.setAttribute('aria-describedby', 'chargedesc');
  el('h2', '確認扣點', dialog).id = 'chargetitle';
  const desc = el('div', '', dialog);
  desc.id = 'chargedesc';
  for (const line of [t.line, t.extra, t.note, t.balance]) if (line) el('p', line, desc);
  const label = el('label', '', dialog);
  const box = el('input', '', label);
  box.type = 'checkbox';
  label.append(' 這個頁面不再詢問');
  const bar = el('div', '', dialog);
  bar.className = 'bar';
  const cancel = el('button', '取消', bar);
  cancel.type = 'button';
  cancel.addEventListener('click', decline);
  const ok = el('button', '確認扣點', bar);
  ok.type = 'button';
  const stopArm = armButton(ok, doc, win, () => accept(box.checked));
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); decline(); }); // Esc
  dialog.addEventListener('close', decline); // 瀏覽器強制關框（連按 Esc）也當取消
  doc.body.append(dialog);
  dialog.showModal();
  cancel.focus();
  // 先 close() 再移除：瀏覽器才會把焦點還給開框前的項目頁。close 事件此時已不算數（詢問已結束）
  return () => { stopArm(); dialog.close(); dialog.remove(); };
}

// 外框頁的接線；參數只給測試換掉瀏覽器的東西
export async function boot({ doc = document, win = window, load = (p) => import(p), doFetch = (p, init) => fetch(p, init) } = {}) {
  const { validateMessage, MAX_INFLIGHT, RESPONSE_HEADERS } = await load('/_aiop/frame-guard.mjs');
  const cfg = JSON.parse(doc.getElementById('aiop-cfg').textContent);
  const iframe = doc.getElementById('vendor');
  doc.getElementById('title').textContent = cfg.title;
  if (cfg.mode === 'dev') doc.getElementById('devbanner').hidden = false;

  const lastEl = doc.getElementById('lastcharge');
  const pointsEl = doc.getElementById('points');
  const getStatus = async () => {
    try { const r = await doFetch('/_aiop/ledger/status'); return r.ok ? await r.json() : null; } catch (e) { return null; }
  };
  const blockedEl = doc.getElementById('chargeblocked');
  const timeoutEl = doc.getElementById('chargetimeout');
  doc.getElementById('chargereload').addEventListener('click', () => win.location.reload());
  const view = createStatusView({ getStatus, showPoints: (t) => { pointsEl.textContent = t; }, showLast: (t) => { lastEl.textContent = t; }, win });
  win.addEventListener('pagehide', view.stopRecheck);
  await view.start();
  iframe.src = cfg.iframeSrc;

  let locked = false;
  const lock = doc.getElementById('lock');
  lock.addEventListener('click', () => {
    locked = !locked;
    lock.textContent = locked ? '鎖定狀態：開' : '鎖定狀態：關';
    // 只變 hash，iframe 不會重新載入；頁面內 hashchange 會處理
    iframe.src = iframeSrcFor(cfg.iframeSrc, locked);
  });

  // 上傳：外框代傳。XHR 為了上傳進度；X-Aiop-Frame 讓閘道只收外框自己發的請求（同 fetch）
  const { createUploader } = await load('/_aiop/upload-core.mjs');
  const uploader = createUploader({
    item: cfg.item,
    url: '/v1/vendor-files/' + cfg.item + '/upload',
    headers: () => ({ 'x-aiop-frame': '1' }),
    post: (msg, transfer) => iframe.contentWindow.postMessage(msg, '*', transfer),
    makeXhr: () => new XMLHttpRequest(),
  });
  abortOnReload({ win, uploader });

  const showDialog = (quote, actions) => openChargeDialog(doc, quoteText(cfg.displayName || cfg.title, quote, view.balance), actions);

  const inflight = { n: 0 };
  const noticeEl = doc.getElementById('toolnotice');
  const notice = (text) => { noticeEl.textContent = text; noticeEl.hidden = text === ''; };
  let toolTimeoutText; // 工具框的逾時說明；下一次開扣點框或送出時收起
  // 第一次用到平台工具才載入
  const toolConfirm = async (msg) => {
    const [{ parseView }, { handleToolConfirm, TOOL_NOTICE }] = await Promise.all([load('/_aiop/tool-view.mjs'), load('/_aiop/tool-frame.mjs')]);
    toolTimeoutText = TOOL_NOTICE.timeout;
    await handleToolConfirm(msg, {
      doc, win, charge: deps.charge, parseView, arm: armButton, item: cfg.item, itemName: cfg.displayName || cfg.title, doFetch, notice,
      post: (m) => iframe.contentWindow.postMessage(m, '*'),
    });
  };
  const deps = {
    charge: createCharge({ showDialog,
      onBlocked: (on) => { blockedEl.hidden = !on; },
      onTimedOut: (on) => {
        timeoutEl.hidden = !on;
        if (noticeEl.textContent === toolTimeoutText) notice('');
      },
      activation: () => win.navigator?.userActivation?.isActive,
    }),
    toolConfirm: (msg) => { toolConfirm(msg).catch((e) => console.warn('平台工具確認失敗:' + (e?.name ?? 'Error'))); },
    uploader,
    get iframeWindow() { return iframe.contentWindow; },
    item: cfg.item,
    validate: validateMessage,
    maxInflight: MAX_INFLIGHT,
    responseHeaders: RESPONSE_HEADERS,
    inflight,
    doFetch,
    post: (msg, transfer) => iframe.contentWindow.postMessage(msg, '*', transfer),
    setHeight: (h) => { iframe.style.height = Math.ceil(h) + 'px'; },
    warn: (m) => console.warn(m),
    onCharged: view.onCharged,
    onOutcome: view.onOutcome,
    onReply: view.onReply,
    onSend: view.onSend,
    onUnknown: view.onUnknown,
    onRecheck: view.recheck,
    chat: cfg.chat === true,
  };
  win.addEventListener('message', (ev) => { handleMessage(ev, deps).then(() => {}, () => {}); });
}

if (typeof document !== 'undefined') boot();
