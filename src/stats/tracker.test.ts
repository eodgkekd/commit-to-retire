import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { GameState } from '../engine'
import { playToEnd, randomGame } from '../engine/bot'
import { endingFor } from '../engine/endings'
import { evaluateRetirement } from '../engine/ending'
import { parseStatEvent, STAT_MAX_BYTES } from './event'
import { reportShare, startPlayStats } from './tracker'

const finished = playToEnd(randomGame(7))
const total = finished.history.length
const NAME = '비밀이름'
/** 끝난 판을 year년까지 되감은 상태 */
function at(year: number, seed = 1): GameState {
  return { ...finished, seed, profile: { ...finished.profile, name: NAME }, history: finished.history.slice(0, year), phase: 'hub', retirement: null }
}
function retired(seed = 1): GameState {
  const game = at(total, seed)
  return { ...game, phase: 'retired', retirement: evaluateRetirement(game, 'voluntary') }
}

const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }))
const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string))
const names = () => sent().map((e) => (e.event === 'year' ? `year${e.year}` : e.event === 'share' ? `share:${e.method}` : e.event))
let saved: Map<string, string>
let stop = () => {}
function begin(game: GameState | null = null) {
  stop()
  const store = create<{ game: GameState | null }>()(() => ({ game }))
  stop = startPlayStats(store)
  return store
}

beforeEach(() => {
  saved = new Map()
  fetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k),
  })
})
afterEach(() => { stop(); stop = () => {}; vi.unstubAllGlobals() })

describe('플레이 통계 전송', () => {
  it('한 판을 시작부터 공유까지 한 번씩만, 서버가 받는 형식으로 보낸다', () => {
    const store = begin()
    for (let year = 0; year < total; year++) {
      store.setState({ game: at(year) })
      store.setState({ game: at(year) })
    }
    // 정년은 연말 화면에서 이미 은퇴가 정해지고, 그 화면을 닫으면 상태가 한 번 더 바뀐다
    store.setState({ game: { ...retired(), phase: 'year_end' } })
    store.setState({ game: retired() })
    for (const method of ['link', 'link', 'image', 'image'] as const) reportShare(method)

    expect(names()).toEqual(['start', ...Array.from({ length: total - 1 }, (_, i) => `year${i + 1}`), 'end', 'share:link', 'share:image'])
    const events = sent()
    expect(new Set(events.map((e) => e.run)).size).toBe(1)
    const retirement = retired().retirement!
    expect(events.find((e) => e.event === 'end')).toMatchObject({ year: total, ending: endingFor(retirement).key, grade: retirement.fameGrade })
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe('/api/stats')
      expect(init).toMatchObject({ credentials: 'omit', keepalive: true })
      expect(parseStatEvent(JSON.parse(init.body as string))).not.toBeNull()
      expect((init.body as string).length).toBeLessThan(STAT_MAX_BYTES / 2)
      expect(init.body).not.toContain(NAME)
      expect(init.body).not.toContain('seed')
    }
  })

  it('새로고침하고 이어해도 같은 판으로 세고 다시 보내지 않는다', () => {
    begin().setState({ game: at(0) })
    begin(at(0)).setState({ game: at(1) })
    begin(at(1)).setState({ game: { ...at(1) } })
    expect(names()).toEqual(['start', 'year1'])
    expect(sent()[0].run).toBe(sent()[1].run)
  })

  it('판마다 ID를 새로 만든다', () => {
    const store = begin()
    store.setState({ game: at(0, 1) })
    store.setState({ game: at(0, 2) })
    expect(names()).toEqual(['start', 'start'])
    expect(sent()[0].run).not.toBe(sent()[1].run)
  })

  it('통계가 생기기 전에 시작한 판은 세지 않는다', () => {
    const store = begin(at(3))
    store.setState({ game: at(4) })
    store.setState({ game: retired() })
    reportShare('link')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])('추적 거부(%o)면 보내지 않고 남은 기록도 지운다', (refusal) => {
    const store = begin()
    store.setState({ game: at(0) })
    expect(saved.size).toBe(1)
    fetchMock.mockClear()
    vi.stubGlobal('navigator', refusal)
    store.setState({ game: at(1) })
    store.setState({ game: at(0, 2) })
    store.setState({ game: retired(2) })
    reportShare('link')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(saved.size).toBe(0)
  })

  it('켜지 않으면(개발 서버·테스트·봇) 보내지 않는다', () => {
    begin().setState({ game: retired() })
    stop()
    reportShare('link')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['네트워크 실패', () => fetchMock.mockRejectedValue(new TypeError('offline'))],
    ['즉시 던지는 fetch', () => fetchMock.mockImplementation(() => { throw new Error('blocked') })],
    ['끝나지 않는 응답', () => fetchMock.mockImplementation(() => new Promise(() => {}))],
    ['막힌 저장소', () => vi.stubGlobal('localStorage', { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } })],
    ['깨진 기록', () => saved.set('commit-to-retire-stats-v1', '{')],
  ])('%s에도 게임 상태는 그대로 바뀐다', async (_label, breakIt) => {
    const store = begin(at(0))
    breakIt()
    for (const game of [at(1), at(0, 2), retired(2)]) {
      expect(() => store.setState({ game })).not.toThrow()
      expect(store.getState().game).toBe(game)
    }
    expect(() => reportShare('link')).not.toThrow()
    // 처리하지 않은 거부가 있으면 Vitest가 실패시킨다
    await new Promise((resolve) => setTimeout(resolve))
  })
})
