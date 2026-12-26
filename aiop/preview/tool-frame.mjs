// 本機外框的平台工具確認（同平台外框：同樣的詢問、免詢問與取消規則、同一套顯示內容清理）。
// 框畫在項目頁之外；項目頁只拿得到 status。相依的函式由 frame.js 注入。

const API = '/_aiop/tool-confirmations/';
const API_TIMEOUT_MS = 30000;
const MIN_OPEN_SEC = 30; // 剩不到這麼多秒就不跳框
const BODY_CHARS = 80;
const BODY_LINES = 3;
const MARK = '⍰';

export const TOOL_NOTICE = {
  unknown: '確認結果不明，請先查看資料有沒有更新，再決定要不要重做',
  declined: '這筆動作已經取消，沒有執行',
  cancelUnknown: '取消結果不明，請查看項目裡的結果',
  declinedElsewhere: '這筆動作已在別處取消',
  approvedElsewhere: '這筆動作已在別處確認，無法取消',
  unreadable: '無法顯示這個動作的內容，已停止',
  loadFailed: '讀不到要確認的內容，請再試一次',
  gone: '這筆確認已經失效，請在項目裡重新操作',
  timeout: '超過確認時間，確認框已關閉',
  soon: '這筆確認快要過期，請在項目裡重新操作',
};

// 已經決定過的狀態 → 給項目的結果；approved 之後的狀態都讓項目自己去查結果
function settled(state) {
  if (['approved', 'running', 'done', 'not_done', 'unknown'].includes(state)) return 'approved';
  return state === 'declined' || state === 'expired' ? state : null;
}

async function api(doFetch, confirmId, decision) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), API_TIMEOUT_MS);
  try {
    const headers = { 'x-aip-confirm': '1' };
    if (decision) headers['content-type'] = 'application/json';
    const res = await doFetch(API + encodeURIComponent(confirmId), {
      method: decision ? 'POST' : 'GET', headers, body: decision ? JSON.stringify(decision) : undefined, signal: ac.signal,
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body: body !== null && typeof body === 'object' ? body : null };
  } catch (e) {
    return { status: 0, body: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 跑一次確認。回 status；null＝發起的頁面已經不在，不必回覆。
 * open(view, canRemember, expiresIn) 開框並等結果：{ remember }｜'cancel'｜'expired'｜'interrupted'
 */
export async function runToolConfirm({ item, confirmId, charge, open, current, notice, parseView, doFetch }) {
  const expired = (message) => { notice(message); return 'expired'; };
  const approve = async (auto) => {
    const sent = await api(doFetch, confirmId, { approve: true, auto });
    if (sent.status === 404) return expired(TOOL_NOTICE.gone);
    let state = sent.status === 200 ? settled(sent.body?.state) : null;
    if (!state) { // 不知道有沒有收到：再查一次，仍不明就不可當成已確認
      const again = await api(doFetch, confirmId);
      state = again.status === 200 ? settled(again.body?.state) : null;
      if (state !== 'approved' && state !== 'declined') return expired(TOOL_NOTICE.unknown);
    }
    if (state === 'declined') notice(TOOL_NOTICE.declinedElsewhere);
    if (state === 'expired') notice(TOOL_NOTICE.gone);
    return state;
  };
  const decline = async () => {
    let sent = await api(doFetch, confirmId, { approve: false, auto: false });
    let state = sent.status === 200 ? settled(sent.body?.state) : null;
    if (sent.status === 0 || sent.status >= 500 || (sent.status === 200 && !state)) {
      sent = await api(doFetch, confirmId);
      state = sent.status === 200 ? settled(sent.body?.state) : null;
      if (!state) notice(TOOL_NOTICE.cancelUnknown);
    }
    if (state !== 'approved') return 'declined';
    notice(TOOL_NOTICE.approvedElsewhere);
    return 'approved';
  };

  let got = await api(doFetch, confirmId);
  if (current() && (got.status === 0 || got.status >= 500)) got = await api(doFetch, confirmId);
  if (!current()) return null;
  if (got.status === 404) return expired(TOOL_NOTICE.gone);
  if (got.status !== 200) return expired(TOOL_NOTICE.loadFailed);
  const t = got.body;
  if (!t || typeof t.item !== 'string' || typeof t.tool !== 'string' || !t.tool || typeof t.can_remember !== 'boolean'
    || typeof t.state !== 'string' || !Number.isFinite(t.expires_in)) return expired(TOOL_NOTICE.unreadable);
  if (t.item !== item) return expired(TOOL_NOTICE.gone);
  if (t.state !== 'waiting') {
    const state = settled(t.state);
    if (state === 'approved') return state;
    return state === 'declined' ? (notice(TOOL_NOTICE.declined), state) : expired(TOOL_NOTICE.gone);
  }
  const view = parseView(t.view);
  if (!view) return expired(TOOL_NOTICE.unreadable);

  if (charge.blocked) { charge.blockedAgain(); return decline(); }
  const consent = { id: 'tool:' + t.tool, points: view.quote?.points ?? 0, usd: 0 };
  const approveOrForget = async (auto) => {
    const status = await approve(auto);
    if (status !== 'approved') charge.forget(consent.id);
    return status;
  };
  if (t.can_remember && charge.autoOk(consent) !== null) return approveOrForget(true);
  if (t.expires_in < MIN_OPEN_SEC) return expired(TOOL_NOTICE.soon);
  const answer = await open(view, t.can_remember, t.expires_in);
  if (answer === 'expired') return expired(TOOL_NOTICE.timeout);
  if (answer === 'interrupted' || answer === 'cancel') {
    charge.cancelled();
    return answer === 'interrupted' ? null : decline();
  }
  charge.accepted(consent, t.can_remember && answer.remember);
  return approveOrForget(false);
}

/** 確認框的 DOM：只用 textContent，資料一律當純文字。回傳關框函式 */
export function openToolDialog(doc, { itemName, view, canRemember, arm, win }, { accept, decline }) {
  const el = (tag, text, parent, cls) => {
    const n = doc.createElement(tag);
    n.textContent = text;
    if (cls) n.className = cls;
    parent?.append(n);
    return n;
  };
  const value = (parent, tag, text, cls = '') => el(tag, text.trim() === '' ? '（空白）' : text, parent, 'clip' + (cls && ' ' + cls));
  const body = (parent, text) => {
    const chars = Array.from(text).length;
    const long = chars > BODY_CHARS || text.split('\n').length > BODY_LINES;
    const p = el('p', text, parent, 'clip body' + (long ? ' closed' : ''));
    if (!long) return;
    const more = el('button', `展開全文（共 ${chars} 字）`, parent);
    more.type = 'button';
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => {
      const open = more.getAttribute('aria-expanded') !== 'true';
      more.setAttribute('aria-expanded', String(open));
      p.className = 'clip body' + (open ? '' : ' closed');
      more.textContent = open ? '收合' : `展開全文（共 ${chars} 字）`;
    });
  };
  const dialog = el('dialog', '');
  dialog.id = 'tooldialog';
  dialog.setAttribute('aria-labelledby', 'tooltitle');
  el('h2', view.title, dialog, 'clip').id = 'tooltitle';
  el('span', '示範資料', el('p', '本機預覽的平台工具是假的，不會碰到真實資料', dialog), 'demo');
  el('p', `「${itemName}」${view.lead}`, dialog, 'clip');
  if (view.account) el('p', `Google 帳號：${view.account.email}（${view.account.kind === 'company' ? '公司' : '個人'}）`, dialog, 'clip');
  if (view.hidden) el('p', `內容含有看不見的特殊字元（以 ${MARK} 標示）`, dialog);
  if (view.blocks.length) {
    const scroll = el('div', '', dialog, 'scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', '要確認的內容');
    for (const b of view.blocks) {
      if (b.type === 'note') { el('p', b.text, scroll, 'clip body'); continue; }
      if (b.type === 'diff') {
        const box = el('div', '', scroll, 'record');
        el('p', b.heading, box, 'clip');
        for (const [name, before, after] of b.rows) {
          el('p', name, box, 'clip');
          const dl = el('dl', '', box);
          el('dt', '改前', dl, 'clip'); value(dl, 'dd', before);
          el('dt', '改後', dl, 'clip'); value(dl, 'dd', after);
        }
        continue;
      }
      if (b.items.length > 1) el('p', `共 ${b.items.length} 筆，往下捲動可看全部`, scroll);
      for (const r of b.items) {
        const box = el('div', '', scroll, 'record');
        const head = el('p', '', box, 'clip');
        el('bdi', r.heading, head, 'clamp'); // 只限標題：後面的標記不能跟著被裁掉
        for (const tag of r.tags) el('span', tag, head, 'tag');
        const dl = el('dl', '', box);
        for (const [name, v] of r.fields) { el('dt', name, dl, 'clip'); value(dl, 'dd', v); }
        if (r.body) body(box, r.body);
      }
    }
  }
  if (view.quote) {
    el('p', `${view.quote.approx ? '約扣' : '扣'} ${Number(view.quote.points.toFixed(3))} 點`, dialog);
    el('p', '示範點數：本機不會真的扣款', dialog);
  }
  let box = null;
  if (canRemember) {
    const label = el('label', '', dialog);
    box = el('input', '', label);
    box.type = 'checkbox';
    label.append(' 這個頁面不再詢問');
  }
  const bar = el('div', '', dialog, 'bar');
  const cancel = el('button', '取消', bar);
  cancel.type = 'button';
  cancel.addEventListener('click', decline);
  const ok = el('button', view.action, bar);
  ok.type = 'button';
  const stopArm = arm(ok, doc, win, () => accept(box?.checked === true));
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); decline(); });
  dialog.addEventListener('close', decline);
  doc.body.append(dialog);
  dialog.showModal();
  cancel.focus();
  return () => { stopArm(); dialog.close(); dialog.remove(); };
}

/** 處理項目頁的 aiop.confirmTool */
export async function handleToolConfirm(msg, { doc, win, charge, parseView, arm, item, itemName, doFetch, notice, post }) {
  let dropped = false;
  let answer = null; // 框開著時才有
  const release = charge.claim(msg.id, () => { dropped = true; answer?.('interrupted'); });
  if (!release) return post({ aiop: 1, type: 'tool_confirm_result', id: msg.id, status: 'busy' });
  const open = (view, canRemember, expiresIn) => new Promise((resolve) => {
    let close = () => {};
    let timer;
    let done = false;
    answer = (a) => {
      if (done) return; // 已結束的框，按鈕不可再作用
      done = true;
      clearTimeout(timer);
      close();
      resolve(a);
    };
    // 「等人回來」與扣點框同一個：任一種框逾時後，兩種框都要使用者操作過才再跳
    if (charge.away) return answer('expired');
    timer = setTimeout(() => {
      // 瀏覽器回報不出使用者有沒有操作時，沒辦法等人回來：照取消計次
      if (!charge.startAway()) charge.cancelled();
      answer('expired');
    }, expiresIn * 1000);
    close = openToolDialog(doc, { itemName, view, canRemember, arm, win }, {
      accept: (remember) => answer({ remember }),
      decline: () => answer('cancel'),
    });
  });
  try {
    notice('');
    charge.sending(); // 收起扣點框的逾時說明：兩種說明不同時出現
    const status = await runToolConfirm({ item, confirmId: msg.confirmId, charge, open, current: () => !dropped, notice, parseView, doFetch });
    // 先放掉位子再回覆：頁面收到結果就可能接著要下一個
    release();
    if (status !== null && !dropped) post({ aiop: 1, type: 'tool_confirm_result', id: msg.id, status });
  } finally {
    release();
  }
}
