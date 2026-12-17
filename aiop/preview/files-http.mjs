// 預覽閘道的檔案 HTTP 層：容器回呼 /_aiop/callback/files…（對應平台 ${AIP_CALLBACK_URL}/files…）與
// 外框上傳 /v1/vendor-files/<項目>/upload。檔案本身的語意在 file-store.mjs；這裡只做參數、標頭、串流、名額。
// 錯誤格式 {"error":"<code>"}，狀態碼與代碼同平台；與平台的共用案例見 contract/vendor-files.cases.json。
// 與平台不同：不模擬每分鐘次數與全平台上限（只有每人同時 2 個上傳、回呼寫入 4、下載 8），見 starter/README.md。
import { PassThrough, Transform } from 'node:stream';
import { FileError, LIMITS, pyUnquote, contentDisposition } from './file-store.mjs';
import { MAX_UPLOAD, WAF_PAD_LEN } from '../frame-guard.mjs';

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LEN_RE = /^[0-9]{1,12}$/;
const QUERY_MAX_FIELDS = 8;
const NAME_HEADER_MAX = 4096;
const BUSY_RETRY = 5;
const DRAIN_MAX_BYTES = 64 * 1024 * 1024;
const DRAIN_MS = 10000;
const CALLBACK = '/_aiop/callback/files';
const bad = (code = 'bad_request') => new FileError(400, code);

function reply(res, status, body, retryAfter) {
  if (res.headersSent) return;
  const b = Buffer.from(JSON.stringify(body));
  const h = { 'content-type': 'application/json', 'content-length': b.length, 'cache-control': 'no-store' };
  if (retryAfter !== undefined) h['retry-after'] = String(Math.max(1, Math.ceil(retryAfter)));
  res.writeHead(status, h);
  res.end(b);
}

const willClose = (req) => /(^|,)\s*close\s*(,|$)/i.test(req.headers.connection ?? '') || (req.httpVersion === '1.0' && !/keep-alive/i.test(req.headers.connection ?? ''));

// 丟棄剩下的 body（有量與時間上限）。沒收完就回應時：客戶端還在送，伺服器若先關連線，客戶端只會看到連線中斷、讀不到狀態碼
function drain(req) {
  return new Promise((resolve) => {
    if (req.readableEnded || req.destroyed) return resolve();
    let got = 0;
    const done = () => { clearTimeout(t); req.off('data', onData); resolve(); };
    const t = setTimeout(done, DRAIN_MS);
    t.unref?.();
    const onData = (c) => { got += c.length; if (got > DRAIN_MAX_BYTES) done(); };
    req.on('data', onData);
    req.once('end', done); req.once('close', done); req.once('error', done);
    req.resume();
  });
}

// 名額：同一種名額同時最多 limit 個；回傳歸還函式（冪等），沒有名額回 null
function createSlots() {
  const n = {};
  return {
    acquire(kind, limit) {
      if ((n[kind] ?? 0) >= limit) return null;
      n[kind] = (n[kind] ?? 0) + 1;
      let done = false;
      return () => { if (done) return; done = true; if (--n[kind] === 0) delete n[kind]; };
    },
    inUse: () => ({ ...n }),
  };
}

// ---- 參數 ----

// 對齊平台：parse_qsl(keep_blank_values, strict_parsing, errors=strict, max_num_fields=8)，再逐一過白名單。
// 不用 URLSearchParams：它把壞掉的編碼換成替代字元，會變成另一條路徑。
function parseQuery(raw, allowed, blankOk = '') {
  if (raw === '') return Object.create(null);
  if (/[^\x00-\x7f]/.test(raw)) throw bad();
  const fields = raw.split('&');
  if (fields.length > QUERY_MAX_FIELDS) throw bad();
  const pairs = fields.map((f) => {
    const i = f.indexOf('=');
    if (i < 0) throw bad();                         // 含空欄位（結尾的 &、&&）與沒有等號的欄位
    const k = pyUnquote(f.slice(0, i).replace(/\+/g, ' '));
    const v = pyUnquote(f.slice(i + 1).replace(/\+/g, ' '));
    if (k === null || v === null) throw bad();
    return [k, v];
  });
  return checkFields(pairs, allowed, blankOk);
}

function checkFields(pairs, allowed, blankOk = '') {
  const out = Object.create(null);
  for (const [k, v] of pairs) {
    if (!allowed.includes(k)) throw bad();
    if (k === 'scope') {
      if (k in out || (v !== 'staff' && v !== 'company')) throw bad('bad_scope');
    } else if (k in out || typeof v !== 'string' || (v === '' && k !== blankOk)) {
      throw bad();
    } else if (k === 'file_id' && !ID_RE.test(v)) {
      throw bad();
    } else if (k === 'mode' && v !== 'add' && v !== 'overwrite') {
      throw bad();
    }
    out[k] = v;
  }
  return out;
}

const need = (p, ...names) => { if (names.some((n) => !(n in p))) throw bad(); };

// 嚴格的 JSON 剖析：每個物件（含巢狀）都把 [鍵, 值] 清單交給 hook，所以重複的鍵看得見（JSON.parse 會默默蓋掉）
export function parseJsonPairs(text, hook) {
  let i = 0;
  let depth = 0;
  const fail = () => { throw new SyntaxError('json'); };
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  const re = (rx) => { rx.lastIndex = i; const m = rx.exec(text); if (!m) fail(); i = rx.lastIndex; return m[0]; };
  const STR = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
  const NUM = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  const str = () => JSON.parse(re(STR));
  function value() {
    ws();
    const c = text[i];
    if (c === '{') return obj();
    if (c === '[') return arr();
    if (c === '"') return str();
    for (const [lit, v] of [['true', true], ['false', false], ['null', null]]) if (text.startsWith(lit, i)) { i += lit.length; return v; }
    return Number(re(NUM));
  }
  function obj() {
    if (++depth > 64) fail();
    i++;
    const pairs = [];
    ws();
    if (text[i] === '}') { i++; depth--; return hook(pairs); }
    for (;;) {
      ws();
      if (text[i] !== '"') fail();
      const k = str();
      ws();
      if (text[i++] !== ':') fail();
      pairs.push([k, value()]);
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === '}') { i++; break; }
      fail();
    }
    depth--;
    return hook(pairs);
  }
  function arr() {
    if (++depth > 64) fail();
    i++;
    const out = [];
    ws();
    if (text[i] === ']') { i++; depth--; return out; }
    for (;;) {
      out.push(value());
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === ']') { i++; break; }
      fail();
    }
    depth--;
    return out;
  }
  const v = value();
  ws();
  if (i !== text.length) fail();
  return v;
}

async function readLimited(req, limit) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw new FileError(413, 'too_large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function keepBody(req) {
  const buf = await readLimited(req, LIMITS.keepBodyMax);
  const hook = (pairs) => {
    const p = checkFields(pairs, ['file_id', 'scope', 'path', 'mode']);
    need(p, 'file_id', 'path', 'mode');
    return p;
  };
  let p;
  try { p = parseJsonPairs(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf), hook); } catch (e) {
    if (e instanceof FileError) throw e;
    throw bad();
  }
  if (p === null || typeof p !== 'object' || Array.isArray(p) || !('file_id' in p)) throw bad();
  return p;
}

// 把 req 轉成給 file-store 收的串流。用 pipe 而不是直接交出 req：file-store 出錯（逾時、超量）時會 destroy 它的來源，
// 直接交出 req 會連 socket 一起關掉，客戶端就讀不到 408／413。
function bodyOf(req) {
  const pt = new PassThrough();
  pt.on('error', () => {});   // 還沒人接手（例如路徑檢查先失敗）時對方才斷線，不能變成未處理的 error 事件
  req.pipe(pt);
  req.once('close', () => { if (!req.complete) pt.destroy(new Error('aborted')); });
  req.once('error', (e) => pt.destroy(e));
  return pt;
}

// 去掉外框加在檔案前面的 WAF 墊料（9000 個 ASCII 0）；墊料裡有別的字元 → 400
function padStripper() {
  let left = WAF_PAD_LEN;
  return new Transform({
    transform(chunk, _enc, cb) {
      if (left > 0) {
        const head = chunk.subarray(0, left);
        for (const b of head) if (b !== 0x30) return cb(bad());
        left -= head.length;
        chunk = chunk.subarray(head.length);
      }
      cb(null, chunk.length ? chunk : undefined);
    },
  });
}

// ---- 建立 ----

// who(): 預覽只有一個登入身分；回呼的身分取自 token（claims.scope 是 `<項目>|<mid>|<staffid>`）
export function createFilesHttp({ files, verify, who }) {
  const slots = createSlots();

  // 錯誤收尾：沒收完 body 就回應時，連線要關的先排空再回，否則客戶端讀不到狀態碼
  async function fail(req, res, e, unread) {
    let status = 503; let code = 'unavailable'; let retry;
    if (e instanceof FileError) { status = e.status; code = e.code; retry = e.retryAfter; } else if (e && (e.code === 'ERR_STREAM_PREMATURE_CLOSE' || e.message === 'aborted' || req.destroyed)) { return; }
    if (unread && willClose(req)) await drain(req);
    reply(res, status, { error: code }, retry);
    if (unread && !willClose(req)) drain(req);
  }

  async function callback(req, res) {
    const qi = req.url.indexOf('?');
    const p = qi < 0 ? req.url : req.url.slice(0, qi);
    const raw = qi < 0 ? '' : req.url.slice(qi + 1);
    const route = { [CALLBACK]: ['GET'], [CALLBACK + '/temp']: ['GET'], [CALLBACK + '/content']: ['GET', 'PUT', 'DELETE'], [CALLBACK + '/keep']: ['POST'] }[p];
    if (files === null || files === undefined || !route) return reply(res, 404, { detail: 'Not Found' });
    if (!route.includes(req.method)) return reply(res, 405, { detail: 'Method Not Allowed' });
    const claims = verify(req);
    const ident = claims ? claims.scope.split('|') : [];
    if (!claims || ident.length !== 3) { await fail(req, res, new FileError(401, 'invalid_token'), true); return; }
    const me = { mid: ident[1], staffid: ident[2] };
    let unread = req.method === 'PUT' || req.method === 'POST';
    try {
      if (req.method === 'GET' && p === CALLBACK) {
        const q = parseQuery(raw, ['scope', 'prefix'], 'prefix');
        return reply(res, 200, files.list(me, { scope: q.scope ?? 'staff', prefix: q.prefix ?? '' }));
      }
      if (req.method === 'GET' && p === CALLBACK + '/temp') {
        parseQuery(raw, []);    // 不收任何參數（含 scope），帶了就 400
        return reply(res, 200, files.listTemp(me));
      }
      if (req.method === 'GET') {
        const q = parseQuery(raw, ['scope', 'path', 'file_id']);
        if ('file_id' in q) { if (Object.keys(q).length > 1) throw bad(); } else need(q, 'path');
        const release = slots.acquire('download', LIMITS.downloadSlots);
        if (!release) throw new FileError(429, 'rate_limited', BUSY_RETRY);
        let o;
        try { o = files.open(me, { scope: q.scope ?? 'staff', path: q.path, file_id: q.file_id }); } catch (e) { release(); throw e; }
        res.writeHead(200, {
          'content-type': 'application/octet-stream', 'content-length': o.size, 'content-disposition': contentDisposition(o.name),
          'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox', 'cache-control': 'no-store',
        });
        const end = () => { o.stream.destroy(); release(); };
        res.once('finish', end); res.once('close', end);
        o.stream.on('error', () => res.destroy());
        o.stream.pipe(res);
        return;
      }
      if (req.method === 'DELETE') {
        const q = parseQuery(raw, ['scope', 'path', 'file_id']);
        if (!('path' in q) && !(Object.keys(q).length === 1 && 'file_id' in q)) throw bad();   // 只給 scope：多半是漏了 path
        return reply(res, 200, { deleted: files.delete(me, { scope: q.scope ?? 'staff', path: q.path, file_id: q.file_id }) });
      }
      if (req.method === 'PUT') {
        const q = parseQuery(raw, ['scope', 'path', 'mode']);
        need(q, 'path', 'mode');
        const len = req.headers['content-length'];
        if (!len || !LEN_RE.test(len)) throw new FileError(411, 'length_required');
        if (Number(len) > LIMITS.fileMax) throw new FileError(413, 'too_large');
        const release = slots.acquire('put', LIMITS.putSlots);
        if (!release) throw new FileError(429, 'rate_limited', BUSY_RETRY);
        try {
          const body = bodyOf(req);
          let r;
          try { r = await files.put(me, body, { scope: q.scope ?? 'staff', path: q.path, mode: q.mode, size: Number(len) }); } finally { req.unpipe(body); }
          unread = false;
          return reply(res, 200, r);
        } finally { release(); }
      }
      // POST /files/keep：參數都在 body，query 一律不收
      parseQuery(raw, []);
      const k = await keepBody(req);
      unread = false;
      return reply(res, 200, files.keep(me, { file_id: k.file_id, scope: k.scope ?? 'staff', path: k.path, mode: k.mode }));
    } catch (e) {
      if (!(e instanceof FileError) && !req.destroyed) e = new FileError(503, 'unavailable');
      await fail(req, res, e, unread && !req.readableEnded);
    }
  }

  async function upload(req, res) {
    if (files === null || files === undefined) return reply(res, 404, { error: 'not_found' });
    if (req.method !== 'POST') return reply(res, 405, { detail: 'Method Not Allowed' });
    const me = who();
    let unread = true;
    let release = null;
    try {
      const len = req.headers['content-length'];
      if (!len || !LEN_RE.test(len)) throw new FileError(411, 'length_required');
      const size = Number(len) - WAF_PAD_LEN;
      if (size < 0) throw bad();
      if (size === 0) throw bad('empty_file');
      if (size > MAX_UPLOAD) throw new FileError(413, 'too_large');
      let name = null;
      const rawName = req.headers['x-aiop-filename'];
      if (rawName !== undefined) {
        if (rawName.length > NAME_HEADER_MAX) throw bad();
        name = /[^\x00-\x7f]/.test(rawName) ? null : pyUnquote(rawName);   // 沒有 percent-encode：編碼無從得知
      }
      release = slots.acquire('upload', LIMITS.uploadSlots);
      if (!release) throw new FileError(429, 'rate_limited', BUSY_RETRY);
      files.checkTempQuota(me, size);
      const body = bodyOf(req);
      let t;
      try { t = await files.uploadTemp(me, body, { size, name, pre: padStripper() }); } finally { req.unpipe(body); }
      unread = false;
      return reply(res, 200, { file_id: t.file_id, name: t.name, size: t.size, expires_at: t.expires_at });
    } catch (e) {
      if (!(e instanceof FileError) && !req.destroyed) e = new FileError(503, 'unavailable');
      await fail(req, res, e, unread && !req.readableEnded);
    } finally {
      if (release) release();
    }
  }

  return { callback, upload, slotsInUse: slots.inUse };
}
