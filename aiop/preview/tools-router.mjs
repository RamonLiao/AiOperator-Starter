// 本機的平台工具：GET /v1/tools、POST /v1/tools/call、確認單，以及給外框的確認 API。
// 回應格式、錯誤碼、上限照平台；工具本身是假的（tools-demo.mjs）。兩邊用 tests/contract/tools/confirm.cases.json 對齊。
// 確認單只在記憶體，重啟預覽就全部失效（同平台重啟）。
import crypto from 'node:crypto';
import { DEMO_ONLY, MAX_FILES, MAX_PHOTO_BYTES, Refuse, checkSchema, createDemo, loadCatalog } from './tools-demo.mjs';

export const TTL_MS = 600_000; // 開單→開始執行；完成→結果保留
export const LIMITS = {
  calls: 60, lists: 20, inflight: 4, uploads: 2, // 一次請求 60 次呼叫、20 次清單、同時 4 個；帶檔案收檔加執行最多 2 個（收檔同時 1 個）
  pendingPerItem: 5, perUser: 60, total: 500, ticketBytes: 1024 * 1024, userBytes: 8 * 1024 * 1024,
  body: 64 * 1024 * 1024, bodyMs: 30_000, argsDepth: 32,
};

// 代碼 → [HTTP 狀態, 訊息]（同平台）
const ERRORS = {
  tools_not_declared: [403, '這個項目沒有宣告使用平台工具'],
  tool_not_allowed_here: [403, '這個端點不能使用需要確認的工具'],
  tools_disabled: [403, '平台工具目前停用中'], // 以下 6 個本機回不出來；表和平台一致（有測試比對）
  item_not_enabled: [403, '公司沒有開通這個工具所屬的項目'],
  review_not_supported: [403, '審核身分不執行平台工具'],
  in_progress: [409, '正在執行中，請稍後再用同一個編號查詢'],
  content_changed: [409, '內容在確認之後有變動，沒有執行，請重新操作'],
  unavailable: [503, '暫時無法確認項目權限，請稍後再試'],
  scope_not_allowed: [403, '只有公司管理員能讀取其他人的資料'],
  unknown_tool: [404, '沒有這個工具，或還沒開通'],
  request_closed: [410, '這次操作已經結束，請重新操作'],
  length_required: [411, '需要 Content-Length'],
  body_timeout: [408, '資料傳送逾時，請重試'],
  body_too_large: [413, '檔案總量太大，請分批'],
  invalid_body: [422, '請求格式不正確'],
  call_limit: [429, '這次操作呼叫工具的次數太多'],
  busy: [429, '工具忙碌中，請稍後再試'],
  too_many_confirms: [429, '待確認的動作太多，請稍後再試'],
  not_confirmed: [409, '使用者還沒確認'],
  declined: [409, '使用者取消了，沒有執行'],
  confirm_expired: [410, '確認單過期或不存在，請重新操作'],
  files_changed: [409, '帶的檔案跟開單時不同，沒有執行'],
};

class Stop extends Error {
  constructor(code, message) {
    super(code);
    this.code = code;
    this.status = ERRORS[code][0];
    this.message = message ?? ERRORS[code][1];
  }
}

const FINISHED = ['done', 'not_done', 'unknown'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const failed = (code, message) => ({ ok: false, error: { code, message } });
const marks = (files) => JSON.stringify(files.map((f) => [crypto.createHash('sha256').update(f.data).digest('hex'), f.data.length]));
const sameOwner = (a, b) => a.mid === b.mid && a.staffid === b.staffid && a.item === b.item && a.version === b.version;

function send(res, status, obj, extra = {}) {
  if (res.headersSent || res.destroyed) return;
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length, ...extra });
  res.end(b);
}

function tooDeep(v) {
  let level = [v];
  for (let i = 0; i < LIMITS.argsDepth; i++) {
    level = level.filter((x) => x !== null && typeof x === 'object').flatMap((x) => Object.values(x));
    if (!level.length) return false;
  }
  return true;
}

/** 讀 body，有總時限；超過上限丟 body_too_large */
function readBody(req, ms) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    const timer = setTimeout(() => { req.resume(); reject(new Stop('body_timeout')); }, ms);
    const done = (fn, v) => { clearTimeout(timer); fn(v); };
    req.on('data', (c) => {
      n += c.length;
      if (n > LIMITS.body) { chunks.length = 0; done(reject, new Stop('body_too_large')); } else chunks.push(c);
    });
    req.on('end', () => done(resolve, Buffer.concat(chunks)));
    req.on('error', (e) => done(reject, e));
    req.on('aborted', () => done(reject, new Stop('invalid_body')));
  });
}

// confirm_id 不得跟 name、args 一起帶：參數只用平台存下來的那份
function confirmIdOf(value, has) {
  if (has('name') || has('args') || typeof value !== 'string' || !value) throw new Stop('invalid_body', 'confirm_id 要單獨帶');
  return value;
}

/** 只收 name、args，或單獨的 confirm_id（multipart 另有 files） */
async function parseCall(raw, type) {
  let name; let args; let confirmId; let files = [];
  if (type.startsWith('multipart/form-data')) {
    let form;
    try { form = await new Response(raw, { headers: { 'content-type': type } }).formData(); } catch (e) { throw new Stop('invalid_body'); }
    if (![...form.keys()].every((k) => ['name', 'args', 'files', 'confirm_id'].includes(k))) throw new Stop('invalid_body');
    const uploads = form.getAll('files');
    if (uploads.length > MAX_FILES) throw new Stop('invalid_body', `一次最多 ${MAX_FILES} 個檔案`);
    for (const up of uploads) {
      if (typeof up === 'string') throw new Stop('invalid_body', 'files 要是檔案');
      if (up.size > MAX_PHOTO_BYTES) throw new Stop('body_too_large', '檔案太大');
      files.push({ name: up.name, data: Buffer.from(await up.arrayBuffer()) });
    }
    if (form.has('confirm_id')) return { confirmId: confirmIdOf(form.get('confirm_id'), (k) => form.has(k)), files };
    name = form.get('name');
    try { args = JSON.parse(form.get('args') || '{}'); } catch (e) { throw new Stop('invalid_body', 'args 不是 JSON'); }
  } else {
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch (e) { throw new Stop('invalid_body', '內容不是 JSON'); }
    if (!isObj(body) || !Object.keys(body).every((k) => ['name', 'args', 'confirm_id'].includes(k))) throw new Stop('invalid_body');
    if (Object.hasOwn(body, 'confirm_id')) return { confirmId: confirmIdOf(body.confirm_id, (k) => Object.hasOwn(body, k)), files };
    name = body.name;
    args = Object.hasOwn(body, 'args') ? body.args : {};
  }
  if (typeof name !== 'string' || !name) throw new Stop('invalid_body', '缺少 name');
  if (!isObj(args)) throw new Stop('invalid_body', 'args 要是物件');
  if (tooDeep(args)) throw new Stop('invalid_body', 'args 層數太多');
  return { name, args, files, confirmId };
}

export function createToolsRouter({ item, version = '0.0.0', mid = '1', staffid = '1', companyAdmin = false, platformTools = [],
  catalog = loadCatalog(), now = Date.now, available = () => Infinity, log = () => {} }) {
  const messages = new Map(catalog.errors.map((e) => [e.code, e.message]));
  // manifest 宣告的項目裡的工具；沒宣告＝空
  const tools = new Map(platformTools.flatMap((code) => (catalog.items[code]?.tools ?? []).map((t) => [t.name, { ...t, item: code }])));
  const demo = createDemo({ companyAdmin, now });
  const sessions = new Map(); // requestId → 進行中的使用者請求
  const tickets = new Map();
  let reading = 0;
  let running = 0;
  let executions = 0;

  const listed = () => [...tools.values()].map((t) => ({
    type: 'function', name: t.name, description: t.description, parameters: t.parameters,
    title: t.title, item: t.item, confirm: t.confirm, input: t.input,
  }));

  // ---- 確認單 ----

  /** 到期的在這裡移除 */
  function ticket(id) {
    const t = tickets.get(id);
    if (!t) return null;
    // 開始前：滿 600 秒就到期；完成的結果：第 600 秒還查得到
    if (now() < t.expires || (now() === t.expires && FINISHED.includes(t.state))) return t;
    tickets.delete(id);
    return null;
  }
  const mine = (id, who) => { const t = ticket(id); return t && t.owner.mid === who.mid && t.owner.staffid === who.staffid ? t : null; };

  function open(s, tool, args, files) {
    for (const id of [...tickets.keys()]) ticket(id);
    const plan = demo[tool.name];
    // 會扣點的工具：付不起就不跳框
    if (tool.paid && !(available() > 0)) return failed('insufficient_points', messages.get('insufficient_points'));
    const { view, payload } = plan.plan(args, files);
    // 這一張自己就太大：和「張數滿了」是兩回事，要分批
    const size = Buffer.byteLength(JSON.stringify([args, view]));
    if (size > LIMITS.ticketBytes) return failed('content_too_large', messages.get('content_too_large'));
    // 滿 5 張：讓出自己同項目最舊的待確認單（同平台）；確認過的不動
    const pending = [...tickets].filter(([, t]) => ['waiting', 'approved'].includes(t.state)
      && t.owner.mid === s.owner.mid && t.owner.staffid === s.owner.staffid && t.owner.item === s.owner.item);
    let old = null;
    if (pending.length >= LIMITS.pendingPerItem) {
      old = pending.find(([, t]) => t.state === 'waiting')?.[0] ?? null;
      if (old === null) throw new Stop('too_many_confirms');
    }
    // 其他上限照算，只是讓出的那張不再占位；全部過了才真的丟掉它
    const all = [...tickets].filter(([id]) => id !== old).map(([, t]) => t);
    const user = all.filter((t) => t.owner.mid === s.owner.mid && t.owner.staffid === s.owner.staffid);
    if (user.length >= LIMITS.perUser || all.length >= LIMITS.total
      || user.reduce((n, t) => n + t.size, size) > LIMITS.userBytes) throw new Stop('too_many_confirms');
    if (old !== null) tickets.delete(old);
    const id = crypto.randomBytes(24).toString('base64url');
    tickets.set(id, {
      owner: s.owner, tool: tool.name, view, payload, files: marks(files), size,
      canRemember: plan.remember === true, state: 'waiting', result: null, expires: now() + TTL_MS,
    });
    log(`待確認 ${tool.name}（${id.slice(0, 8)}，示範）`);
    return { ok: false, confirm_required: true, confirm_id: id, expires_in: TTL_MS / 1000 };
  }

  /** 帶 confirm_id：執行一次，或回這張單現在的結果。檢查與改狀態之間沒有 await */
  function redeem(s, id, files) {
    if (!s.canConfirm) throw new Stop('tool_not_allowed_here');
    const t = ticket(id);
    if (!t || !sameOwner(t.owner, s.owner)) throw new Stop('confirm_expired');
    if (FINISHED.includes(t.state)) return t.result;
    if (t.state !== 'approved') throw new Stop(t.state === 'declined' ? 'declined' : 'not_confirmed');
    if (marks(files) !== t.files) throw new Stop('files_changed');
    executions += 1;
    s.points += t.view.quote?.points ?? 0;
    const data = demo[t.tool].run(t.payload);
    t.result = { ok: true, data, summary: demo[t.tool].summary(data) };
    t.state = 'done';
    t.expires = now() + TTL_MS;
    t.view = t.payload = null;
    log(`已執行 ${t.tool}（${id.slice(0, 8)}，示範）`);
    return t.result;
  }

  /** 帶 name：讀取類直接執行；要確認的只開單。順序同平台 */
  function execute(s, name, args, files) {
    const tool = tools.get(name);
    if (!tool) throw new Stop('unknown_tool');
    // 讀別人的資料只給公司管理員（列員工清單本身就是看其他人的資料）
    const others = name === 'aip_card_owners' || ![undefined, null, '', s.owner.staffid].includes(args.owner);
    if (others && !companyAdmin) throw new Stop('scope_not_allowed');
    if (tool.confirm && !s.canConfirm) throw new Stop('tool_not_allowed_here');
    const bad = checkSchema(tool.parameters, args);
    if (bad) return failed('invalid_args', '參數不正確：' + bad);
    if (!Object.hasOwn(demo, name)) {
      return tool.confirm ? { ...DEMO_ONLY, summary: { status: 'none', text: DEMO_ONLY.error.message } } : DEMO_ONLY;
    }
    if (tool.input === 'files' && !files.length) return failed('invalid_args', '這個動作要附檔案');
    try {
      if (tool.confirm) return open(s, tool, args, files);
      const data = demo[name].run(args);
      // 別人的列號不能拿來改（同平台）
      if (name === 'aip_card_list' && others) for (const row of data.rows) delete row._row;
      return { ok: true, data };
    } catch (e) {
      if (e instanceof Refuse) return failed(e.code, e.message);
      throw e;
    }
  }

  // ---- 回呼：claims 由閘道驗過識別證 ----

  async function handle(req, res, claims, call) {
    let release = () => {};
    try {
      if (!tools.size) throw new Stop('tools_not_declared');
      let multipart = false;
      if (call) {
        const length = req.headers['content-length'] ?? '';
        if (!/^[0-9]{1,12}$/.test(length)) throw new Stop('length_required');
        if (Number(length) > LIMITS.body) throw new Stop('body_too_large');
        const type = req.headers['content-type'] ?? '';
        multipart = type.startsWith('multipart/form-data');
      }
      if (multipart) {
        if (reading >= 1 || reading + running >= LIMITS.uploads) throw new Stop('busy');
        reading += 1;
        release = () => { reading -= 1; release = () => {}; };
      }
      const s = sessions.get(claims.requestId);
      if (!s) throw new Stop('request_closed');
      const kind = call ? 'calls' : 'lists';
      if (s[kind] >= LIMITS[kind]) throw new Stop('call_limit');
      if (s.inflight >= LIMITS.inflight) throw new Stop('busy');
      s[kind] += 1;
      s.inflight += 1;
      try {
        if (!call) return send(res, 200, { tools: listed() });
        const got = await parseCall(await readBody(req, LIMITS.bodyMs), req.headers['content-type'] ?? '');
        if (multipart) {
          release();
          if (got.files.length) { running += 1; release = () => { running -= 1; release = () => {}; }; }
        }
        if (sessions.get(claims.requestId) !== s) throw new Stop('request_closed'); // 讀 body 期間請求可能已結束
        return send(res, 200, got.confirmId ? redeem(s, got.confirmId, got.files) : execute(s, got.name, got.args, got.files));
      } finally {
        s.inflight -= 1;
      }
    } catch (e) {
      req.resume();
      if (e instanceof Stop) return send(res, e.status, { error: e.code, message: e.message });
      log('平台工具（本機）發生錯誤：' + (e?.name ?? 'Error'));
      return send(res, 500, { error: 'internal' });
    } finally {
      release();
    }
  }

  // ---- 確認 API：只給外框（呼叫端已檢查來源與自訂標頭）----

  async function confirm(req, res, id) {
    const reply = (status, body) => send(res, status, body, { 'cache-control': 'no-store' });
    const refuse = (status, reason, message) => reply(status, { detail: { reason, message } });
    const who = { mid, staffid };
    if (req.method === 'GET') {
      const t = mine(id, who);
      if (!t) return refuse(404, 'not_found', '找不到這筆待確認的動作');
      return reply(200, {
        item: t.owner.item, tool: t.tool, view: t.view ?? {}, can_remember: t.canRemember, state: t.state,
        expires_in: Math.max(0, Math.floor((t.expires - now()) / 1000)),
      });
    }
    if (req.method !== 'POST') return refuse(405, 'method_not_allowed', '不支援的方法');
    let body;
    try { body = JSON.parse((await readBody(req, LIMITS.bodyMs)).toString('utf8')); } catch (e) { body = null; }
    if (!isObj(body) || !Object.keys(body).every((k) => k === 'approve' || k === 'auto') || typeof body.approve !== 'boolean'
      || !['boolean', 'undefined'].includes(typeof body.auto)) return refuse(422, 'invalid_body', '請求格式不正確');
    const t = mine(id, who);
    if (!t) return refuse(404, 'not_found', '找不到這筆待確認的動作');
    if (body.auto && !t.canRemember) return refuse(422, 'auto_not_allowed', '這個動作不能設為免詢問');
    if (t.state === 'waiting') { // 先到的決定算數
      t.state = body.approve ? 'approved' : 'declined';
      if (!body.approve) t.view = t.payload = null;
    }
    return reply(200, { state: t.state });
  }

  return {
    handle,
    confirm,
    /** 廠商請求轉送前登記；只有 write 的 POST 端點能叫要確認的工具。owner 只給測試換身分 */
    open(requestId, { canConfirm = false, owner = {} } = {}) {
      sessions.set(requestId, { owner: { mid, staffid, item, version, ...owner }, canConfirm, calls: 0, lists: 0, inflight: 0, points: 0 });
    },
    /** 收到後端回應就結束（之後的呼叫 410）；回這次請求裡工具扣的示範點數 */
    close(requestId) {
      const s = sessions.get(requestId);
      sessions.delete(requestId);
      return s?.points ?? 0;
    },
    executions: () => executions,
    sessions: () => sessions.size,
  };
}
