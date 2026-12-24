import { endingPreview } from './engine/career'
import { SHARE_ID, sharePathId, shortResultUrl, validResult } from './engine/share'
import { parseStatEvent, STAT_MAX_BYTES, toDataPoint } from './stats/event'

interface Env {
  SHARED_RESULTS: { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl: number }): Promise<void> }
  SHARE_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> }
  /** 익명 플레이 통계 (Workers Analytics Engine) */
  PLAY_STATS: { writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void }
  STATS_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> }
  ASSETS: { fetch(request: Request): Promise<Response> }
}

const MAX_BYTES = 24000
/** 공유 결과 보관 기간(초): 1년. 지나면 KV가 알아서 지운다 */
const RESULT_TTL = 60 * 60 * 24 * 365
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })

const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
  .replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** index.html에 있는 공통 미리보기 태그의 값을 바꾼다 */
function withPreview(html: string, preview: { title: string; description: string; url: string }): string {
  const values: Record<string, string> = {
    description: preview.description,
    'og:title': preview.title, 'og:description': preview.description, 'og:url': preview.url,
    'twitter:title': preview.title, 'twitter:description': preview.description,
  }
  // 값에 $&가 있어도 치환 문법으로 해석되지 않도록 함수로 바꾼다
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(preview.title)} | 커밋에서 은퇴까지</title>`)
    .replace(/(<meta (?:name|property)="([^"]+)" content=")[^"]*(")/g, (tag, open: string, key: string, close: string) =>
      Object.hasOwn(values, key) ? `${open}${escapeHtml(values[key])}${close}` : tag)
}

/** 저장된 결과의 미리보기. 없거나 만료됐거나 조회에 실패하면 null */
async function loadPreview(id: string, env: Env) {
  if (!SHARE_ID.test(id)) return null
  try {
    const stored = await env.SHARED_RESULTS.get(id)
    const data = stored ? JSON.parse(stored) : null
    return data?.version === 1 && validResult(data.result) ? endingPreview(data.result) : null
  } catch {
    return null
  }
}

/** 공유 링크 페이지. 크롤러는 JS를 실행하지 않으므로 결과의 제목·설명을 HTML에 미리 넣는다. */
async function sharePage(id: string, url: URL, env: Env): Promise<Response> {
  // 앱 HTML은 `/`에 있다. 브라우저의 조건부 헤더를 넘기면 본문 없는 304가 올 수 있어 새 요청으로 가져온다
  const [page, preview] = await Promise.all([env.ASSETS.fetch(new Request(new URL('/', url))), loadPreview(id, env)])
  if (!page.ok) return page
  const html = await page.text()
  return new Response(preview ? withPreview(html, { ...preview, url: shortResultUrl(id, url.origin) }) : html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

/** 헤더를 신뢰하지 않고 실제 바이트 수를 제한하며 본문을 읽는다 */
async function readBody(request: Request, maxBytes: number): Promise<Uint8Array | 'empty' | 'too_large'> {
  const reader = request.body?.getReader()
  if (!reader) return 'empty'
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return 'too_large'
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

const parseJson = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))

/**
 * 익명 플레이 통계 한 건을 받는다. 검증을 통과한 값만 저장하고 IP·User-Agent·쿠키는 저장하지 않는다.
 * 게임은 응답을 보지 않으므로 본문 없이 상태 코드만 돌려준다.
 */
async function collectStat(request: Request, url: URL, env: Env): Promise<Response> {
  const reply = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
  if (request.method !== 'POST') return reply(405)
  if (request.headers.get('Origin') !== url.origin) return reply(403)
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) return reply(415)
  // 브라우저가 보내지 않는 게 원칙이지만, 추적 거부 헤더가 오면 서버도 저장하지 않는다
  if (request.headers.get('DNT') === '1' || request.headers.get('Sec-GPC') === '1') return reply(204)
  try {
    // IP는 요청 수를 셀 때만 쓰고 통계에는 넣지 않는다
    if (!(await env.STATS_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) return reply(429)
    const bytes = await readBody(request, STAT_MAX_BYTES)
    if (bytes === 'too_large') return reply(413)
    if (bytes === 'empty') return reply(400)
    let data: unknown
    try { data = parseJson(bytes) } catch { return reply(400) }
    const event = parseStatEvent(data)
    if (!event) return reply(400)
    env.PLAY_STATS.writeDataPoint(toDataPoint(event))
    return reply(204)
  } catch {
    return reply(503)
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) {
      const id = sharePathId(url.pathname)
      const readable = request.method === 'GET' || request.method === 'HEAD'
      return id !== null && readable ? sharePage(id, url, env) : env.ASSETS.fetch(request)
    }
    if (url.pathname === '/api/stats') return collectStat(request, url, env)
    try {
      if (url.pathname === '/api/results' && request.method === 'POST') {
        const origin = request.headers.get('Origin')
        if (origin && origin !== url.origin) return json({ error: '다른 사이트에서는 저장할 수 없어요.' }, 403)
        if (!request.headers.get('Content-Type')?.startsWith('application/json')) return json({ error: 'JSON 형식이 필요해요.' }, 415)
        if (!(await env.SHARE_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) {
          return json({ error: '잠시 후 다시 시도해 주세요.' }, 429)
        }
        const bytes = await readBody(request, MAX_BYTES)
        if (bytes === 'empty') return json({ error: '결과가 없어요.' }, 400)
        if (bytes === 'too_large') return json({ error: '결과가 너무 커요.' }, 413)
        let data: unknown
        try { data = parseJson(bytes) } catch { return json({ error: '잘못된 결과예요.' }, 400) }
        if (!data || typeof data !== 'object' || !('version' in data) || data.version !== 1 || !('result' in data) || !validResult(data.result)) {
          return json({ error: '잘못된 결과예요.' }, 400)
        }
        const id = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12)))).replaceAll('+', '-').replaceAll('/', '_')
        await env.SHARED_RESULTS.put(id, JSON.stringify({ version: 1, result: data.result }), { expirationTtl: RESULT_TTL })
        return json({ id }, 201)
      }
      const match = url.pathname.match(/^\/api\/results\/([^/]+)$/)
      if (match && request.method === 'GET' && SHARE_ID.test(match[1])) {
        const result = await env.SHARED_RESULTS.get(match[1])
        if (!result) return json({ error: '결과를 찾지 못했어요. 공유 직후라면 잠시 후 다시 시도해 주세요.' }, 404)
        return new Response(result, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })
      }
      return json({ error: '없는 API예요.' }, 404)
    } catch {
      return json({ error: '공유 저장소에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.' }, 503)
    }
  },
}
