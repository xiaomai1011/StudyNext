import { useEffect, useState } from 'react'

export function useMinuteClock(active = true): Date {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    if (!active) return
    setNow(new Date())
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [active])

  return now
}
