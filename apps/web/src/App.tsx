import { lazy, Suspense, useEffect, useState } from 'react'
import Landing from '@/pages/Landing'

const Console = lazy(() => import('@/pages/Console'))
const Dashboard = lazy(() => import('@/pages/Dashboard'))
const Operator = lazy(() => import('@/pages/Operator'))
const Verify = lazy(() => import('@/pages/Verify'))

function useHashRoute() {
  const read = () => {
    const h = window.location.hash
    return h === '#console' || h === '#tour' ? 'console' : h === '#dashboard' ? 'dashboard' : h === '#operator' ? 'operator' : h === '#verify' ? 'verify' : 'landing'
  }
  const [route, setRoute] = useState(read)
  useEffect(() => {
    const on = () => setRoute(read())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}

export default function App() {
  const route = useHashRoute()
  return (
    <div className="grain">
      {route !== 'landing' ? (
        <Suspense fallback={<div className="min-h-screen" />}>
          {route === 'console' ? <Console /> : route === 'dashboard' ? <Dashboard /> : route === 'verify' ? <Verify /> : <Operator />}
        </Suspense>
      ) : (
        <Landing />
      )}
    </div>
  )
}
