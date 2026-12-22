/// <reference types="vite/client" />
import { expect, it } from 'vitest'

// 為什麼重要：JSX 把一段文字的換行當成一個空格。說明段落寫成多行時，「…。」換行「送出後…」畫面上會變成「…。 送出後…」，
// 中文句子之間多出一個空格（難看，也讓讀屏念出停頓）。每個面板的說明都要寫在同一行，或用 {' '} 以外的方式接起來。
// 掃描範圍：目前挑到的所有 features/*/Panel.tsx（只要有面板就掃，沒有被某個能力綁死）。
const panels = import.meta.glob('../features/*/Panel.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const CJK = '\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef'
const ENDS = new RegExp(`[${CJK}]$`)
const STARTS = new RegExp(`^[${CJK}「（]`)
const isCode = (t: string) => /^(\/\/|\/\*|\*|\{\/\*|import |const |let |return |if |case |\}|['"`])/.test(t)

export function spacingProblems(src: string): string[] {
  const lines = src.split('\n').map((l) => l.trim())
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i]
    if (!a || isCode(a)) continue
    // 同一行裡，中文標點後面接空格再接中文
    if (new RegExp(`[，。；：、？！）」] [${CJK}]`).test(a) && !/['"`]/.test(a.slice(0, a.search(/[，。；：、？！）」] /)))) out.push(`第 ${i + 1} 行：標點後有多餘空格：${a.slice(0, 40)}`)
    // 換行：這一行以中文結尾、下一行以中文開頭（JSX 會在中間補一個空格）
    const b = lines[i + 1]
    if (b && ENDS.test(a) && STARTS.test(b) && !a.includes('=') && !a.endsWith('>')) out.push(`第 ${i + 1} 行：換行會在中文之間補空格：${a.slice(-20)} ⏎ ${b.slice(0, 12)}`)
  }
  return out
}

it('偵測器本身：換行接中文、標點後有空格都抓得到；程式碼、註解與字串不誤報', () => {
  expect(spacingProblems('<p>\n  需要先連結。\n  送出後會建立。\n</p>')).toHaveLength(1)
  expect(spacingProblems('<p>需要先連結。 送出後會建立。</p>')).toHaveLength(1)
  expect(spacingProblems("// 這是註解，\n// 第二行\nconst a = '中文，'\n<p>單行。</p>")).toEqual([])
})

it('所有面板的說明段落：中文句子之間沒有多餘空格', () => {
  expect(Object.keys(panels).length).toBeGreaterThan(0) // 沒掃到任何面板就是 glob 壞了，不能當成通過
  const found = Object.entries(panels).flatMap(([file, src]) => spacingProblems(src).map((p) => `${file} ${p}`))
  expect(found).toEqual([])
})
