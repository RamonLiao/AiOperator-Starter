// 預覽用的檔案存放：語意對齊平台「部署在平台的項目」的檔案介面（上傳暫存、長存、版本、保存、到期）。
// 只給本機預覽；僅用 node 內建模組。
//
// 磁碟：<dir>/index.json 是索引（寫暫存檔再 rename，同 kv-store）；檔案內容放在 <dir>/<file_id>，
// 檔名只用 file_id（系統產生的 UUID），使用者給的檔名與路徑只存在索引，任何參數都進不了磁碟路徑。
// 收檔先寫 <dir>/.tmp-*，收完驗過大小才 rename；中斷或大小不符都會刪掉，不留半成品。
// 索引損壞時啟動直接丟 FileStoreCorrupt，不會默默清空使用者的檔案。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// 數值與平台相同
export const LIMITS = Object.freeze({
  fileMax: 52428800,            // 單檔 50 MiB
  quota: 1073741824,            // 長存配額 1 GiB（含舊版）
  tempQuota: 536870912,         // 暫存配額 512 MiB（全公司）
  tempStaffQuota: 209715200,    // 其中每人 200 MiB
  minBilled: 4096,              // 每個檔案至少計這麼多
  ttlMs: 3 * 86400000,          // 暫存 3 天
  listMax: 1000,
  tempListMax: 200,             // 列出未保存的檔案
  maxVersions: 20,
  putSlots: 4,                  // 回呼寫入同時數（每項目）
  downloadSlots: 8,             // 回呼下載同時數（每項目）
  uploadSlots: 2,               // 瀏覽器上傳同時數（每人）
  keepBodyMax: 65536,
});

export const RESERVED = '_uploads';
const INDEX = 'index.json';
const FORMAT = 1;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_RE = /^[0-9]{1,18}$/;
const MAX_SEGMENT = 255;
const MAX_PATH = 1024;
const MAX_PATH_BYTES = 2048;
const MAX_EXT = 32;
const BAD_NAME_CHARS = /[\p{Cc}\p{Cf}\\]/gu;
const FALLBACK = 'upload.bin';

export class FileError extends Error {
  constructor(status, code, retryAfter) {
    super(code);
    this.status = status;
    this.code = code;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

export class FileStoreCorrupt extends Error {
  constructor(file, why) {
    super('檔案索引損壞，預覽不會自動修復或清空你的檔案：' + file + '（' + why + '）。'
      + '請先備份整個 files 資料夾；確定要重來就刪掉 index.json，或把整個 files 資料夾移走，再重新啟動。');
    this.name = 'FileStoreCorrupt';
  }
}

const bad = (code = 'bad_request') => new FileError(400, code);
const cps = (s) => Array.from(s);

// ---- 路徑與檔名（規則與平台相同）----

function checkSegment(s) {
  if (s === '' || s === '.' || s === '..') throw bad('bad_path');
  if (cps(s).length > MAX_SEGMENT) throw bad('bad_path');
  if (/[\p{Cc}\p{Cf}\\]/u.test(s)) throw bad('bad_path');
}

function checkStr(p) {
  if (typeof p !== 'string' || !p.isWellFormed()) throw bad('bad_path');
  if (cps(p).length > MAX_PATH) throw bad('bad_path');
  if (Buffer.byteLength(p, 'utf8') > MAX_PATH_BYTES) throw bad('bad_path');
  if (p.normalize('NFC') !== p) throw bad('bad_path');
  return p;
}

// 路徑一律拒絕、不改寫（不 trim、不收斂 //、不轉 NFC）
export function normPath(p) {
  const s = checkStr(p);
  for (const seg of s.split('/')) checkSegment(seg);
  return s;
}

export function normFolder(p) {
  const s = checkStr(p);
  if (s === '') return s;
  if (!s.endsWith('/')) throw bad('bad_path');
  for (const seg of s.slice(0, -1).split('/')) checkSegment(seg);
  return s;
}

const notReserved = (p) => {
  if (p === RESERVED || p.startsWith(RESERVED + '/')) throw bad('bad_path');
  return p;
};
const pathOf = (p) => notReserved(normPath(p));

// 瀏覽器上傳的檔名：改寫而不拒絕，結果一定能通過 normPath
export function cleanUploadName(raw) {
  let s = (typeof raw === 'string' ? raw : '').normalize('NFC');
  s = s.slice(s.lastIndexOf('/') + 1);
  s = s.replace(BAD_NAME_CHARS, '_').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '_');
  const a = cps(s);
  if (a.length > MAX_SEGMENT) {
    const dot = a.lastIndexOf('.');
    const ext = dot > 0 && a.length - dot <= MAX_EXT ? a.slice(dot) : [];
    s = a.slice(0, MAX_SEGMENT - ext.length).concat(ext).join('');
  }
  return s === '' || s === '.' || s === '..' ? FALLBACK : s;
}

// Python urllib.parse.unquote(errors='strict')：只解 %XX，連續的位元組一起以 UTF-8 解；
// 不是 %XX 的 % 原樣保留；解不出合法 UTF-8 回 null。不處理 +。
export function pyUnquote(s) {
  const dec = new TextDecoder('utf-8', { fatal: true });
  try {
    return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (m) => dec.decode(Buffer.from(m.replace(/%/g, ''), 'hex')));
  } catch (e) { return null; }
}

// 下載的 Content-Disposition（格式與平台相同）
export function contentDisposition(name) {
  let s = (typeof name === 'string' ? name : '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '_');
  s = s.replace(/[/\\]/g, '_').trim().replace(/^\.+|\.+$/g, '').trim();
  s = cps(s).slice(0, MAX_SEGMENT).join('') || 'file';
  const dot = s.lastIndexOf('.');
  const ext = dot >= 0 ? s.slice(dot + 1).toLowerCase() : '';
  const fallback = /^[a-z0-9]{1,8}$/.test(ext) ? 'download.' + ext : 'download';
  const q = Array.from(Buffer.from(s, 'utf8')).map((b) => (/[A-Za-z0-9_.\-~]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '%' + b.toString(16).toUpperCase().padStart(2, '0'))).join('');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${q}`;
}

function uuid7(ms) {
  const b = crypto.randomBytes(16);
  b.writeUIntBE(ms, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const iso = (ms) => new Date(ms).toISOString().replace('Z', '+00:00');
const billed = (size, lim) => Math.max(size, lim.minBilled);

// 列（索引裡的一筆）：
//   { id, mid, staffid, layer:'staff'|'company', path:string|null, name, size, sha256,
//     created_ms, expires_ms:number|null, superseded_seq:number|null }
// 暫存檔：expires_ms 有值、path 為 null、layer 'staff'；長存檔：expires_ms 為 null。
function validRow(r) {
  const isStr = (v) => typeof v === 'string';
  const isNum = (v) => Number.isSafeInteger(v) && v >= 0;
  return r !== null && typeof r === 'object' && isStr(r.id) && UUID_RE.test(r.id) && isStr(r.mid) && ID_RE.test(r.mid)
    && isStr(r.staffid) && ID_RE.test(r.staffid) && (r.layer === 'staff' || r.layer === 'company')
    && (r.path === null || isStr(r.path)) && isStr(r.name) && isNum(r.size) && isStr(r.sha256)
    && isNum(r.created_ms) && (r.expires_ms === null || isNum(r.expires_ms)) && (r.superseded_seq === null || isNum(r.superseded_seq))
    && (r.expires_ms === null ? isStr(r.path) : r.path === null && r.layer === 'staff');
}

export class FileStore {
  constructor(dir, { now = Date.now, limits = {} } = {}) {
    this.dir = dir;
    this.now = now;
    this.lim = Object.freeze({ ...LIMITS, ...limits });
    this.rows = new Map();   // id -> row
    this.seq = 0;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this._load();
    this.sweep();
  }

  // ---- 索引 ----

  _load() {
    const file = path.join(this.dir, INDEX);
    if (!fs.existsSync(file)) return;
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new FileStoreCorrupt(file, '不是合法的 JSON'); }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new FileStoreCorrupt(file, '格式不對');
    if (raw.format !== FORMAT) throw new FileStoreCorrupt(file, '格式版本不認得，可能來自較新的預覽');
    if (!Number.isSafeInteger(raw.seq) || raw.seq < 0 || !Array.isArray(raw.files)) throw new FileStoreCorrupt(file, '欄位不對');
    for (const r of raw.files) {
      if (!validRow(r)) throw new FileStoreCorrupt(file, '有一筆資料不合規');
      if (this.rows.has(r.id)) throw new FileStoreCorrupt(file, '有重複的 file_id');
      this.rows.set(r.id, r);
    }
    this.seq = raw.seq;
  }

  _writeIndex() {
    const file = path.join(this.dir, INDEX);
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify({ format: FORMAT, seq: this.seq, files: [...this.rows.values()] }));
    fs.renameSync(tmp, file);
  }

  // 改動索引：先改記憶體再寫檔；寫檔失敗就還原記憶體並丟 503（呼叫端負責清自己的 blob）
  _commit(mutate) {
    const savedRows = new Map([...this.rows].map(([k, v]) => [k, { ...v }]));
    const savedSeq = this.seq;
    try {
      const out = mutate();
      this._writeIndex();
      return out;
    } catch (e) {
      this.rows = savedRows;
      this.seq = savedSeq;
      if (e instanceof FileError) throw e;
      throw new FileError(503, 'unavailable');
    }
  }

  blobPath(id) {
    if (!UUID_RE.test(id)) throw new FileError(503, 'unavailable'); // 縱深防禦：id 只來自索引（載入時已驗），不可能是別的樣子
    return path.join(this.dir, id);
  }

  // 啟動時清一次：到期的暫存檔連同實體檔、上次中斷留下的 .tmp-*。不動其他檔案（含索引裡沒有的 blob）。
  sweep() {
    let n = 0;
    for (const f of fs.readdirSync(this.dir)) {
      if (f.startsWith('.tmp-') || f.startsWith(INDEX + '.tmp-')) fs.rmSync(path.join(this.dir, f), { force: true });
    }
    const t = this.now();
    const dead = [...this.rows.values()].filter((r) => r.expires_ms !== null && r.expires_ms <= t);
    if (dead.length) {
      this._commit(() => { for (const r of dead) this.rows.delete(r.id); });
      for (const r of dead) { fs.rmSync(this.blobPath(r.id), { force: true }); n++; }
    }
    return n;
  }

  // ---- 身分與範圍 ----

  _who(who) {
    if (!who || typeof who.mid !== 'string' || !ID_RE.test(who.mid) || typeof who.staffid !== 'string' || !ID_RE.test(who.staffid)) {
      throw new FileError(403, 'forbidden');
    }
    return who;
  }

  _scope(scope) {
    if (scope !== 'staff' && scope !== 'company') throw bad('bad_scope');
    return scope;
  }

  _alive(r) { return r.expires_ms === null || r.expires_ms > this.now(); }

  // 本人看得到的列：本人未到期的暫存、本人個人範圍與公司範圍的長存（含舊版）
  _byId(who, id) {
    const r = typeof id === 'string' ? this.rows.get(id) : undefined;
    if (!r || r.mid !== who.mid) return undefined;
    if (r.expires_ms !== null) return r.expires_ms > this.now() && r.staffid === who.staffid ? r : undefined;
    return r.layer === 'company' || r.staffid === who.staffid ? r : undefined;
  }

  _inLayer(who, layer) {
    return (r) => r.mid === who.mid && r.expires_ms === null && r.layer === layer && (layer === 'company' || r.staffid === who.staffid);
  }

  _current(who, layer, p) {
    const inL = this._inLayer(who, layer);
    for (const r of this.rows.values()) if (inL(r) && r.path === p && r.superseded_seq === null) return r;
    return undefined;
  }

  _versions(who, layer, p) {
    const inL = this._inLayer(who, layer);
    return [...this.rows.values()].filter((r) => inL(r) && r.path === p);
  }

  _longUsage(who) {
    let n = 0;
    for (const r of this.rows.values()) if (r.mid === who.mid && r.expires_ms === null) n += billed(r.size, this.lim);
    return n;
  }

  _tempUsage(who) {
    let total = 0;
    let mine = 0;
    for (const r of this.rows.values()) {
      if (r.mid !== who.mid || r.expires_ms === null || r.expires_ms <= this.now()) continue;
      const b = billed(r.size, this.lim);
      total += b;
      if (r.staffid === who.staffid) mine += b;
    }
    return { total, mine };
  }

  _saved(r, scope) {
    return { file_id: r.id, path: r.path, scope, size: r.size, created_at: iso(r.created_ms), version_count: this._versions({ mid: r.mid, staffid: r.staffid }, r.layer, r.path).length };
  }

  // ---- 收檔 ----

  // 串流寫到 <dir>/.tmp-*，邊寫邊算 sha256 與大小；任何失敗都刪暫存檔。回傳 { part, size, sha256 }，part 由接手的人刪。
  async _receive(readable, declared, timeoutMs, pre) {
    if (declared > this.lim.fileMax) throw new FileError(413, 'too_large');
    const part = path.join(this.dir, '.tmp-' + crypto.randomUUID());
    const h = crypto.createHash('sha256');
    let got = 0;
    let timedOut = false;
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        got += chunk.length;
        if (got > declared) return cb(new FileError(413, 'too_large'));
        h.update(chunk);
        cb(null, chunk);
      },
    });
    const ac = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs) : null;
    try {
      const out = fs.createWriteStream(part, { flags: 'wx', mode: 0o600 });
      await pipeline(...(pre ? [readable, pre, meter, out] : [readable, meter, out]), { signal: ac.signal });
      if (got !== declared) throw new FileError(422, 'mismatch');
      return { part, size: got, sha256: h.digest('hex') };
    } catch (e) {
      fs.rmSync(part, { force: true });
      if (timedOut) throw new FileError(408, 'body_timeout');
      if (e instanceof FileError) throw e;
      if (e && (e.code === 'ENOSPC' || e.code === 'EACCES' || e.code === 'EROFS' || e.code === 'EMFILE')) throw new FileError(503, 'unavailable');
      throw e;     // 對方中斷等：照原樣往外丟，呼叫端決定要不要回應
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // 把收好的暫存檔轉成正式 blob 並寫索引；同步執行（中間沒有 await），所以配額與路徑衝突的檢查不會被別的請求插隊
  _land(rec, row, mutate) {
    const dest = this.blobPath(row.id);
    try {
      fs.renameSync(rec.part, dest);
    } catch (e) {
      fs.rmSync(rec.part, { force: true });
      throw new FileError(503, 'unavailable');
    }
    try {
      this._commit(() => { mutate(); this.rows.set(row.id, row); });
    } catch (e) {
      fs.rmSync(dest, { force: true });
      throw e;
    }
  }

  checkTempQuota(who, size) {
    this._who(who);
    const { total, mine } = this._tempUsage(who);
    const b = billed(size, this.lim);
    if (total + b > this.lim.tempQuota || mine + b > this.lim.tempStaffQuota) throw new FileError(413, 'quota_exceeded');
  }

  // 瀏覽器上傳的暫存檔。pre：串流前處理（例如去掉 WAF 墊料）。回傳 { file_id, name, size, expires_at }
  async uploadTemp(who, readable, { size, name, timeoutMs = 600000, pre } = {}) {
    this._who(who);
    const clean = cleanUploadName(name);
    const rec = await this._receive(readable, size, timeoutMs, pre);
    const t = this.now();
    const row = { id: uuid7(t), mid: who.mid, staffid: who.staffid, layer: 'staff', path: null, name: clean, size: rec.size, sha256: rec.sha256, created_ms: t, expires_ms: t + this.lim.ttlMs, superseded_seq: null };
    try {
      this.checkTempQuota(who, rec.size);
    } catch (e) { fs.rmSync(rec.part, { force: true }); throw e; }
    this._land(rec, row, () => {});
    return { file_id: row.id, name: clean, size: row.size, expires_at: iso(row.expires_ms) };
  }

  // 容器直接寫入長存。回傳 { file_id, path, scope, size, created_at, version_count }
  async put(who, readable, { scope, path: p, mode, size, timeoutMs = 120000 } = {}) {
    this._who(who);
    this._scope(scope);
    const pth = pathOf(p);
    if (mode !== 'add' && mode !== 'overwrite') throw bad();
    const rec = await this._receive(readable, size, timeoutMs);
    const t = this.now();
    const row = { id: uuid7(t), mid: who.mid, staffid: who.staffid, layer: scope, path: pth, name: pth.slice(pth.lastIndexOf('/') + 1), size: rec.size, sha256: rec.sha256, created_ms: t, expires_ms: null, superseded_seq: null };
    try {
      if (this._longUsage(who) + billed(rec.size, this.lim) > this.lim.quota) throw new FileError(413, 'quota_exceeded');
      const cur = this._current(who, scope, pth);
      if (cur && mode !== 'overwrite') throw new FileError(409, 'exists');
      this._land(rec, row, () => { if (cur) cur.superseded_seq = ++this.seq; });
    } catch (e) { fs.rmSync(rec.part, { force: true }); throw e; }
    return this._saved(row, scope);
  }

  // ---- 讀取 ----

  // 給 path 或 file_id（擇一；file_id 不看 scope）。回傳 { id, name, size, stream }，stream 由呼叫端消費或 destroy。
  open(who, { scope, path: p, file_id: id } = {}) {
    this._who(who);
    let r;
    if (p !== undefined) {
      if (id !== undefined) throw bad();
      this._scope(scope);
      const pth = pathOf(p);
      r = this._current(who, scope, pth);
    } else {
      if (id === undefined) throw bad();
      r = this._byId(who, id);
    }
    if (!r) throw new FileError(404, 'not_found');
    let fd;
    try {
      fd = fs.openSync(this.blobPath(r.id), 'r');
    } catch (e) { throw new FileError(503, 'unavailable'); }
    try {
      if (fs.fstatSync(fd).size !== r.size) throw new Error('size');
    } catch (e) { fs.closeSync(fd); throw new FileError(503, 'unavailable'); }
    return { id: r.id, name: r.name, size: r.size, stream: fs.createReadStream(null, { fd, autoClose: true, highWaterMark: 1024 * 1024 }) };
  }

  list(who, { scope, prefix = '' } = {}) {
    this._who(who);
    this._scope(scope);
    notReserved(normFolder(prefix));
    const inL = this._inLayer(who, scope);
    const all = [...this.rows.values()].filter(inL);
    const cur = all.filter((r) => r.superseded_seq === null && r.path.startsWith(prefix))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const truncated = cur.length > this.lim.listMax;
    const items = cur.slice(0, this.lim.listMax).map((r) => {
      const vs = all.filter((v) => v.path === r.path && v.superseded_seq !== null).sort((a, b) => b.superseded_seq - a.superseded_seq);
      return {
        path: r.path, file_id: r.id, size: r.size, created_at: iso(r.created_ms),
        versions: vs.slice(0, this.lim.maxVersions).map((v) => ({ file_id: v.id, size: v.size, created_at: iso(v.created_ms) })),
        versions_truncated: vs.length > this.lim.maxVersions,
      };
    });
    return { items, truncated };
  }

  // 本人在本項目尚未保存、未到期的暫存檔，新到舊（以建立順序，不靠時間戳：同一毫秒建立的也分得出先後），最多 tempListMax 筆。
  listTemp(who) {
    this._who(who);
    const mine = [...this.rows.values()].filter((r) => r.mid === who.mid && r.staffid === who.staffid && r.expires_ms !== null && r.expires_ms > this.now()).reverse();
    return {
      items: mine.slice(0, this.lim.tempListMax).map((r) => ({ file_id: r.id, name: r.name, size: r.size, created_at: iso(r.created_ms), expires_at: iso(r.expires_ms) })),
      truncated: mine.length > this.lim.tempListMax,
    };
  }

  // 本人的暫存檔 → 長存；不重傳、不搬實體檔。已是該範圍、該路徑的目前版本 → 回同一結果（可重試）。
  keep(who, { file_id: id, scope, path: p, mode } = {}) {
    this._who(who);
    this._scope(scope);
    const pth = pathOf(p);
    if (mode !== 'add' && mode !== 'overwrite') throw bad();
    const tmp = this.rows.get(id);
    const own = tmp && tmp.mid === who.mid && tmp.staffid === who.staffid && tmp.expires_ms !== null && tmp.expires_ms > this.now() ? tmp : undefined;
    const cur = this._current(who, scope, pth);
    if (!own) {
      if (!cur || cur.id !== id) throw new FileError(404, 'not_found');
      return this._saved(cur, scope);
    }
    if (cur && mode !== 'overwrite') throw new FileError(409, 'exists');
    if (this._longUsage(who) + billed(own.size, this.lim) > this.lim.quota) throw new FileError(413, 'quota_exceeded');
    this._commit(() => {
      if (cur) cur.superseded_seq = ++this.seq;
      own.layer = scope; own.path = pth; own.name = pth.slice(pth.lastIndexOf('/') + 1); own.expires_ms = null;
    });
    return this._saved(own, scope);
  }

  // path：整條路徑，或 file_id 指定的舊版（scope 必填）。只給 file_id：刪本人的暫存檔。回傳被刪的 id 陣列。
  delete(who, { scope, path: p, file_id: id } = {}) {
    this._who(who);
    let victims;
    if (p !== undefined) {
      this._scope(scope);
      const pth = pathOf(p);
      const all = this._versions(who, scope, pth);
      if (id === undefined) {
        victims = all;
      } else {
        const v = all.find((r) => r.id === id);
        if (!v) throw new FileError(404, 'not_found');
        if (v.superseded_seq === null) throw new FileError(400, 'is_current');
        victims = [v];
      }
      if (victims.length === 0) throw new FileError(404, 'not_found');
    } else {
      if (id === undefined) throw bad();
      const r = this.rows.get(id);
      if (r && r.mid === who.mid && r.staffid === who.staffid && r.expires_ms !== null && r.expires_ms > this.now()) victims = [r];
      else if (this._byId(who, id)) throw new FileError(400, 'is_current');   // 長存檔：要帶 path 才能刪
      else throw new FileError(404, 'not_found');
    }
    const ids = victims.map((r) => r.id);
    this._commit(() => { for (const i of ids) this.rows.delete(i); });
    for (const i of ids) fs.rmSync(this.blobPath(i), { force: true });
    return ids;
  }
}
