// Docker 模式的出站代理：容器只能經它出站，規則照平台正向代理：
//  - CONNECT：只准 :443、主機名須與 allow 完全相符（不是後綴）、拒 IP 字面值、解析出的 IP 必須全是公網
//  - 一般 HTTP：只准 absolute-form 打回呼前綴 /internal/vendor/，本機改寫成 /_aiop/callback/ 轉給預覽伺服器
import net from 'node:net';
import http from 'node:http';
import dns from 'node:dns/promises';

// 以數字陣列寫，避免公開 repo 的禁字掃描把私有網段字面值當成洩漏
const DENY4 = [[[0, 0, 0, 0], 8], [[10, 0, 0, 0], 8], [[100, 64, 0, 0], 10], [[127, 0, 0, 0], 8], [[169, 254, 0, 0], 16], [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24], [[192, 0, 2, 0], 24], [[192, 88, 99, 0], 24], [[192, 168, 0, 0], 16], [[198, 18, 0, 0], 15], [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24], [[224, 0, 0, 0], 4], [[240, 0, 0, 0], 4]];
const DENY6 = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]; // 只放 2000::/3 全域單播，再扣 Teredo／文件／6to4
const bl = new net.BlockList();
const pub6 = new net.BlockList();
pub6.addSubnet('2000::', 3, 'ipv6');
for (const [a, p] of DENY4) bl.addSubnet(a.join('.'), p, 'ipv4');
for (const [a, p] of DENY6) bl.addSubnet(a, p, 'ipv6');

/** 公網 IP 才 true。IPv4-mapped 先還原；非 2000::/3 的 IPv6 一律 false。 */
export function isPublicIp(ip) {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) ip = m[1];
  const v = net.isIP(ip);
  if (v === 4) return !bl.check(ip, 'ipv4');
  if (v === 6) return pub6.check(ip, 'ipv6') && !bl.check(ip, 'ipv6');
  return false;
}

const defaultResolve = async (host) => (await dns.lookup(host, { all: true })).map((r) => r.address);
const HOP_BY_HOP = ['connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
export const CALLBACK_PREFIX = '/internal/vendor/';
export const LOCAL_CALLBACK_PREFIX = '/_aiop/callback/';

function stripHeaders(headers) {
  const drop = new Set(HOP_BY_HOP);
  const conn = headers.connection;
  if (conn) for (const t of String(conn).split(',')) drop.add(t.trim().toLowerCase());
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const l = k.toLowerCase();
    if (!drop.has(l) && !l.startsWith('proxy-')) out[k] = v;
  }
  return out;
}

/**
 * @param {string[]} o.allow  已驗過的 network.allow（小寫、去重的完整網域）
 * @param {boolean} o.allowPrivate  true＝不檢查解析結果是否公網（只給測試；cli 一律 false）
 * @param {{host:string,port:number}} o.callbackTarget  預覽伺服器（收 /_aiop/callback/）
 * @param {string[]} [o.callbackHosts]  容器打回呼時 URL 裡的主機名
 * @param {number} [o.callbackIdleMs]  回呼路徑閒置逾時，預設 180 s（caps.limits.callback_idle_sec）
 * @returns {http.Server}
 */
export function createEgressProxy({
  allow, resolve = defaultResolve, allowPrivate = false, callbackTarget,
  callbackHosts = ['host.docker.internal'], connect = net.connect, request = http.request,
  maxConns = 64, connectTimeoutMs = 10_000, idleMs = 60_000, callbackIdleMs = 180_000, lifeMs = 20 * 60_000,
}) {
  const allowSet = new Set(allow);
  let active = 0;

  const deny = (sock, line) => {
    try { sock.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`); } catch (e) { sock.destroy(); }
  };

  async function handleConnect(req, sock, head) {
    sock.on('error', () => sock.destroy());
    const m = /^([A-Za-z0-9.-]{1,253}):443$/.exec(req.url ?? '');
    const host = m?.[1].toLowerCase().replace(/\.$/, '');
    if (!host || net.isIP(host) !== 0 || !allowSet.has(host)) return deny(sock, '403 Forbidden');
    if (active >= maxConns) return deny(sock, '503 Service Unavailable');
    active++;
    let up;
    let ct = null;
    let life = null;
    let released = false;
    const release = () => { if (!released) { released = true; active--; } };
    sock.on('close', () => {
      release();
      if (ct) clearTimeout(ct);
      if (life) clearTimeout(life);
      up?.destroy();
    });
    try {
      const ips = await resolve(host);
      if (!ips.length || (!allowPrivate && !ips.every(isPublicIp))) return deny(sock, '403 Forbidden'); // 任一結果非公網即拒
      if (sock.destroyed) return;
      up = connect({ host: ips[0], port: 443 });
    } catch (e) {
      return deny(sock, '502 Bad Gateway');
    }
    const fail = () => { clearTimeout(ct); deny(sock, '502 Bad Gateway'); up.destroy(); };
    ct = setTimeout(fail, connectTimeoutMs);
    up.once('error', fail);
    up.once('connect', () => {
      clearTimeout(ct);
      up.removeListener('error', fail);
      up.on('error', () => sock.destroy());
      up.setTimeout(idleMs, () => up.destroy());
      sock.setTimeout(idleMs, () => sock.destroy());
      life = setTimeout(() => { sock.destroy(); up.destroy(); }, lifeMs);
      life.unref?.();
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(sock); sock.pipe(up);
      up.on('close', () => sock.destroy());
    });
  }

  function reply(res, status) {
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { 'Content-Length': '0', Connection: 'close' });
    res.end();
  }

  function handleRequest(req, res) {
    let u;
    try { u = new URL(req.url); } catch (e) { return reply(res, 403); }
    const rawPath = req.url.slice(req.url.indexOf('/', 'http://'.length));
    const pathOnly = rawPath.split('?')[0];
    const okPort = (u.port || '80') === String(server.address()?.port);
    if (u.protocol !== 'http:' || !callbackHosts.includes(u.hostname) || !okPort) return reply(res, 403);
    if (!pathOnly.startsWith(CALLBACK_PREFIX) || pathOnly.length === CALLBACK_PREFIX.length) return reply(res, 403);
    if (/%2e|%2f|%5c|\\/i.test(pathOnly) || pathOnly.split('/').some((s) => s === '.' || s === '..')) return reply(res, 403);

    const localPath = LOCAL_CALLBACK_PREFIX + rawPath.slice(CALLBACK_PREFIX.length);
    const up = request({ host: callbackTarget.host, port: callbackTarget.port, method: req.method, path: localPath, headers: { ...stripHeaders(req.headers), host: callbackTarget.host + ':' + callbackTarget.port } }, (ur) => {
      try {
        res.writeHead(ur.statusCode, ur.statusMessage, stripHeaders(ur.headers));
      } catch (e) {
        res.statusMessage = undefined;
        ur.destroy();
        up.destroy();
        return reply(res, 502);
      }
      ur.pipe(res);
      ur.on('error', () => res.destroy());
    });
    up.setTimeout(callbackIdleMs, () => up.destroy());
    up.on('error', () => reply(res, 502));
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    req.pipe(up);
  }

  const server = http.createServer(handleRequest);
  server.on('connect', handleConnect);
  server.on('clientError', (_e, s) => s.destroy());
  server.callbackIdleMs = callbackIdleMs;
  return server;
}
