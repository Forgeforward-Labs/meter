import { lazy, Suspense, useEffect, useState } from 'react'
import Landing from '@/pages/Landing'

const Console = lazy(() => import('@/pages/Console'))

function useHashRoute() {
  const read = () => (window.location.hash === '#console' ? 'console' : 'landing')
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
      {route === 'console' ? (
        <Suspense fallback={<div className="min-h-screen" />}>
          <Console />
        </Suspense>
      ) : (
        <Landing />
      )}
    </div>
  )
}
