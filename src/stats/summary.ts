// 플레이 통계 조회 (scripts/play-stats.ts가 쓴다). Node가 바로 실행하므로 다른 모듈을 import하지 않는다.

/** 이벤트·값별 판 수. 같은 판이 같은 이벤트를 여러 번 보내도 한 번만 센다 */
export const statsQuery = (days: number) => `SELECT blob1 AS event, blob2 AS detail, blob3 AS grade, double1 AS year, count(DISTINCT index1) AS runs
FROM play_stats
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
GROUP BY event, detail, grade, year
FORMAT JSON`

/** 숫자는 문자열로 올 수도 있다 */
export interface StatRow { event: string; detail: string; grade: string; year: number | string; runs: number | string }

const percent = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '-')

export function summarize(rows: StatRow[]): string {
  const count = (match: (r: StatRow) => boolean) => rows.filter(match).reduce((sum, r) => sum + Number(r.runs), 0)
  const starts = count((r) => r.event === 'start')
  const ends = count((r) => r.event === 'end')

  const table = (key: 'detail' | 'grade', event: string, whole: number) =>
    [...new Set(rows.filter((r) => r.event === event).map((r) => r[key]))]
      .map((name) => ({ name, runs: count((r) => r.event === event && r[key] === name) }))
      .sort((a, b) => (key === 'grade' ? 'SABCD'.indexOf(a.name) - 'SABCD'.indexOf(b.name) : b.runs - a.runs))
      .map(({ name, runs }) => `  ${name}: ${runs}판 (${percent(runs, whole)})`)

  // 끝난 해에는 year 대신 end만 오므로 둘을 더해야 그해를 마친 판 수다
  const passed = (year: number) => count((r) => (r.event === 'year' || r.event === 'end') && Number(r.year) === year)
  const lastYear = Math.max(0, ...rows.map((r) => Number(r.year)))
  const stops: string[] = []
  for (let year = 0; year <= lastYear; year++) {
    const going = year === 0 ? starts : count((r) => r.event === 'year' && Number(r.year) === year)
    // 전송 누락이나 조회 기간 경계 때문에 음수가 나올 수 있다
    const stopped = Math.max(0, going - passed(year + 1))
    if (stopped > 0) stops.push(`  ${year + 1}년 차: ${stopped}판 (시작한 판의 ${percent(stopped, starts)})`)
  }

  return [
    `시작한 판: ${starts}`,
    `끝까지 한 판: ${ends} (${percent(ends, starts)})`,
    '', '멈춘 연차 (아직 하는 중인 판 포함):', ...stops,
    '', '엔딩:', ...table('detail', 'end', ends),
    '', '등급:', ...table('grade', 'end', ends),
    '', '공유 버튼을 누른 판 (끝까지 한 판 대비, 방법별로 따로 셈):', ...table('detail', 'share', ends),
  ].join('\n')
}
