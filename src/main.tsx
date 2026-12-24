import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { startPlayStats } from './stats/tracker'
import { useGame } from './store/game'

// 개발 서버와 테스트에서는 통계를 보내지 않는다
if (import.meta.env.PROD) startPlayStats(useGame)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
