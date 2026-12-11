// IP 位址分類（fetch 的 SSRF 守衛用）。不依賴外部套件；自己展開 IPv6，不靠字串比對。
// 分類：'public'（可連）、'private'（loopback／RFC1918／ULA：只有 allowPrivateFetch 才放行）、'blocked'（一律不連）。
import net from 'node:net';

/** → { v: 4|6, bytes: number[] } 或 null（不是合法 IP 字串；含 zone id 一律 null） */
export function parseIp(s) {
  if (typeof s !== 'string') return null;
  const kind = net.isIP(s);
  if (kind === 4) return { v: 4, bytes: s.split('.').map(Number) };
  if (kind !== 6 || s.includes('%')) return null;
  let str = s;
  let tail = [];
  const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(str); // 結尾是點分 IPv4（::ffff:1.2.3.4）
  if (m) {
    const q = m[2].split('.').map(Number);
    tail = [(q[0] << 8) | q[1], (q[2] << 8) | q[3]];
    str = m[1] + '0:0'; // 佔兩個 group，下面再換掉
  }
  const [head, rest, extra] = str.split('::');
  if (extra !== undefined) return null;
  const h = head ? head.split(':') : [];
  const r = rest !== undefined && rest ? rest.split(':') : [];
  let groups;
  if (rest === undefined) groups = h;
  else {
    const fill = 8 - h.length - r.length;
    if (fill < 0) return null;
    groups = [...h, ...Array(fill).fill('0'), ...r];
  }
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => parseInt(g, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  if (tail.length) { nums[6] = tail[0]; nums[7] = tail[1]; }
  const bytes = [];
  for (const n of nums) bytes.push(n >> 8, n & 0xff);
  return { v: 6, bytes };
}

const inRange4 = (b, a, bits) => {
  let rem = bits;
  for (let i = 0; i < 4 && rem > 0; i++, rem -= 8) {
    const mask = rem >= 8 ? 0xff : (0xff << (8 - rem)) & 0xff;
    if ((b[i] & mask) !== (a[i] & mask)) return false;
  }
  return true;
};

const PRIVATE4 = [[[127, 0, 0, 0], 8], [[10, 0, 0, 0], 8], [[172, 16, 0, 0], 12], [[192, 168, 0, 0], 16]];
const BLOCKED4 = [[[0, 0, 0, 0], 8], [[100, 64, 0, 0], 10], [[169, 254, 0, 0], 16], [[192, 0, 0, 0], 24], [[192, 0, 2, 0], 24],
  [[192, 88, 99, 0], 24], [[198, 18, 0, 0], 15], [[198, 51, 100, 0], 24], [[203, 0, 113, 0], 24], [[224, 0, 0, 0], 3]];

function classify4(b) {
  if (PRIVATE4.some(([a, n]) => inRange4(b, a, n))) return 'private';
  if (BLOCKED4.some(([a, n]) => inRange4(b, a, n))) return 'blocked';
  return 'public';
}

const zeros = (b, from, to) => b.slice(from, to).every((x) => x === 0);

function classify6(b) {
  if (zeros(b, 0, 15)) return b[15] === 1 ? 'private' : 'blocked'; // ::1 loopback、:: 未指定
  if (zeros(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return classify4(b.slice(12)); // ::ffff:a.b.c.d 以內含的 IPv4 判斷
  if (zeros(b, 0, 12)) return 'blocked'; // ::/96（IPv4-compatible，已廢棄）
  const embedded = (v4) => (classify4(v4) === 'public' ? 'public' : 'blocked'); // 包著 IPv4 的位址：內含的不是公網就擋
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) { // 64:ff9b::/96 NAT64、64:ff9b:1::/48 local-use
    if (b[4] === 0 && b[5] === 0 && b[6] === 0 && b[7] === 0 && zeros(b, 8, 12)) return embedded(b.slice(12));
    return 'blocked';
  }
  if (b[0] === 0x20 && b[1] === 0x02) return embedded(b.slice(2, 6)); // 6to4
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return 'blocked'; // Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return 'blocked'; // 文件用
  if (b[0] === 0x01 && zeros(b, 1, 8)) return 'blocked'; // 100::/64 discard
  if (b[0] === 0xfd && b[1] === 0x00 && b[2] === 0x0e && b[3] === 0xc2) return 'blocked'; // fd00:ec2::/32 AWS IPv6 metadata（在 ULA 範圍內，但 allowPrivateFetch 也不放行）
  if ((b[0] & 0xfe) === 0xfc) return 'private'; // fc00::/7 ULA
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'blocked'; // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return 'blocked'; // fec0::/10 site-local（已廢棄）
  if (b[0] === 0xff) return 'blocked'; // multicast
  return (b[0] & 0xe0) === 0x20 ? 'public' : 'blocked'; // 只有 2000::/3 是全球單播
}

/** → 'public' | 'private' | 'blocked'（不是合法 IP 一律 'blocked'） */
export function classifyIp(s) {
  const p = parseIp(s);
  if (!p) return 'blocked';
  return p.v === 4 ? classify4(p.bytes) : classify6(p.bytes);
}
