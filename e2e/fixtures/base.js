import { test as base, expect } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export { expect }

// 預設餘額 US$10；平台換算 1 美元 = 32（台幣匯率）× 2（加成）= 64 點；標題列照平台 Header 顯示「點數餘額 」＋小數 1 位
export const START_POINTS = `點數餘額 ${(10 * 32 * 2).toFixed(1)}`

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const PORTS = [5170, 5171, 5172]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra }
  for (const k of ['AIOP_PORT', 'AIOP_BACKEND_PORT']) if (!(k in extra)) delete env[k]
  return env
}

// 是否有人在聽該埠（IPv4 / IPv6 任一有回應就算占用）
function listening(port) {
  const tryHost = (host) =>
    new Promise((resolve) => {
      const s = net.connect({ port, host })
      s.once('connect', () => (s.destroy(), resolve(true)))
      s.once('error', () => resolve(false))
    })
  return Promise.all([tryHost('127.0.0.1'), tryHost('::1')]).then((r) => r.some(Boolean))
}

export async function portsFree(ports = PORTS) {
  return (await Promise.all(ports.map(listening))).every((x) => !x)
}

export async function expectPortsFree(ports = PORTS) {
  await expect.poll(() => portsFree(ports), { timeout: 15_000, message: `埠 ${ports} 應已釋放` }).toBe(true)
}

// 自己占一個埠，模擬「被別的程式占用」
export function occupyPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(port, () => resolve({ close: () => new Promise((r) => srv.close(() => r())) }))
  })
}

function track(child) {
  const h = { child, out: '', exited: false, code: null }
  h.done = new Promise((resolve) =>
    child.once('exit', (code, signal) => {
      h.exited = true
      h.code = code ?? (signal ? `signal:${signal}` : null)
      resolve(h.code)
    }),
  )
  child.stdout.on('data', (d) => (h.out += d))
  child.stderr.on('data', (d) => (h.out += d))
  return h
}

async function killGroup(h, signal = 'SIGINT') {
  const kill = (sig) => {
    try {
      process.kill(-h.child.pid, sig)
    } catch {}
  }
  if (!h.exited) {
    kill(signal)
    await Promise.race([h.done, sleep(15_000)])
  }
  kill('SIGKILL') // 清掉同組殘留的子進程
  await Promise.race([h.done, sleep(2_000)])
}

// 使用者本機才有的檔（真金鑰、帳本、本機設定）：任何層級都不進測試副本，也不留在副本裡
// （rsync --delete 會保護被 exclude 的目的端檔案，所以 resetWork 要自己清）
export const LOCAL_ONLY = ['cap.local.env', 'aiop.local.json', '.aiop-data', 'env.local']

function purgeLocalOnly(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (LOCAL_ONLY.includes(e.name)) fs.rmSync(p, { recursive: true, force: true })
    else if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.venv') purgeLocalOnly(p)
  }
}

function rsyncInto(dest) {
  const r = spawnSync(
    'rsync',
    ['-a', '--delete', '--exclude=node_modules', '--exclude=/e2e', '--exclude=.git', '--exclude=test-results',
      '--exclude=playwright-report', '--exclude=playwright.config.mjs', '--exclude=.venv', '--exclude=dist',
      '--exclude=.aiop/', '--exclude=__pycache__', ...LOCAL_ONLY.map((n) => `--exclude=${n}`), `${SRC}/`, `${dest}/`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  if (r.status !== 0) throw new Error('rsync 失敗：' + r.stderr)
}

// 還原成乾淨的原始 repo（保留已裝好的 node_modules/.venv/dist 以加速）
function resetWork(dest) {
  const keep = new Set(fs.readdirSync(SRC).filter((n) => n !== 'node_modules' && n !== 'e2e' && n !== '.git'))
  for (const n of fs.readdirSync(dest)) {
    if (!keep.has(n) && n !== 'node_modules') fs.rmSync(path.join(dest, n), { recursive: true, force: true })
  }
  rsyncInto(dest)
  purgeLocalOnly(dest)
}

export function startProc(cwd, args, extraEnv = {}) {
  const child = spawn('npm', ['run', ...args], {
    cwd,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: cleanEnv(extraEnv),
  })
  return track(child)
}

async function waitOut(h, re, timeoutMs = 90_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (re.test(h.out)) return
    if (h.exited) throw new Error(`進程已結束(code ${h.code})，未出現 ${re}。輸出：\n${h.out}`)
    await sleep(100)
  }
  throw new Error(`等不到 ${re}。輸出：\n${h.out}`)
}

export function zipNames(zipPath) {
  const r = spawnSync(
    'python3',
    ['-I', '-c', 'import sys,zipfile;print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', zipPath],
    { encoding: 'utf8' },
  )
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout.split('\n').filter(Boolean)
}

export function walk(dir) {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    out.push(e.name)
    if (e.isDirectory()) for (const s of walk(path.join(dir, e.name))) out.push(path.join(e.name, s))
  }
  return out
}

export const test = base.extend({
  // worker 內共用一份「暖機過」的 repo 副本（只做一次 npm ci / venv），每個 test 前還原
  workDir: [
    async ({}, use) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiop-e2e-'))
      rsyncInto(dir)
      purgeLocalOnly(dir)
      const h = startProc(dir, ['preview', '--', 'daily_note'])
      try {
        await waitOut(h, /http:\/\/localhost:5170\//, 240_000)
      } finally {
        await killGroup(h)
      }
      await expectPortsFree()
      await use(dir)
      fs.rmSync(dir, { recursive: true, force: true })
    },
    { scope: 'worker', timeout: 300_000 },
  ],

  work: async ({ workDir }, use) => {
    await expectPortsFree()
    resetWork(workDir)
    await use(workDir)
  },

  // app.start('preview'|'dev', item) 啟動並等到印出網址；app.run(args) 跑到結束回 {code,out}
  app: async ({ work }, use) => {
    const procs = []
    const api = {
      dir: work,
      async start(mode, item, { env = {}, waitUrl = true } = {}) {
        const h = startProc(work, [mode, '--', item], env)
        procs.push(h)
        if (waitUrl) await waitOut(h, /http:\/\/localhost:5170\//, 120_000)
        return {
          url: 'http://localhost:5170/',
          logs: () => h.out,
          exited: () => h.exited,
          code: () => h.code,
          done: h.done,
          interrupt: () => process.kill(-h.child.pid, 'SIGINT'), // 等同在終端機按 Ctrl-C
          stop: () => killGroup(h),
        }
      },
      async run(args, { timeout = 120_000, cwd = work, env = {} } = {}) {
        const h = startProc(cwd, args, env)
        procs.push(h)
        const code = await Promise.race([h.done, sleep(timeout).then(() => 'timeout')])
        if (code === 'timeout') await killGroup(h)
        return { code, out: h.out }
      },
    }
    await use(api)
    for (const h of procs) await killGroup(h)
    await expectPortsFree()
  },

  // E2E_OVERLAY_MUTATION=1：每個 frame 都鋪一層全螢幕透明遮罩，含點擊的測試應該變紅
  page: async ({ page }, use) => {
    if (process.env.E2E_OVERLAY_MUTATION === '1') {
      await page.context().addInitScript(() => {
        const add = () => {
          const d = document.createElement('div')
          d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:transparent'
          document.documentElement.appendChild(d)
        }
        // init script 執行時 <html> 可能還不存在
        if (document.documentElement) add()
        else new MutationObserver((_, ob) => document.documentElement && (ob.disconnect(), add())).observe(document, { childList: true })
      })
    }
    await use(page)
  },
})
