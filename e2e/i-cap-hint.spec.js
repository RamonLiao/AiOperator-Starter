import fs from 'node:fs'
import path from 'node:path'
import { test, expect, zipNames } from './fixtures/base.js'

const ITEM = 'cap_tool'
const DOC = 'platform-interface.html'

// 每條警告以「警告:」開頭；取出各條（到下一條或結尾）。「還是示範項目 … 的內容／畫面」是示範值提醒，與 cap 提醒無關，不算
const warnings = (out) => out.split(/(?=警告:)/).filter((s) => s.startsWith('警告:') && !s.includes('還是示範項目'))
const zips = (dir) => fs.readdirSync(dir).filter((n) => n.endsWith('.zip'))

// 第二版起平台要求 CHANGELOG.md；新項目 0.1.0 缺檔時補上，讓測試專注在 cap 提醒
function ensureChangelog(item) {
  const f = path.join(item, 'CHANGELOG.md')
  if (!fs.existsSync(f)) fs.writeFileSync(f, '# 變更紀錄\n')
}

async function newItem(app) {
  const r = await app.run(['new', '--', ITEM])
  expect(r.code, r.out).toBe(0)
  const dir = path.join(app.dir, ITEM)
  ensureChangelog(dir)
  return dir
}

function addNetwork(dir, hosts) {
  const f = path.join(dir, 'manifest.yaml')
  const cur = fs.readFileSync(f, 'utf8')
  // 前提：npm run new 產生的 manifest 沒有 network 段
  expect(cur, 'new 產生的 manifest 不應已有 network 段').not.toMatch(/^network:/m)
  const sep = cur.endsWith('\n') ? '' : '\n'
  fs.writeFileSync(f, cur + sep + 'network:\n  allow:\n' + hosts.map((h) => `    - ${h}\n`).join(''))
}

test.describe('I 打包前 cap 提醒', () => {
  test('I1 network.allow 列平台已涵蓋的主機：三條 manifest 警告各附 cap 建議與文件連結，自家網域不警告', async ({ app }) => {
    const dir = await newItem(app)
    addNetwork(dir, ['api.openai.com', 'api.search.brave.com', 'places.googleapis.com', 'api.my-crm.example.com'])
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(zips(app.dir).length, r.out).toBe(1)

    const w = warnings(r.out).filter((s) => s.includes('manifest.yaml'))
    expect(w, r.out).toHaveLength(3)
    const openai = w.find((s) => s.includes('api.openai.com'))
    const brave = w.find((s) => s.includes('api.search.brave.com'))
    const places = w.find((s) => s.includes('places.googleapis.com'))
    expect(openai, r.out).toBeTruthy()
    expect(brave, r.out).toBeTruthy()
    expect(places, r.out).toBeTruthy()
    expect(openai).toContain('/cap/llm')
    expect(openai).toContain('/cap/ocr')
    expect(brave).toContain('/cap/search')
    expect(places).toContain('/cap/places')
    for (const s of w) expect(s).toContain(DOC)
    expect(r.out).not.toContain('api.my-crm.example.com')
  })

  test('I2 同一主機大小寫不同列兩次：只警告一次', async ({ app }) => {
    const dir = await newItem(app)
    addNetwork(dir, ['api.openai.com', 'API.OpenAI.com'])
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    const w = warnings(r.out).filter((s) => /api\.openai\.com/i.test(s))
    expect(w, r.out).toHaveLength(1)
    expect(r.out.match(/api\.openai\.com/gi)?.length ?? 0, r.out).toBe(1)
  })

  test('I3 env.example 的平台金鑰名警告兩條；註解行與自家金鑰不警告，輸出不含金鑰值', async ({ app }) => {
    const dir = await newItem(app)
    const f = path.join(dir, 'env.example')
    const cur = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
    const sep = cur === '' || cur.endsWith('\n') ? '' : '\n'
    fs.writeFileSync(
      f,
      cur + sep + 'OPENAI_API_KEY=sk-fake-123\nexport BRAVE_SEARCH_API_KEY=\n# GOOGLE_PLACES_API_KEY=x\nMY_CRM_API_KEY=crm-secret-999\n',
    )
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(zips(app.dir).length, r.out).toBe(1)

    const w = warnings(r.out).filter((s) => s.includes('env.example'))
    expect(w, r.out).toHaveLength(2)
    const openai = w.find((s) => s.includes('OPENAI_API_KEY'))
    const brave = w.find((s) => s.includes('BRAVE_SEARCH_API_KEY'))
    expect(openai, r.out).toBeTruthy()
    expect(brave, r.out).toBeTruthy()
    expect(openai).toContain('/cap/llm')
    expect(brave).toContain('/cap/search')
    expect(r.out).not.toContain('GOOGLE_PLACES_API_KEY')
    expect(r.out).not.toContain('MY_CRM_API_KEY')
    expect(r.out).not.toContain('sk-fake-123')
    expect(r.out).not.toContain('crm-secret-999')
  })

  test('I4 new 原樣直接打包：除了示範值提醒，沒有任何警告，exit 0', async ({ app }) => {
    await newItem(app)
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(warnings(r.out), r.out).toEqual([])
    expect(zips(app.dir).length, r.out).toBe(1)
  })

  test('I5 列 api.openai.com 又列不合格式的 bad_host.example.com：先印警告再印「未產出 zip」錯誤，exit 1、沒有 zip', async ({ app }) => {
    const dir = await newItem(app)
    addNetwork(dir, ['api.openai.com', 'bad_host.example.com'])
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(1)
    expect(zips(app.dir)).toEqual([])
    const warnAt = r.out.indexOf('警告:')
    const errAt = r.out.indexOf('未產出 zip')
    expect(warnAt, r.out).toBeGreaterThanOrEqual(0)
    expect(errAt, r.out).toBeGreaterThanOrEqual(0)
    expect(r.out.slice(warnAt)).toContain('api.openai.com')
    expect(warnAt).toBeLessThan(errAt)
  })

  // env.example 附加內容後打包
  function addEnv(dir, body) {
    const f = path.join(dir, 'env.example')
    const cur = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
    const sep = cur === '' || cur.endsWith('\n') ? '' : '\n'
    fs.writeFileSync(f, cur + sep + body)
  }
  const envWarnings = (out) => warnings(out).filter((s) => s.includes('env.example'))

  test('I6 名稱含 OPENAI／BRAVE／PLACES 一詞就提醒：每個服務一條，不輸出值', async ({ app }) => {
    const dir = await newItem(app)
    addEnv(dir, 'OPENAI_MODEL=gpt-x\nMY_OPENAI_TOKEN=tok-secret-1\nBRAVE_X=1\nPLACES_ID=abc\n')
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(zips(app.dir).length, r.out).toBe(1)

    const w = envWarnings(r.out)
    expect(w, r.out).toHaveLength(3)
    const openai = w.find((s) => s.includes('OPENAI_MODEL'))
    const brave = w.find((s) => s.includes('BRAVE_X'))
    const places = w.find((s) => s.includes('PLACES_ID'))
    expect(openai, r.out).toBeTruthy()
    expect(brave, r.out).toBeTruthy()
    expect(places, r.out).toBeTruthy()
    expect(openai).toContain('MY_OPENAI_TOKEN')
    expect(openai).toContain('自備 OpenAI')
    expect(openai).toContain('/cap/llm')
    expect(brave).toContain('/cap/search')
    expect(places).toContain('/cap/places')
    expect(r.out).not.toContain('tok-secret-1')
  })

  test('I7 名稱只是字串黏在一起（XOPENAI_KEY／OPENAIKEY／OPENAI2_KEY）不提醒', async ({ app }) => {
    const dir = await newItem(app)
    addEnv(dir, 'XOPENAI_KEY=1\nOPENAIKEY=1\nOPENAI2_KEY=1\n')
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(zips(app.dir).length, r.out).toBe(1)
    expect(warnings(r.out), r.out).toEqual([])
  })

  test('I8 名稱含 AZURE 一詞（AZURE_OPENAI_KEY）略過，不提醒', async ({ app }) => {
    const dir = await newItem(app)
    addEnv(dir, 'AZURE_OPENAI_KEY=1\n')
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(zips(app.dir).length, r.out).toBe(1)
    expect(warnings(r.out), r.out).toEqual([])
  })

  test('I9 同一服務 7 個名稱：只一條警告，列前 5 個並註明「等 7 個」', async ({ app }) => {
    const dir = await newItem(app)
    addEnv(dir, ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((c) => `OPENAI_${c}=\n`).join(''))
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(zips(app.dir).length, r.out).toBe(1)
    const w = envWarnings(r.out)
    expect(w, r.out).toHaveLength(1)
    expect(w[0]).toContain('OPENAI_A、OPENAI_B、OPENAI_C、OPENAI_D、OPENAI_E')
    expect(w[0]).toContain('等 7 個')
    expect(r.out).not.toContain('OPENAI_F')
    expect(r.out).not.toContain('OPENAI_G')
  })
})
