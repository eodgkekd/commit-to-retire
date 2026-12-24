// 플레이 통계를 조회해 요약한다: npm run stats [-- 일수]. 읽기만 한다.
// CLOUDFLARE_ACCOUNT_ID와 CF_STATS_TOKEN(Account Analytics: Read 권한만) 환경 변수가 필요하다.

import { statsQuery, summarize, type StatRow } from '../src/stats/summary.ts'

const days = Number(process.argv[2] ?? 30)
const { CLOUDFLARE_ACCOUNT_ID: account, CF_STATS_TOKEN: token } = process.env

if (!Number.isInteger(days) || days < 1 || days > 90) {
  console.error('일수는 1~90 사이의 정수로 적어 주세요. 예: npm run stats -- 7')
  process.exitCode = 1
} else if (!account || !token) {
  console.error('CLOUDFLARE_ACCOUNT_ID와 CF_STATS_TOKEN 환경 변수가 필요해요. README의 플레이 통계 항목을 확인해 주세요.')
  process.exitCode = 1
} else {
  try {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: statsQuery(days), signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status} ${await response.text()}`)
    const { data } = await response.json() as { data: StatRow[] }
    console.log(`최근 ${days}일\n${summarize(data)}`)
  } catch (error) {
    console.error('조회하지 못했어요.', error)
    process.exitCode = 1
  }
}
