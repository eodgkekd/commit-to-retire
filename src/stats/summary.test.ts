import { expect, it } from 'vitest'
import { summarize, type StatRow } from './summary'

const row = (event: string, runs: number | string, year: number | string = 0, detail = '', grade = ''): StatRow => ({ event, runs, year, detail, grade })

it('시작·완주·멈춘 연차·엔딩·등급·공유를 요약한다', () => {
  // 10판 시작: 4판은 1년 차에, 3판은 2년 차에 멈추고 3판은 2년을 마치고 끝났다
  const text = summarize([
    row('start', '10'), row('year', '6', '1'),
    row('end', 2, 2, 'voluntary', 'D'), row('end', 1, 2, 'burnout', 'S'),
    row('share', 1, 0, 'link'),
  ])
  expect(text).toContain('시작한 판: 10')
  expect(text).toContain('끝까지 한 판: 3 (30.0%)')
  expect(text).toContain('  1년 차: 4판 (시작한 판의 40.0%)\n  2년 차: 3판 (시작한 판의 30.0%)\n\n')
  expect(text).toContain('  voluntary: 2판 (66.7%)\n  burnout: 1판 (33.3%)')
  expect(text).toContain('  S: 1판 (33.3%)\n  D: 2판 (66.7%)')
  expect(text).toContain('  link: 1판 (33.3%)')
})

it('데이터가 없거나 이벤트가 누락돼도 깨지지 않는다', () => {
  expect(summarize([])).toContain('시작한 판: 0')
  expect(summarize([row('year', 5, 3)])).not.toMatch(/-\d|NaN|Infinity/)
})
