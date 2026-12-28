import { useCallback, useEffect, useRef, useState } from 'react'
import { skipStandstill, type Leg } from './replay'

/** The replay clock: plays from start to end at a chosen speed, optionally jumping over standstills. */
export function usePlayback({ legs, end, speed, skip }: { legs: Leg[][]; end: number; speed: number; skip: boolean }) {
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [jump, setJump] = useState(0) // seeking restarts the loop from the new moment
  const now = useRef(t)
  now.current = t
  useEffect(() => {
    if (!playing) return
    let raf = 0, last = performance.now(), shownAt = last, at = now.current
    const tick = (n: number) => {
      at += Math.min(250, n - last) * speed
      last = n
      if (skip) at = skipStandstill(legs, at)
      if (at >= end) { setT(end); setPlaying(false); return }
      if (n - shownAt >= 33) { shownAt = n; setT(at) }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, speed, skip, legs, end, jump])
  const seek = useCallback((to: number) => { setT(to); setJump((n) => n + 1) }, [])
  return { t, seek, playing, setPlaying }
}
