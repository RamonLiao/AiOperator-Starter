import fs from 'node:fs'
import path from 'node:path'
import { test, expect, zipNames } from './fixtures/base.js'

test.describe('F 測試與打包', () => {
  test('F1 npm run test -- daily_note 前後端測試都通過', async ({ app }) => {
    test.setTimeout(240_000)
    const r = await app.run(['test', '--', 'daily_note'], { timeout: 220_000 })
    expect(r.code, r.out).toBe(0)
    // 前端 vitest 與後端 pytest 各印一次「N passed」
    expect(r.out.match(/\d+ passed/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(r.out).not.toMatch(/\d+ failed/)
  })

  test('F2 pack 產出 zip，不含 env.local／.env／.DS_Store／node_modules／.venv／.aiop-data', async ({ app }) => {
    const item = path.join(app.dir, 'daily_note')
    for (const f of ['env.local', 'Env.local', '.env', '.DS_Store']) fs.writeFileSync(path.join(item, f), 'x=1\n')
    fs.mkdirSync(path.join(item, '.aiop-data'), { recursive: true })
    fs.writeFileSync(path.join(item, '.aiop-data/kv.json'), '{}')
    fs.mkdirSync(path.join(item, 'node_modules/pkg'), { recursive: true })
    fs.writeFileSync(path.join(item, 'node_modules/pkg/index.js'), '')
    fs.mkdirSync(path.join(item, '.venv'), { recursive: true })
    fs.writeFileSync(path.join(item, '.venv/marker'), '')

    const r = await app.run(['pack', '--', 'daily_note'])
    expect(r.code, r.out).toBe(0)
    const zip = path.join(app.dir, 'daily_note-1.0.0.zip')
    expect(fs.existsSync(zip), r.out).toBe(true)
    const names = zipNames(zip)
    expect(names).toContain('manifest.yaml')
    const bases = names.map((n) => path.basename(n.replace(/\/$/, '')).toLowerCase())
    for (const bad of ['env.local', '.env', '.ds_store']) expect(bases).not.toContain(bad)
    expect(names.filter((n) => /node_modules|\.venv|\.aiop-data/.test(n))).toEqual([])
  })

  test('F3 項目內有 x.pem 時 pack 報中文錯誤指出檔名，不產 zip', async ({ app }) => {
    fs.writeFileSync(path.join(app.dir, 'daily_note/x.pem'), 'not a real key\n')
    const r = await app.run(['pack', '--', 'daily_note'])
    expect(r.code, r.out).not.toBe(0)
    expect(r.out).toContain('x.pem')
    expect(r.out).toMatch(/[一-鿿]/)
    expect(fs.readdirSync(app.dir).filter((n) => n.endsWith('.zip'))).toEqual([])
  })
})
