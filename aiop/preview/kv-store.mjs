// 預覽用假 KV：語意對齊平台（key 規則、單筆 64KB、每 scope 1000 筆、覆寫不計）。
// 只給本機預覽；僅用 node 內建模組。
import fs from 'node:fs';

export const KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const PREFIX_RE = /^[A-Za-z0-9._:-]{0,128}$/;
export const VALUE_MAX = 65536;
export const MAX_KEYS = 1000;
export const COMPANY_MAX_KEYS = 5000;
// kv.json 新格式的頂層標記（舊格式沒有這個鍵；舊格式的鍵是 `item|mid|staffid`，必含 `|`，不會撞名）
export const FORMAT_KEY = '__aiop_kv_format';
export const FORMAT_VERSION = 2;

// 公司範圍的內部 scope 字串；個人範圍是 `${item}|${mid}|${staffid}`（staffid 為數字），兩者不會相撞
export const companyScope = (item, mid) => `${item}|${mid}|company`;
const isCompany = (scope) => scope.endsWith('|company');

// 對齊平台：刪除保留墓碑（deleted:true, ver＝原 ver+1）；同 key 復活 ver＝墓碑 ver+1；
// 全新 key 的 ver＝範圍內所有列（含墓碑）max(ver)+1。墓碑不算 get／list／配額，If-Match 視為不存在。
// 舊格式載入的值 ver＝0。
export class KvStore {
  constructor(file) {
    this.file = file;
    this.data = new Map(); // scope -> {items: Map(key -> {value, ver, deleted?})}
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw[FORMAT_KEY] === FORMAT_VERSION) {
        for (const [scope, sc] of Object.entries(raw.scopes)) {
          const items = new Map();
          for (const [k, e] of Object.entries(sc.items)) {
            items.set(k, e.deleted === true ? { value: undefined, ver: e.ver, deleted: true } : { value: e.v, ver: e.ver });
          }
          this.data.set(scope, { items });
        }
      } else {
        for (const [scope, kvs] of Object.entries(raw)) {
          const items = new Map();
          for (const [k, v] of Object.entries(kvs)) items.set(k, { value: v, ver: 0 });
          this.data.set(scope, { items });
        }
      }
    }
  }

  _flush() {
    const scopes = Object.create(null);
    for (const [scope, sc] of this.data) {
      const items = Object.create(null);
      for (const [k, e] of sc.items) items[k] = e.deleted ? { deleted: true, ver: e.ver } : { v: e.value, ver: e.ver };
      scopes[scope] = { items };
    }
    const tmp = this.file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify({ [FORMAT_KEY]: FORMAT_VERSION, scopes }));
    fs.renameSync(tmp, this.file);
  }

  _live(scope, key) {
    const sc = this.data.get(scope);
    const e = sc && sc.items.get(key);
    return e && !e.deleted ? e : undefined;
  }

  get(scope, key) {
    const e = this._live(scope, key);
    return e ? e.value : undefined;
  }

  getEntry(scope, key) {
    const e = this._live(scope, key);
    return e ? { value: e.value, ver: e.ver } : undefined;
  }

  // opts: { ifMatch: '*' | '<數字字串>', ifNoneMatch: '*' }；數字以字串強比較（'01' 對不上 1）
  _precondition(e, opts) {
    if (opts.ifMatch !== undefined) {
      if (!e) return false;
      if (opts.ifMatch !== '*' && opts.ifMatch !== String(e.ver)) return false;
    }
    if (opts.ifNoneMatch !== undefined && e) return false;
    return true;
  }

  set(scope, key, value, opts = {}) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) return { error: 'bad_key', status: 400 };
    let s;
    try { s = JSON.stringify(value); } catch (e) { s = undefined; }
    if (s === undefined) return { error: 'bad_json', status: 400 };
    if (Buffer.byteLength(s, 'utf8') > VALUE_MAX) return { error: 'value_too_large', status: 413 };
    let sc = this.data.get(scope);
    if (!sc) { sc = { items: new Map() }; this.data.set(scope, sc); }
    const row = sc.items.get(key);
    const old = row && !row.deleted ? row : undefined;
    if (!this._precondition(old, opts)) return { error: 'version_conflict', status: 409 };
    const max = isCompany(scope) ? COMPANY_MAX_KEYS : MAX_KEYS;
    if (!old && this._liveCount(sc) >= max) return { error: 'too_many_keys', status: 409 };
    let ver;
    if (row) ver = row.ver + 1; // 存活列或墓碑
    else { let m = 0; for (const r of sc.items.values()) if (r.ver > m) m = r.ver; ver = m + 1; }
    sc.items.set(key, { value, ver });
    this._flush();
    return { ok: true, ver };
  }

  _liveCount(sc) {
    let n = 0;
    for (const r of sc.items.values()) if (!r.deleted) n++;
    return n;
  }

  // 回 true／false（存在與否）；帶條件且不符回 {error, status}
  del(scope, key, opts = {}) {
    const sc = this.data.get(scope);
    const e = this._live(scope, key);
    if (opts.ifMatch !== undefined && !this._precondition(e, opts)) return { error: 'version_conflict', status: 409 };
    if (!e) return false; // 不存在（含已是墓碑）→ no-op，不 +1
    sc.items.set(key, { value: undefined, ver: e.ver + 1, deleted: true });
    this._flush();
    return true;
  }

  list(scope, prefix) {
    const sc = this.data.get(scope);
    if (!sc) return [];
    return [...sc.items].filter(([k, e]) => !e.deleted && k.startsWith(prefix || '')).map(([k]) => k).sort();
  }
}
