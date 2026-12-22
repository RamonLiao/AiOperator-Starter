import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

// 為什麼不用真的 registry：Page 的行為（分頁、卸載、鎖定）不能依賴任何特定能力，
// 否則廠商用 npm run pick 挑掉那個能力後，這支測試就會壞。
const paid = vi.hoisted(() => ({ calls: 0, bMounts: 0, pending: [] as Array<(v: string) => void> }))

vi.mock('./registry', async () => {
  const { createElement: h, useState, useEffect } = await import('react')
  const ui = await import('./lib/ui')
  function PanelA({ locked }: { locked: boolean }) {
    const task = ui.useTask()
    const [result, setResult] = useState('')
    return h('div', null,
      h(ui.ConfirmAction, {
        label: '送出 A（會扣點）', busyLabel: 'A 送出中…', summary: '這次會扣點', disabled: locked,
        onConfirm: async () => {
          const r = await task.run(() => new Promise<string>((resolve) => { paid.calls += 1; paid.pending.push(resolve) }))
          if (r) setResult(r.value)
        },
      }),
      h('button', { disabled: locked }, '寫入 A'),
      result ? h('p', null, 'A 結果：' + result) : null,
      task.error ? h(ui.ErrorText, null, task.error) : null)
  }
  function PanelB() {
    const [v, setV] = useState('')
    useEffect(() => {
      paid.bMounts += 1
    }, [])
    return h('div', null, h('p', null, 'B 畫面'), h('input', { 'aria-label': 'B 輸入', value: v, onChange: (e: { target: { value: string } }) => setV(e.target.value) }))
  }
  return {
    TABS: [
      { tab: '分頁甲', panels: [{ id: 'a', label: '能力 A', Panel: PanelA }] },
      { tab: '分頁乙', note: '分頁乙的說明文字', panels: [{ id: 'b', label: '能力 B', Panel: PanelB }] },
    ],
  }
})

import Page from './Page'

beforeEach(() => {
  paid.calls = 0
  paid.bMounts = 0
  paid.pending = []
})
afterEach(cleanup)

const tab = (name: string) => screen.getByRole('tab', { name })

it('分頁鈕有 role=tab 與 aria-selected，點擊後切換；切走的面板留著但被隱藏', () => {
  render(<Page locked={false} />)
  expect(screen.getByRole('tablist')).toBeTruthy()
  expect(tab('分頁甲').getAttribute('aria-selected')).toBe('true')
  expect(tab('分頁乙').getAttribute('aria-selected')).toBe('false')
  fireEvent.click(tab('分頁乙'))
  expect(tab('分頁甲').getAttribute('aria-selected')).toBe('false')
  expect(tab('分頁乙').getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText('B 畫面')).toBeTruthy()
  // 為什麼重要：卸載會讓進行中的結果與日曆的 event_id 遺失，使用者會以為沒做而重做
  expect(screen.getByText('寫入 A')).toBeTruthy()
  expect(screen.getByText('寫入 A').closest('[hidden]')).not.toBeNull()
  expect(screen.queryByRole('button', { name: '寫入 A' })).toBeNull() // 隱藏的面板不會被讀屏或 Tab 鍵碰到
})

it('tab 與 tabpanel 的 aria 對應：aria-controls 指到存在的面板，面板用 aria-labelledby 指回分頁鈕', () => {
  render(<Page locked={false} />)
  fireEvent.click(tab('分頁乙'))
  for (const name of ['分頁甲', '分頁乙']) {
    const id = tab(name).getAttribute('aria-controls')!
    const panel = document.getElementById(id)!
    expect(panel.getAttribute('role')).toBe('tabpanel')
    expect(panel.getAttribute('aria-labelledby')).toBe(tab(name).id)
  }
  expect(screen.getAllByRole('tabpanel')).toHaveLength(1) // 只有目前這個沒被隱藏
})

it('沒打開過的分頁不掛載：不發請求、不跑它的副作用；打開後才掛載一次，切來切去不重複掛載', () => {
  render(<Page locked={false} />)
  expect(paid.bMounts).toBe(0)
  expect(screen.queryByText('B 畫面')).toBeNull()
  expect(tab('分頁甲').getAttribute('aria-controls')).not.toBeNull()
  expect(tab('分頁乙').getAttribute('aria-controls')).toBeNull() // 面板不存在，不指向不存在的 id
  fireEvent.click(tab('分頁乙'))
  expect(paid.bMounts).toBe(1)
  for (const n of ['分頁甲', '分頁乙', '分頁甲', '分頁乙']) fireEvent.click(tab(n))
  expect(paid.bMounts).toBe(1)
})

it('方向鍵切換分頁也會掛載新分頁', () => {
  render(<Page locked={false} />)
  fireEvent.keyDown(tab('分頁甲'), { key: 'ArrowRight' })
  expect(tab('分頁乙').getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText('B 畫面')).toBeTruthy()
})

it('A 分頁送出慢請求後切到 B：B 畫面不變；A 的結果晚回來後，切回 A 看得到結果，且沒有重送', async () => {
  // 為什麼重要：切走不能讓進行中的結果消失（使用者會以為沒做而重做），也不能讓它蓋掉別的分頁
  render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '送出 A（會扣點）' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  expect(paid.calls).toBe(1)

  fireEvent.click(tab('分頁乙'))
  fireEvent.change(screen.getByLabelText('B 輸入'), { target: { value: 'hello' } })
  await act(async () => { paid.pending[0]('舊結果') })

  expect((screen.getByLabelText('B 輸入') as HTMLInputElement).value).toBe('hello')
  expect(screen.queryByText(/舊結果/)?.closest('[hidden]')).not.toBeNull() // 結果在 A 的面板裡（隱藏中），沒有出現在 B
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.click(tab('分頁甲'))
  expect(screen.getByText('A 結果：舊結果')).toBeTruthy()
  expect(screen.getByText('A 結果：舊結果').closest('[hidden]')).toBeNull()
  expect(paid.calls).toBe(1)
})

it('A 分頁處理中切走再切回：仍顯示處理中，不能再送一次', () => {
  render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '送出 A（會扣點）' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  fireEvent.click(tab('分頁乙'))
  fireEvent.click(tab('分頁甲'))
  expect((screen.getByRole('button', { name: 'A 送出中…' }) as HTMLButtonElement).disabled).toBe(true)
  expect(paid.calls).toBe(1)
})

it('切走再切回，輸入內容還在', () => {
  render(<Page locked={false} />)
  fireEvent.click(tab('分頁乙'))
  fireEvent.change(screen.getByLabelText('B 輸入'), { target: { value: '我打的字' } })
  fireEvent.click(tab('分頁甲'))
  fireEvent.click(tab('分頁乙'))
  expect((screen.getByLabelText('B 輸入') as HTMLInputElement).value).toBe('我打的字')
})

it('切換分頁本身不會呼叫任何 paid API（含第一次打開別的分頁）', () => {
  render(<Page locked={false} />)
  for (const n of ['分頁乙', '分頁甲', '分頁乙', '分頁甲']) fireEvent.click(tab(n))
  expect(paid.calls).toBe(0)
})

it('locked 時寫入與扣點按鈕都停用；解鎖後可按', () => {
  const { rerender } = render(<Page locked={true} />)
  expect((screen.getByRole('button', { name: '送出 A（會扣點）' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '寫入 A' }) as HTMLButtonElement).disabled).toBe(true)
  rerender(<Page locked={false} />)
  expect((screen.getByRole('button', { name: '送出 A（會扣點）' }) as HTMLButtonElement).disabled).toBe(false)
  expect((screen.getByRole('button', { name: '寫入 A' }) as HTMLButtonElement).disabled).toBe(false)
})

it('分頁有說明（note）時顯示在該分頁最上方，沒有就不出現；說明在隱藏的分頁裡', () => {
  // 為什麼重要：分頁上方的連線說明要讓只挑一種能力的項目也看得到，沒挑的項目則不能殘留
  render(<Page locked={false} />)
  expect(screen.queryByText('分頁乙的說明文字')).toBeNull()
  fireEvent.click(tab('分頁乙'))
  const note = screen.getByText('分頁乙的說明文字')
  const panel = screen.getByRole('tabpanel')
  expect(panel.contains(note)).toBe(true)
  expect(panel.firstElementChild).toBe(note)
  fireEvent.click(tab('分頁甲'))
  expect(screen.getByRole('tabpanel').textContent).not.toContain('分頁乙的說明文字')
})
