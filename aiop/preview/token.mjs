// 本機 callback token：HMAC-SHA256(secret, requestId|kind|scope|exp) 的 base64url 當 bearer。
// 沒有 secret 就算不出合法 token（不可猜、不可改欄位）；claims 存在行程內 Map，驗證時重算 MAC 比對。
import crypto from 'node:crypto';

export const TOKEN_KINDS = Object.freeze(['read', 'write', 'paid']);

export function createTokens({ secret = crypto.randomBytes(32), now = Date.now, ttlSec = 300 } = {}) {
  const live = new Map(); // token -> claims（含 exp，毫秒）
  const mac = (c) => crypto.createHmac('sha256', secret)
    .update(JSON.stringify([c.requestId, c.kind, c.scope, c.exp])).digest();

  function issue({ requestId, kind, scope }) {
    if (typeof requestId !== 'string' || !requestId) throw new TypeError('requestId required');
    if (!TOKEN_KINDS.includes(kind)) throw new TypeError('bad kind');
    if (typeof scope !== 'string') throw new TypeError('scope required');
    const t = now();
    for (const [k, v] of live) if (v.exp <= t) live.delete(k);
    const claims = { requestId, kind, scope, exp: t + ttlSec * 1000 };
    const tok = mac(claims).toString('base64url');
    live.set(tok, claims);
    return tok;
  }

  function verify(tok) {
    if (typeof tok !== 'string' || tok.length === 0 || tok.length > 128) return null;
    const c = live.get(tok);
    if (!c) return null;
    const given = Buffer.from(tok, 'base64url');
    const want = mac(c);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return null;
    if (c.exp <= now()) { live.delete(tok); return null; }
    return { ...c };
  }

  return { issue, verify };
}
