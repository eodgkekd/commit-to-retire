// 익명 플레이 통계 전송. 게임 상태의 변화를 밖에서 지켜보다가 보낸다 (엔진과 스토어는 통계를 모른다).
// main.tsx가 운영 빌드에서만 켠다. 켜지 않으면 아무것도 저장하거나 보내지 않는다.
// 전송은 한 번만 시도하고 결과를 기다리지 않는다. 어떤 실패도 게임으로 올라가지 않는다.

import { endingFor } from '../engine/endings'
import type { GameState } from '../engine/types'
import type { ShareMethod, StatEvent } from './event'

const KEY = 'commit-to-retire-stats-v1'

/** 이어하기를 해도 같은 판으로 세고, 같은 이벤트를 두 번 보내지 않기 위한 기록. 세이브와 따로 둔다 */
interface RunRecord {
  /** 지금 세이브가 이 기록의 판인지 확인하는 용도. 보내지 않는다 */
  seed: number
  run: string
  year: number
  ended: boolean
  shared: ShareMethod[]
}

interface GameSource {
  subscribe: (listener: (state: { game: GameState | null }, previous: { game: GameState | null }) => void) => () => void
}

let active = false

/** 브라우저에서 추적 거부(Do Not Track, Global Privacy Control)를 켰는지 */
export function trackingRefused(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; doNotTrack?: string | null }
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1' || nav.doNotTrack === 'yes'
}

function load(): RunRecord | null {
  const r = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<RunRecord> | null
  return r && typeof r.seed === 'number' && typeof r.run === 'string' && typeof r.year === 'number' && Array.isArray(r.shared)
    ? (r as RunRecord) : null
}

/** 보내기 전에 먼저 기록한다. 기록하지 못하면 예외가 나서 보내지도 않는다 (중복보다 누락이 낫다) */
function commit(record: RunRecord, event: StatEvent) {
  localStorage.setItem(KEY, JSON.stringify(record))
  void fetch('/api/stats', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event),
    credentials: 'omit', referrerPolicy: 'origin', cache: 'no-store',
    // 탭을 닫아도 마지막 이벤트가 나가게 하고, 느린 응답은 붙잡고 있지 않는다
    keepalive: true, signal: AbortSignal.timeout(5000),
  }).catch(() => {})
}

/** 통계 때문에 게임이 멈추지 않게 모든 예외를 삼킨다. 추적 거부가 켜져 있으면 남은 기록도 지운다 */
function quietly(report: () => void) {
  if (!active) return
  try {
    if (trackingRefused()) localStorage.removeItem(KEY)
    else report()
  } catch {
    // 저장소가 막힌 브라우저 등. 통계만 포기한다
  }
}

function observe(game: GameState, previous: GameState | null) {
  if (game.seed !== previous?.seed && game.history.length === 0) {
    const run = crypto.randomUUID()
    commit({ seed: game.seed, run, year: 0, ended: false, shared: [] }, { run, event: 'start' })
    return
  }
  const record = load()
  // 통계가 생기기 전에 시작한 판처럼 시작을 세지 않은 판은 끝까지 세지 않는다
  if (!record || record.seed !== game.seed || record.ended) return
  const { run } = record
  const year = game.history.length
  if (game.retirement) {
    commit({ ...record, year, ended: true }, { run, event: 'end', year, ending: endingFor(game.retirement).key, grade: game.retirement.fameGrade })
  } else if (year > record.year) {
    commit({ ...record, year }, { run, event: 'year', year })
  }
}

/** 게임 상태를 지켜보기 시작한다. 돌려준 함수를 부르면 멈춘다 */
export function startPlayStats(source: GameSource): () => void {
  active = true
  const unsubscribe = source.subscribe(({ game }, { game: previous }) => {
    if (game && game !== previous) quietly(() => observe(game, previous))
  })
  return () => { active = false; unsubscribe() }
}

/** 내 결과의 공유 버튼을 눌렀다. 한 판에 방법마다 한 번만 센다 */
export function reportShare(method: ShareMethod) {
  quietly(() => {
    const record = load()
    if (!record?.ended || record.shared.includes(method)) return
    commit({ ...record, shared: [...record.shared, method] }, { run: record.run, event: 'share', method })
  })
}
