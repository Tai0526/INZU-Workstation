/**
 * Replaying a vehicle's day from its GPS points. Pure functions, no app imports,
 * so they can be tested on their own (tests/replay.test.ts).
 */
export interface TrackPoint { t: number; lat: number; lng: number; kmh: number }
/** A zone, by its name in the GPS system. kind is set for the places INZU works with (gate, townships, workshop). */
export interface TrackPlace { name: string; points: { lat: number; lng: number }[]; kind?: string }
export type VehicleState = 'moving' | 'stopped' | 'lost' | 'none'
export interface Position { lat: number; lng: number; kmh: number; heading: number; state: VehicleState }

/** At or under this speed a vehicle is standing (GPS drifts a little when parked). */
export const STILL_KMH = 5
/** Shortest standstill worth listing as a stop. */
export const STOP_MS = 3 * 60_000
/** A silence longer than this, ending somewhere else, is lost signal. Ending in the same place, it was parked. */
export const LOST_MS = 5 * 60_000
const SAME_SPOT_M = 200

export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)))
}
export function bearing(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180
  const y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r)
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r)
  return (Math.atan2(y, x) / r + 360) % 360
}

/** Index of the last point at or before t (-1 if t is before them all). */
export function indexAt(pts: TrackPoint[], t: number): number {
  let lo = 0, hi = pts.length - 1, at = -1
  while (lo <= hi) { const m = (lo + hi) >> 1; if (pts[m].t <= t) { at = m; lo = m + 1 } else hi = m - 1 }
  return at
}
const isLost = (a: TrackPoint, b: TrackPoint) => b.t - a.t > LOST_MS && metres(a, b) > SAME_SPOT_M

/** Where the vehicle was at time t, moving smoothly between GPS points. Null before its first point. */
export function positionAt(pts: TrackPoint[], t: number): Position | null {
  const i = indexAt(pts, t)
  if (i < 0) return null
  const a = pts[i], b = pts[i + 1]
  let heading = 0
  for (let k = i; k >= 0 && k > i - 40; k--) {
    const next = pts[k + 1]
    if (next && metres(pts[k], next) > 8) { heading = bearing(pts[k], next); break }
  }
  if (!b) return { lat: a.lat, lng: a.lng, kmh: t - a.t > 60_000 ? 0 : a.kmh, heading, state: t - a.t > 60_000 ? 'none' : a.kmh > STILL_KMH ? 'moving' : 'stopped' }
  if (isLost(a, b)) return { lat: a.lat, lng: a.lng, kmh: 0, heading, state: 'lost' }
  if (b.t - a.t > LOST_MS) return { lat: a.lat, lng: a.lng, kmh: 0, heading, state: 'stopped' }
  const f = (t - a.t) / Math.max(1, b.t - a.t)
  const kmh = a.kmh + (b.kmh - a.kmh) * f
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f, kmh, heading, state: kmh > STILL_KMH ? 'moving' : 'stopped' }
}

export interface Leg { kind: 'drive' | 'stop' | 'lost'; from: number; to: number; km: number; maxKmh: number; lat: number; lng: number }

/** The day as a list: drives, the stops between them, and any stretch with no signal. */
export function legsOf(pts: TrackPoint[]): Leg[] {
  if (pts.length < 2) return []
  const still: { from: number; to: number }[] = [] // index ranges
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].kmh > STILL_KMH) continue
    let j = i
    while (j + 1 < pts.length && metres(pts[i], pts[j + 1]) <= SAME_SPOT_M && (pts[j + 1].kmh <= STILL_KMH || pts[j + 1].t - pts[j].t > LOST_MS)) j++
    if (pts[j].t - pts[i].t >= STOP_MS) { still.push({ from: i, to: j }); i = j }
  }
  const out: Leg[] = []
  const drive = (from: number, to: number) => {
    let start = from, km = 0, max = 0
    const close = (end: number) => {
      if (end > start && km > 0.05) out.push({ kind: 'drive', from: pts[start].t, to: pts[end].t, km, maxKmh: max, lat: pts[start].lat, lng: pts[start].lng })
      km = 0; max = 0
    }
    for (let k = from; k < to; k++) {
      if (isLost(pts[k], pts[k + 1])) {
        close(k)
        out.push({ kind: 'lost', from: pts[k].t, to: pts[k + 1].t, km: 0, maxKmh: 0, lat: pts[k].lat, lng: pts[k].lng })
        start = k + 1
        continue
      }
      km += metres(pts[k], pts[k + 1]) / 1000
      max = Math.max(max, pts[k].kmh, pts[k + 1].kmh)
    }
    close(to)
  }
  let at = 0
  for (const s of still) {
    if (s.from > at) drive(at, s.from)
    out.push({ kind: 'stop', from: pts[s.from].t, to: pts[s.to].t, km: 0, maxKmh: 0, lat: pts[s.from].lat, lng: pts[s.from].lng })
    at = s.to
  }
  if (at < pts.length - 1) drive(at, pts.length - 1)
  return out
}

/** Next moment worth watching: if every track is standing at t, when the first one moves again. */
export function skipStandstill(legs: Leg[][], t: number): number {
  let next = Infinity
  for (const l of legs) {
    if (l.some((x) => x.kind !== 'stop' && x.from <= t && t < x.to)) return t
    const n = l.find((x) => x.kind !== 'stop' && x.from > t)
    if (n) next = Math.min(next, n.from)
  }
  return next === Infinity ? t : next
}

/** The place a point is inside; the smallest wins when they overlap. */
export function placeAt(places: TrackPlace[], p: { lat: number; lng: number }): string {
  let best = '', size = Infinity
  for (const z of places) {
    let inside = false
    for (let i = 0, j = z.points.length - 1; i < z.points.length; j = i++) {
      const a = z.points[i], b = z.points[j]
      if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside
    }
    if (!inside) continue
    const la = z.points.map((q) => q.lat), lo = z.points.map((q) => q.lng)
    const s = (Math.max(...la) - Math.min(...la)) * (Math.max(...lo) - Math.min(...lo))
    if (s < size) { size = s; best = z.name }
  }
  return best
}

// ── Site time (UTC+2, no daylight saving). The operating day runs 03:00 → 03:00. ──
const OFFSET = 2 * 3600_000
export const DAY_MS = 24 * 3600_000
/** When an operating day starts, as a timestamp. */
export const dayStart = (date: string) => Date.parse(`${date}T03:00:00Z`) - OFFSET
/** The operating day a moment belongs to (01:00 belongs to the day before). */
export const opDate = (t: number) => new Date(t + OFFSET - 3 * 3600_000).toISOString().slice(0, 10)
export const clock = (t: number, seconds = false) => new Date(t + OFFSET).toISOString().slice(11, seconds ? 19 : 16)
