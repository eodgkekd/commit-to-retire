import { endingPreview } from './engine/career'
import { SHARE_ID, sharePathId, shortResultUrl, validResult } from './engine/share'

interface Env {
  SHARED_RESULTS: { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl: number }): Promise<void> }
  SHARE_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> }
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) {
      const id = sharePathId(url.pathname)
      const readable = request.method === 'GET' || request.method === 'HEAD'
      return id !== null && readable ? sharePage(id, url, env) : env.ASSETS.fetch(request)
    }
    try {
      if (url.pathname === '/api/results' && request.method === 'POST') {
        const origin = request.headers.get('Origin')
        if (origin && origin !== url.origin) return json({ error: '다른 사이트에서는 저장할 수 없어요.' }, 403)
        if (!request.headers.get('Content-Type')?.startsWith('application/json')) return json({ error: 'JSON 형식이 필요해요.' }, 415)
        if (!(await env.SHARE_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) {
          return json({ error: '잠시 후 다시 시도해 주세요.' }, 429)
        }
        // 헤더를 신뢰하지 않고 실제 요청 바이트 수를 제한한다.
        const reader = request.body?.getReader()
        if (!reader) return json({ error: '결과가 없어요.' }, 400)
        const chunks: Uint8Array[] = []
        let size = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > MAX_BYTES) {
            await reader.cancel()
            return json({ error: '결과가 너무 커요.' }, 413)
          }
          chunks.push(value)
        }
        const bytes = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
        let data: unknown
        try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { return json({ error: '잘못된 결과예요.' }, 400) }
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
