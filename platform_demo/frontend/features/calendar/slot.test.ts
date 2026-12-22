import { expect, it } from 'vitest'
import { nextHourSlot } from './slot'

// 一律以台北時間（UTC+8）算，與瀏覽器時區無關
const at = (iso: string) => nextHourSlot(new Date(iso))

it('下一個整點起 1 小時（台北時間）', () => {
  expect(at('2026-12-16T05:20:00Z')).toEqual({ date: '2026-12-16', start: '14:00', end: '15:00' }) // 台北 13:20
  expect(at('2026-12-16T05:00:00Z')).toEqual({ date: '2026-12-16', start: '14:00', end: '15:00' }) // 剛好整點也取下一個
  expect(at('2026-12-16T01:59:59Z')).toEqual({ date: '2026-12-16', start: '10:00', end: '11:00' })
})

it('台北時間跨日：UTC 還是前一天，但台北已是隔天', () => {
  expect(at('2026-12-16T17:30:00Z')).toEqual({ date: '2026-12-17', start: '02:00', end: '03:00' })
})

it('台北 22 點：下一個整點是 23:00，結束只能到 23:59（同一天內）', () => {
  expect(at('2026-12-16T14:10:00Z')).toEqual({ date: '2026-12-16', start: '23:00', end: '23:59' })
})

it('台北 23 點：下一個整點是隔天 00:00', () => {
  expect(at('2026-12-16T15:10:00Z')).toEqual({ date: '2026-12-17', start: '00:00', end: '01:00' })
  expect(at('2026-12-31T15:10:00Z')).toEqual({ date: '2027-01-01', start: '00:00', end: '01:00' })
})
