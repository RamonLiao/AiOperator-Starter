// 預覽用假 KV：語意對齊平台（key 規則、單筆 64KB、每 scope 1000 筆、覆寫不計）。
// 只給本機預覽；僅用 node 內建模組。
import fs from 'node:fs';

export const KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const PREFIX_RE = /^[A-Za-z0-9._:-]{0,128}$/;
export const VALUE_MAX = 65536;
export const MAX_KEYS = 1000;

export class KvStore {
  constructor(file) {
    this.file = file;
    this.data = new Map(); // scope -> Map(key -> value)
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [scope, kvs] of Object.entries(raw)) {
        this.data.set(scope, new Map(Object.entries(kvs)));
      }
    }
  }

  _flush() {
    const obj = Object.create(null);
    for (const [scope, m] of this.data) {
      const o = Object.create(null);
      for (const [k, v] of m) o[k] = v;
      obj[scope] = o;
    }
    const tmp = this.file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, this.file);
  }

  get(scope, key) {
    const m = this.data.get(scope);
    return m ? m.get(key) : undefined;
  }

  set(scope, key, value) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) return { error: 'bad_key', status: 400 };
    let s;
    try { s = JSON.stringify(value); } catch (e) { s = undefined; }
    if (s === undefined) return { error: 'bad_json', status: 400 };
    if (Buffer.byteLength(s, 'utf8') > VALUE_MAX) return { error: 'value_too_large', status: 413 };
    let m = this.data.get(scope);
    if (!m) { m = new Map(); this.data.set(scope, m); }
    if (!m.has(key) && m.size >= MAX_KEYS) return { error: 'too_many_keys', status: 409 };
    m.set(key, value);
    this._flush();
    return { ok: true };
  }

  del(scope, key) {
    const m = this.data.get(scope);
    if (!m || !m.delete(key)) return false;
    this._flush();
    return true;
  }

  list(scope, prefix) {
    const m = this.data.get(scope);
    if (!m) return [];
    return [...m.keys()].filter((k) => k.startsWith(prefix || '')).sort();
  }
}
