// 表單預設時間：台北時間「下一個整點起 1 小時」。台灣沒有日光節約（固定 +08:00），不看瀏覽器的本機時區。
// 台北 22 點的下一個整點是 23:00，同一天內結束只能到 23:59；23 點的下一個整點是隔天 00:00。
export type Slot = { date: string; start: string; end: string }

const pad = (n: number) => String(n).padStart(2, '0')

export function nextHourSlot(now: Date): Slot {
  const t = new Date(now.getTime() + 8 * 3600 * 1000) // 用 UTC 欄位讀出的就是台北時間
  const hour = t.getUTCHours()
  const day = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  if (hour === 23) return { date: day(new Date(t.getTime() + 24 * 3600 * 1000)), start: '00:00', end: '01:00' }
  return { date: day(t), start: `${pad(hour + 1)}:00`, end: hour === 22 ? '23:59' : `${pad(hour + 2)}:00` }
}
