// 익명 플레이 통계 이벤트의 형식. 브라우저(tracker.ts)와 서버(worker.ts)가 같이 쓴다.
// 여기 적힌 항목이 모으는 값의 전부다. 항목을 늘리면 README의 '플레이 통계'도 같이 고친다.

import { endingCatalog } from '../engine/endings'
import type { FameGrade } from '../engine/types'

export type ShareMethod = 'link' | 'image'

/** run은 판마다 새로 만드는 임의 값이다. 사람이나 기기를 가리키지 않는다 */
export type StatEvent = { run: string } & (
  | { event: 'start' }
  /** 경력 year년을 마쳤다 */
  | { event: 'year'; year: number }
  | { event: 'end'; year: number; ending: string; grade: FameGrade }
  | { event: 'share'; method: ShareMethod }
)

/** 요청 본문의 최대 크기. 가장 긴 이벤트도 이 절반이 안 된다 */
export const STAT_MAX_BYTES = 512

const MAX_YEAR = 60
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const GRADES: unknown[] = ['S', 'A', 'B', 'C', 'D']
const METHODS: unknown[] = ['link', 'image']
const FIELDS: Record<StatEvent['event'], string[]> = {
  start: [], year: ['year'], end: ['year', 'ending', 'grade'], share: ['method'],
}

/** 허용한 이벤트와 값만 통과시킨다. 모르는 필드가 하나라도 있으면 버린다 (이름 같은 값이 섞여 들어오지 않게) */
export function parseStatEvent(value: unknown): StatEvent | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (typeof v.event !== 'string' || !Object.hasOwn(FIELDS, v.event)) return null
  const fields = ['run', 'event', ...FIELDS[v.event as StatEvent['event']]]
  if (Object.keys(v).length !== fields.length || !fields.every((key) => Object.hasOwn(v, key))) return null
  if (typeof v.run !== 'string' || !RUN_ID.test(v.run)) return null
  if ('year' in v && !(Number.isInteger(v.year) && (v.year as number) >= 1 && (v.year as number) <= MAX_YEAR)) return null
  if ('ending' in v && !endingCatalog.some((e) => e.key === v.ending)) return null
  if ('grade' in v && !GRADES.includes(v.grade)) return null
  if ('method' in v && !METHODS.includes(v.method)) return null
  return v as StatEvent
}

/** Analytics Engine에 쓰는 한 줄. 열 순서를 바꾸면 조회 쿼리(summary.ts)도 바꿔야 한다 */
export function toDataPoint(e: StatEvent) {
  return {
    // 판 ID를 인덱스로 둬야 샘플링이 생겨도 판 수를 정확히 셀 수 있다
    indexes: [e.run],
    blobs: [e.event, e.event === 'end' ? e.ending : e.event === 'share' ? e.method : '', e.event === 'end' ? e.grade : ''],
    doubles: ['year' in e ? e.year : 0],
  }
}
