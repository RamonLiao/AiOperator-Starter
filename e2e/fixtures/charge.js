// 外框「確認扣點」框的共用操作（全部走使用者看得到的畫面）
import { expect } from '@playwright/test'

export const chargeDialog = (page) => page.getByRole('dialog', { name: '確認扣點' })

// 按「確認扣點」直到框關閉。框剛出現的瞬間按下不生效（測案 M8-4），所以重試到生效為止
export async function confirmCharge(page, { clickCount = 1 } = {}) {
  const dialog = chargeDialog(page)
  await expect(dialog).toBeVisible()
  await expect(async () => {
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: '確認扣點' }).click({ clickCount, timeout: 2000 })
    await expect(dialog).toBeHidden({ timeout: 500 })
  }).toPass({ timeout: 10_000 })
}

export async function cancelCharge(page) {
  const dialog = chargeDialog(page)
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
}

// 終端機的結算行：有一行＝真的執行過一次
export const settleLines = (srv) => srv.logs().split('\n').filter((l) => l.startsWith('[點數]'))

// 只讓「確認後那次」的回應變慢（放行後原樣交還）。確認前的詢問回 428，要照常放過，框才跳得出來
export async function holdConfirmed(page, pattern) {
  let release
  const gate = new Promise((r) => (release = r))
  // e2e-allow: 模擬網路延遲，不改回應內容
  await page.route(pattern, async (route) => {
    const resp = await route.fetch()
    if (resp.status() !== 428) await gate
    await route.fulfill({ response: resp })
  })
  return release
}
