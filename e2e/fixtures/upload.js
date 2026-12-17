import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TARGET = { host: '127.0.0.1', port: 5170 }
const TARGET_ORIGIN = 'http://localhost:5170'

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

// 把隨機內容寫到 dir 下，回傳 { file, sha256 }（大檔用，不整份放進 setInputFiles 的 buffer）
export function writeRandomFile(dir, name, size) {
  const file = path.join(dir, name)
  const h = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'w')
  try {
    let left = size
    while (left > 0) {
      const chunk = crypto.randomBytes(Math.min(left, 1 << 20))
      fs.writeSync(fd, chunk)
      h.update(chunk)
      left -= chunk.length
    }
  } finally {
    fs.closeSync(fd)
  }
  return { file, sha256: h.digest('hex') }
}

export function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'k-upload-'))
}

// 限速的本機轉發伺服器：只綁 127.0.0.1 隨機埠，把請求（Host/Origin/Referer 改成預覽的 localhost:5170）
// 轉給預覽；大於 BIG 的上行 body 依 rate（位元組/秒）限速；cut() 銷毀所有連線來模擬斷線。
export async function startThrottleProxy({ rate = 200_000, big = 64 * 1024 } = {}) {
  const state = { rate, up: 0, down: false, sockets: new Set(), upstreams: new Set() }
  const server = http.createServer((req, res) => {
    if (state.down) return req.socket.destroy()
    const headers = { ...req.headers, host: 'localhost:5170' }
    if (headers.origin) headers.origin = TARGET_ORIGIN
    if (headers.referer) headers.referer = headers.referer.replace(/^http:\/\/127\.0\.0\.1:\d+/, TARGET_ORIGIN)
    const up = http.request({ ...TARGET, method: req.method, path: req.url, headers }, (ur) => {
      res.writeHead(ur.statusCode, ur.headers)
      ur.pipe(res)
    })
    state.upstreams.add(up)
    up.on('close', () => state.upstreams.delete(up))
    up.on('error', () => res.destroy())
    res.on('close', () => up.destroy())
    const len = Number(req.headers['content-length'] || 0)
    const throttled = len > big || (!req.headers['content-length'] && req.headers['transfer-encoding'])
    if (!throttled) {
      req.pipe(up)
      return
    }
    req.on('data', (chunk) => {
      req.pause()
      state.up += chunk.length
      const ok = up.write(chunk)
      const wait = (chunk.length / state.rate) * 1000
      const go = () => setTimeout(() => req.resume(), wait)
      if (ok) go()
      else up.once('drain', go)
    })
    req.on('end', () => up.end())
    req.on('aborted', () => up.destroy())
  })
  server.on('connection', (s) => {
    if (state.down) return s.destroy()
    state.sockets.add(s)
    s.on('close', () => state.sockets.delete(s))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  return {
    url: `http://127.0.0.1:${port}/`,
    setRate: (r) => (state.rate = r),
    sentBytes: () => state.up,
    // 斷線：銷毀所有連線，且在 restore() 之前拒絕新連線（瀏覽器會自動重試被切斷的重用連線，不擋會偷偷補傳成功）
    cut() {
      state.down = true
      for (const s of state.sockets) s.destroy()
      for (const u of state.upstreams) u.destroy()
    },
    restore: () => (state.down = false),
    async close() {
      this.cut()
      await new Promise((r) => server.close(() => r()))
    },
  }
}
