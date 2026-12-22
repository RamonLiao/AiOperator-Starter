import { useRef, useState, type KeyboardEvent } from 'react'
import { TABS } from './registry'
import { StepCard } from './lib/ui'

// onBalance：平台外框可傳入餘額更新，示範項目用不到，保留簽名與範例一致。
export default function Page({ locked }: { locked: boolean; onBalance?: (balance: number) => void }) {
  const [active, setActive] = useState(0)
  // 打開過的分頁：第一次打開才掛載，之後切走只隱藏、不卸載（輸入、進行中的請求與結果都留著）
  const [opened, setOpened] = useState<number[]>([0])
  const btns = useRef<Array<HTMLButtonElement | null>>([])

  if (TABS.length === 0) {
    return <p className="p-4 text-sm text-muted-foreground">這個項目還沒有任何能力。</p>
  }
  const currentIndex = Math.min(active, TABS.length - 1)
  const current = TABS[currentIndex]
  const shown = opened.includes(currentIndex) ? opened : [...opened, currentIndex] // 這一輪就要看到，不等 effect

  function go(i: number) {
    setActive(i)
    setOpened((o) => (o.includes(i) ? o : [...o, i]))
  }

  function onKeyDown(e: KeyboardEvent, i: number) {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    const next = (i + dir + TABS.length) % TABS.length
    go(next)
    btns.current[next]?.focus()
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      {/* 手機寬度放不下時橫向捲動，不換行 */}
      <div role="tablist" aria-label="能力分頁" className="flex flex-nowrap gap-2 overflow-x-auto">
        {TABS.map((t, i) => (
          <button
            key={t.tab}
            ref={(el) => {
              btns.current[i] = el
            }}
            role="tab"
            id={`tab-${i}`}
            aria-selected={current === t}
            aria-controls={shown.includes(i) ? `tab-panel-${i}` : undefined}
            tabIndex={current === t ? 0 : -1}
            className={
              'whitespace-nowrap rounded-md border px-3 py-2 ' +
              (current === t ? 'bg-primary text-primary-foreground' : 'bg-muted')
            }
            onClick={() => go(i)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {t.tab}
          </button>
        ))}
      </div>
      {/* 打開過的分頁都留在畫面上，切走的只加 hidden（不可被 Tab 鍵或讀屏碰到）：
          卸載會讓日曆的 event_id、寄信與建立表單途中的結果不見，使用者會以為沒做而重做；只有重新整理或關閉頁面才會遺失 */}
      {shown.map((i) => (
        <div
          key={TABS[i].tab}
          role="tabpanel"
          id={`tab-panel-${i}`}
          aria-labelledby={`tab-${i}`}
          hidden={i !== currentIndex}
          className="space-y-4"
        >
          {TABS[i].note && <p className="text-sm text-muted-foreground">{TABS[i].note}</p>}
          {TABS[i].panels.map(({ id, label, Panel }) => (
            <StepCard key={id} title={label}>
              <Panel locked={locked} />
            </StepCard>
          ))}
        </div>
      ))}
    </div>
  )
}
