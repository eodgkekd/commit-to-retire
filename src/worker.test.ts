import { describe, expect, it, vi } from 'vitest'
import indexHtml from '../index.html?raw'
import worker from './worker'
import { randomGame } from './engine/bot'
import { endingResult } from './engine/career'
import { evaluateRetirement } from './engine/ending'

function fixture() {
  const game = randomGame(1)
  game.retirement = evaluateRetirement(game, 'voluntary')
  return { version: 1, result: endingResult(game) }
}
function env() {
  return {
    SHARED_RESULTS: { get: vi.fn(async (_id: string): Promise<string | null> => null), put: vi.fn(async (_id: string, _value: string, _options?: { expirationTtl: number }) => {}) },
    SHARE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    ASSETS: { fetch: vi.fn(async () => new Response('app')) },
  }
}
const post = (body: unknown, headers = {}) => new Request('https://example.com/api/results', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
})

describe('공유 Worker API', () => {
  it('잘못된 결과와 큰 요청은 저장하지 않는다', async () => {
    const bindings = env()
    expect((await worker.fetch(post({ version: 1, result: {} }), bindings)).status).toBe(400)
    expect((await worker.fetch(post('a'.repeat(24001)), bindings)).status).toBe(413)
    expect((await worker.fetch(post(fixture(), { 'Content-Type': 'text/plain' }), bindings)).status).toBe(415)
    expect(bindings.SHARED_RESULTS.put).not.toHaveBeenCalled()
  })

  it('다른 출처 요청과 과도한 생성 요청을 차단한다', async () => {
    const bindings = env()
    expect((await worker.fetch(post(fixture(), { Origin: 'https://other.example' }), bindings)).status).toBe(403)
    bindings.SHARE_LIMITER.limit.mockResolvedValue({ success: false })
    expect((await worker.fetch(post(fixture()), bindings)).status).toBe(429)
    expect(bindings.SHARED_RESULTS.put).not.toHaveBeenCalled()
  })

  it('올바른 결과는 1년 만료로 저장한다', async () => {
    const bindings = env()
    const response = await worker.fetch(post(fixture()), bindings)
    expect(response.status).toBe(201)
    expect(bindings.SHARED_RESULTS.put).toHaveBeenCalledTimes(1)
    expect(bindings.SHARED_RESULTS.put.mock.calls[0][2]).toEqual({ expirationTtl: 60 * 60 * 24 * 365 })
  })

  it('저장소 실패를 성공으로 알리지 않는다', async () => {
    const bindings = env()
    bindings.SHARED_RESULTS.put.mockRejectedValue(new Error('offline'))
    expect((await worker.fetch(post(fixture()), bindings)).status).toBe(503)
  })

  it('없는 ID 조회는 캐시하지 않고 API 외 요청은 정적 앱으로 보낸다', async () => {
    const bindings = env()
    const missing = await worker.fetch(new Request('https://example.com/api/results/abcdefghijklmnop'), bindings)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('Cache-Control')).toBe('no-store')
    expect((await worker.fetch(new Request('https://example.com/api/results/bad'), bindings)).status).toBe(404)
    expect(bindings.SHARED_RESULTS.get).toHaveBeenCalledTimes(1)
    expect(await (await worker.fetch(new Request('https://example.com/'), bindings)).text()).toBe('app')
  })
})

describe('공유 링크 미리보기', () => {
  const ID = 'abcdefghijklmnop'
  const setup = (stored: string | null) => {
    const bindings = env()
    bindings.ASSETS.fetch.mockImplementation(async () => new Response(indexHtml, { headers: { ETag: '"app"' } }))
    bindings.SHARED_RESULTS.get.mockResolvedValue(stored)
    return bindings
  }
  const open = (bindings: ReturnType<typeof env>, path = `/s/${ID}`, init?: RequestInit) =>
    worker.fetch(new Request(`https://example.com${path}`, init), bindings)
  const meta = (html: string, key: string) => html.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`))?.[1]
  const cto = () => {
    const data = fixture()
    data.result.profile.name = '김커밋'
    data.result.bestRank = 'cto'
    data.result.retirement = { reason: 'voluntary', fameGrade: 'S', fameScore: 200, title: '업계의 전설' }
    data.result.jobChanges = 3
    return data
  }

  it('공통 태그는 제목·설명·절대 주소 이미지를 담는다', () => {
    expect(meta(indexHtml, 'og:title')).toBe('커밋에서 은퇴까지')
    expect(meta(indexHtml, 'og:description')).toBe(meta(indexHtml, 'description'))
    expect(meta(indexHtml, 'og:url')).toMatch(/^https:\/\//)
    expect(meta(indexHtml, 'og:image')).toMatch(/^https:\/\/.+\/og-image\.png$/)
    expect(meta(indexHtml, 'og:image:width')).toBe('1200')
    expect(meta(indexHtml, 'og:image:height')).toBe('630')
    expect(meta(indexHtml, 'twitter:card')).toBe('summary_large_image')
  })

  it('결과 링크의 HTML에 그 결과의 제목·설명·주소를 넣고 이미지는 그대로 둔다', async () => {
    const bindings = setup(JSON.stringify(cto()))
    const response = await open(bindings, `/s/${ID}?utm_source=x`, { headers: { 'If-None-Match': '"app"' } })
    const html = await response.text()
    const description = '김커밋님의 개발자 커리어: 업계의 전설 · 최고 직책 CTO · 이직 3회'
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('text/html')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('ETag')).toBeNull()
    expect(html).toContain('<title>S등급, CTO로 은퇴 | 커밋에서 은퇴까지</title>')
    for (const key of ['og:title', 'twitter:title']) expect(meta(html, key)).toBe('S등급, CTO로 은퇴')
    for (const key of ['description', 'og:description', 'twitter:description']) expect(meta(html, key)).toBe(description)
    expect(meta(html, 'og:url')).toBe(`https://example.com/s/${ID}`)
    expect(meta(html, 'og:image')).toBe(meta(indexHtml, 'og:image'))
    expect(html).toContain('<div id="root"></div>')
    // 조건부 헤더를 넘기면 자산 서버가 본문 없는 304를 줄 수 있다
    const [assetRequest] = bindings.ASSETS.fetch.mock.calls[0] as unknown as [Request]
    expect(assetRequest.url).toBe('https://example.com/')
    expect(assetRequest.headers.has('If-None-Match')).toBe(false)
  })

  it('은퇴가 아닌 길은 그 엔딩 이름을 제목에 쓴다', async () => {
    const data = cto()
    data.result.retirement = { ...data.result.retirement, reason: 'chicken', chicken: 'local' }
    expect(meta(await (await open(setup(JSON.stringify(data)))).text(), 'og:title')).toMatch(/^S등급, .+ 엔딩$/)
  })

  it('사용자가 입력한 값을 이스케이프한다', async () => {
    const data = cto()
    data.result.profile.name = `"><script>alert('1')</script>&$&$1`
    const html = await (await open(setup(JSON.stringify(data)))).text()
    expect(html).not.toContain('<script>alert')
    expect(meta(html, 'og:description')).toContain('&quot;&gt;&lt;script&gt;alert(&#39;1&#39;)&lt;/script&gt;&amp;$&amp;$1님의')
    expect(html.match(/<meta /g)).toHaveLength(indexHtml.match(/<meta /g)!.length)
  })

  it.each([
    ['없거나 만료된 결과', null],
    ['깨진 JSON', '{'],
    ['형식이 다른 결과', '{"version":1,"result":{}}'],
  ])('%s는 공통 미리보기로 정상 페이지를 보여준다', async (_label, stored) => {
    const response = await open(setup(stored))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(indexHtml)
  })

  it('저장소 조회가 실패하거나 ID 형식이 틀려도 정상 페이지를 보여준다', async () => {
    const offline = setup(null)
    offline.SHARED_RESULTS.get.mockRejectedValue(new Error('offline'))
    const failed = await open(offline)
    expect(failed.status).toBe(200)
    expect(await failed.text()).toBe(indexHtml)
    const bindings = setup(null)
    expect(await (await open(bindings, '/s/bad')).text()).toBe(indexHtml)
    expect(bindings.SHARED_RESULTS.get).not.toHaveBeenCalled()
  })

  it('예전 해시 링크가 여는 첫 화면은 저장소 조회 없이 그대로 보낸다', async () => {
    const bindings = setup(JSON.stringify(cto()))
    expect(await (await open(bindings, `/#s=${ID}`)).text()).toBe(indexHtml)
    expect(bindings.SHARED_RESULTS.get).not.toHaveBeenCalled()
  })

  it('예전 링크로 저장된 결과도 같은 ID의 새 주소로 열린다', async () => {
    const data = cto()
    delete data.result.timeline
    const html = await (await open(setup(JSON.stringify(data)))).text()
    expect(meta(html, 'og:title')).toBe('S등급, CTO로 은퇴')
  })
})
