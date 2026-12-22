/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ listStations: vi.fn() }))

import envExample from '../../../env.example?raw'
import manifestYaml from '../../../manifest.yaml?raw'
import opsYaml from '../../../ops.yaml?raw'
import * as api from './api'
import Panel from './Panel'

const S1 = { id: '0990', name: '南港', address: '台北市南港區' }

beforeEach(() => {
  vi.mocked(api.listStations).mockReset().mockResolvedValue({ configured: true, stations: [S1] })
})
afterEach(cleanup)

it('漂移守衛：manifest 只放行 TDX 一個網域、env.example 兩個選填變數、ops.yaml 有 /stations', () => {
  expect(manifestYaml).toMatch(/^network:\n {2}allow:\n {4}- tdx\.transportdata\.tw\n?$/m)
  expect((manifestYaml.match(/^ {4}- /gm) ?? []).length).toBe(1)
  expect(envExample.match(/^[A-Z][A-Z0-9_]*=/gm)).toEqual(['TDX_CLIENT_ID=', 'TDX_CLIENT_SECRET='])
  expect(envExample.match(/^# .*選填.*\n[A-Z]/gm)?.length).toBe(2)
  expect(opsYaml).toMatch(/path: \/stations, kind: read \}/)
})

it('開啟時列出車站：名稱、地址、代號都是純文字', async () => {
  vi.mocked(api.listStations).mockResolvedValue({ configured: true, stations: [{ ...S1, name: '<img src=x onerror=alert(1)>' }] })
  render(<Panel locked={false} />)
  await screen.findByText('<img src=x onerror=alert(1)>')
  expect(document.querySelector('img')).toBeNull()
  expect(document.querySelector('a')).toBeNull()
  expect(document.body.textContent).toContain('台北市南港區')
})

it('沒設定：寫出兩個變數名稱、本機放 env.local、上架後在平台填入；沒有車站清單', async () => {
  vi.mocked(api.listStations).mockResolvedValue({ configured: false, stations: [] })
  render(<Panel locked={false} />)
  await screen.findByText(/還沒設定/)
  const t = document.body.textContent ?? ''
  for (const s of ['TDX_CLIENT_ID', 'TDX_CLIENT_SECRET', 'env.local', '上架後', '平台']) expect(t).toContain(s)
  expect(screen.queryByText('南港')).toBeNull()
  expect(screen.queryByText(/代號/)).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('畫面文字不含看起來像金鑰的值', async () => {
  vi.mocked(api.listStations).mockResolvedValue({ configured: false, stations: [] })
  render(<Panel locked={false} />)
  await screen.findByText(/還沒設定/)
  expect(document.body.textContent).not.toMatch(/[A-Za-z0-9_-]{24,}/)
})

it('沒有車站時說明沒有資料', async () => {
  vi.mocked(api.listStations).mockResolvedValue({ configured: true, stations: [] })
  render(<Panel locked={false} />)
  await screen.findByText(/沒有回傳/)
})

it('讀取失敗：顯示原因（role=alert），可按重新整理再試', async () => {
  vi.mocked(api.listStations).mockRejectedValueOnce(new Error('TDX 金鑰不正確。請管理員檢查 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET。'))
  render(<Panel locked={false} />)
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('TDX_CLIENT_ID')
  fireEvent.click(screen.getByRole('button', { name: '重新整理' }))
  await screen.findByText('南港')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('載入中停用重新整理（避免連點重複換 token）；locked 時也停用', async () => {
  let done!: (v: { configured: boolean; stations: (typeof S1)[] }) => void
  vi.mocked(api.listStations).mockReturnValueOnce(new Promise((res) => { done = res }))
  render(<Panel locked={false} />)
  const btn = () => screen.getByRole('button', { name: '重新整理' }) as HTMLButtonElement
  expect(btn().disabled).toBe(true)
  done({ configured: true, stations: [S1] })
  await screen.findByText('南港')
  expect(btn().disabled).toBe(false)
  cleanup()
  render(<Panel locked />)
  expect(btn().disabled).toBe(true)
})

it('說明對外連線只能連 manifest 宣告的網域', async () => {
  render(<Panel locked={false} />)
  await screen.findByText('南港')
  const t = document.body.textContent ?? ''
  expect(t).toContain('tdx.transportdata.tw')
  expect(t).toContain('network.allow')
})
