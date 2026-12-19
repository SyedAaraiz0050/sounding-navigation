import { createRoot } from 'react-dom/client'
import { useState, useEffect } from 'react'
import { Planner } from './Planner'
import { Brand, Legal, Unlock } from './chrome'
import { api, Problem, type Session } from './api'
import './styles.css'
function App() {
  const [session, set] = useState<Session | null>(),
    [warning, notify] = useState<string>()
  useEffect(() => {
    void api<Session>('session')
      .then(set)
      .catch((e) => {
        if (!(e instanceof Problem && ['UNAUTHORIZED', 'SESSION_EXPIRED'].includes(e.code)))
          notify('The service is unavailable. Please try again shortly.')
        set(null)
      })
  }, [])
  if (session === undefined)
    return (
      <div className="loading">
        <Brand />
      </div>
    )
  return session ? (
    <Planner
      initialSession={session}
      logout={() => {
        notify(undefined)
        set(null)
      }}
    />
  ) : (
    <Unlock open={set} warning={warning} />
  )
}
const path = location.pathname
createRoot(document.getElementById('root')!).render(
  ['/privacy', '/terms'].includes(path) ? <Legal privacy={path === '/privacy'} /> : <App />,
)
