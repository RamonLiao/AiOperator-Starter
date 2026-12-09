import fs from 'node:fs'
import path from 'node:path'
import { test, expect, walk, portsFree } from './fixtures/base.js'

const CJK = /[一-鿿]/
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8')

test.describe('E 建自己的項目', () => {
  test('E1 new 複製出新項目，不含 .venv 等，名稱全換掉', async ({ app, page }) => {
    // 先跑過 daily_note 的 preview（產生 .venv／node_modules／dist／.aiop-data）
    const srv = await app.start('preview', 'daily_note')
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('先存一筆，產生 .aiop-data')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
    await srv.stop()
    expect(fs.existsSync(path.join(app.dir, 'daily_note/.aiop-data'))).toBe(true)

    const r = await app.run(['new', '--', 'my_first_tool'])
    expect(r.code, r.out).toBe(0)
    const dir = path.join(app.dir, 'my_first_tool')
    expect(fs.existsSync(dir)).toBe(true)
    const names = walk(dir).map((n) => path.basename(n))
    for (const bad of ['.venv', 'node_modules', 'dist', '.aiop-data']) expect(names).not.toContain(bad)
    const manifest = read(dir, 'manifest.yaml')
    expect(manifest).toMatch(/^name: my_first_tool$/m)
    expect(manifest).toMatch(/^version: 0\.1\.0$/m)
    expect(read(dir, 'ops.yaml')).toMatch(/prefix: \/v1\/vendor\/my_first_tool/)
    expect(read(dir, 'frontend/api.ts')).toContain('my_first_tool')
    expect(read(dir, 'frontend/api.ts')).not.toContain('daily_note')
    expect(read(dir, 'SKILL.md')).toContain('my_first_tool')
    expect(read(dir, 'SKILL.md')).not.toContain('daily_note')
  })

  test('E2 預覽新項目並儲存一筆', async ({ app, page }) => {
    test.setTimeout(240_000)
    const r = await app.run(['new', '--', 'my_first_tool'])
    expect(r.code, r.out).toBe(0)
    const srv = await app.start('preview', 'my_first_tool')
    await page.goto(srv.url)
    await expect(page.getByRole('heading', { name: 'my_first_tool' })).toBeVisible()
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('新項目的第一筆')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
  })

  for (const [id, name, hint] of [
    ['E3a', 'My-Tool', null],
    ['E3b', 'ab', null],
    ['E3c', 'daily_note', /已存在/],
  ]) {
    test(`${id} new -- ${name} 報中文錯誤且不產生資料夾`, async ({ app }) => {
      const before = fs.readdirSync(app.dir).sort()
      const r = await app.run(['new', '--', name])
      expect(r.code).not.toBe(0)
      expect(r.out).toMatch(CJK)
      if (hint) expect(r.out).toMatch(hint)
      else expect(r.out).toMatch(/小寫|規則/)
      expect(fs.readdirSync(app.dir).sort()).toEqual(before)
    })
  }

  test('E4 資料夾名與 manifest name 不同時 preview／pack 報錯停止', async ({ app }) => {
    fs.cpSync(path.join(app.dir, 'daily_note'), path.join(app.dir, 'other_name'), {
      recursive: true,
      filter: (s) => !/node_modules|\.venv|\/dist/.test(s),
    })
    for (const cmd of ['preview', 'pack']) {
      const r = await app.run([cmd, '--', 'other_name'], { timeout: 60_000 })
      expect(r.code, r.out).not.toBe(0)
      expect(r.code).not.toBe('timeout')
      expect(r.out).toContain('other_name')
      expect(r.out).toContain('daily_note')
      expect(r.out).toContain('manifest')
      expect(r.out).not.toMatch(/已啟動/)
    }
    expect(fs.readdirSync(app.dir).filter((n) => n.endsWith('.zip'))).toEqual([])
    expect(await portsFree()).toBe(true)
  })

  test('E5 manifest name 不合規則（My_Item）時不啟動、不產 zip', async ({ app }) => {
    const dir = path.join(app.dir, 'My_Item')
    fs.cpSync(path.join(app.dir, 'daily_note'), dir, {
      recursive: true,
      filter: (s) => !/node_modules|\.venv|\/dist/.test(s),
    })
    fs.writeFileSync(path.join(dir, 'manifest.yaml'), read(dir, 'manifest.yaml').replace(/^name: .*$/m, 'name: My_Item'))
    for (const cmd of ['preview', 'pack']) {
      const r = await app.run([cmd, '--', 'My_Item'], { timeout: 60_000 })
      expect(r.code, r.out).not.toBe(0)
      expect(r.code).not.toBe('timeout')
      expect(r.out).toMatch(CJK)
      expect(r.out).toMatch(/小寫|規則/)
      expect(r.out).not.toMatch(/已啟動/)
    }
    expect(fs.readdirSync(app.dir).filter((n) => n.endsWith('.zip'))).toEqual([])
    expect(await portsFree()).toBe(true)
  })
})
