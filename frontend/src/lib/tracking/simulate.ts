import { EAST_ROAD, KISASA_ROAD } from './simRoads'
import { clock, dayStart, metres, type TrackPlace, type TrackPoint } from './replay'
import type { PaidRun, TrackDay, TripRecord } from './trips'

/**
 * INVENTED movements, used only in local mode (no database), so Tracking can be tried
 * without Geotab. The same bus and date always give the same day. Real roads; the
 * times, speeds and stops are made up, and places other than the gate and Kisasa are
 * set at their contract distance along the road, not surveyed.
 */
type Road = { pts: [number, number][]; at: number[] }
const road = (pts: [number, number][]): Road => {
  const at = [0]
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + metres({ lat: pts[i - 1][0], lng: pts[i - 1][1] }, { lat: pts[i][0], lng: pts[i][1] }))
  return { pts, at }
}
const K = road(KISASA_ROAD), E = road(EAST_ROAD)
const END = { K: K.at[K.at.length - 1], E: E.at[E.at.length - 1] }
function along(r: Road, m: number) {
  let i = 1
  while (i < r.at.length - 1 && r.at[i] < m) i++
  const f = Math.min(1, Math.max(0, (m - r.at[i - 1]) / (r.at[i] - r.at[i - 1] || 1)))
  return { lat: r.pts[i - 1][0] + (r.pts[i][0] - r.pts[i - 1][0]) * f, lng: r.pts[i - 1][1] + (r.pts[i][1] - r.pts[i - 1][1]) * f }
}
// Metres from the gate.
const GATE = 0, HOUSING = 4000, WORKSHOP = 6000, PINEAPPLE = 11000

const circle = (name: string, kind: string, c: { lat: number; lng: number }, r: number): TrackPlace => ({
  name, kind, points: Array.from({ length: 24 }, (_, i) => { const a = (i / 24) * 2 * Math.PI; return { lat: c.lat + (r * Math.sin(a)) / 110_600, lng: c.lng + (r * Math.cos(a)) / 108_800 } }),
})
export const SIM_PLACES: TrackPlace[] = [
  // Named as in Geotab.
  circle('TRIDENT BOOM GATE AREA', 'work', along(K, GATE), 350), circle('Housing Bus - Pick Up Point', 'residential', along(K, HOUSING), 300),
  circle('Inzu Workshop', 'depot', along(K, WORKSHOP), 300), circle('PINEAPPLE AREA', 'residential', along(K, PINEAPPLE), 400),
  circle('CHISASA AREA', 'residential', along(K, END.K), 700), circle('LUMWANA EAST', 'residential', along(E, END.E), 700),
]

function random(seed: string) {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296 }
}

/** One bus's whole operating day. Empty for a bus with no tracker (INZ 067, on purpose). */
export function simulateDay(fleet: string, date: string): TrackDay {
  const runs: PaidRun[] = []
  return { date, points: points(fleet, date, runs), runs }
}
function points(fleet: string, date: string, runs: PaidRun[]): TrackPoint[] {
  const n = Number(fleet.replace(/\D/g, '')) || 0
  if (n === 67) return []
  const rnd = random(`${fleet}|${date}`)
  const start = dayStart(date)
  const local = n === 139
  const r = !local && n % 2 ? E : K
  const town = local ? PINEAPPLE : r === E ? END.E : END.K
  // [minutes after 03:00, to, optional stop on the way]
  const slack = () => Math.round(rnd() * 24 - 8)
  const late = (n % 4) * 25 // spread the fleet out, as shifts do
  const plan: [number, number, number?][] = local
    ? [[100, town], [150, GATE], [190, town], [600, GATE], [810, town, HOUSING], [845, GATE], [870, town, HOUSING], [905, GATE], [930, town, HOUSING], [1130, WORKSHOP]]
    : [[60 + late / 2, town], [130 + late, GATE], [195 + late, town], [400 + late, WORKSHOP], [500 + late, town], [600 + late, GATE], [660 + late, town], [790 + late, GATE], [860 + late, town], [1080 + late / 2, GATE], [1150 + late / 2, town], [1240 + late / 2, WORKSHOP]]
  const cruise = 58 + rnd() * 16
  const fastAt = rnd() < 0.35 ? 3000 + rnd() * (town - 6000) : -1e6 // some days it speeds on one stretch,
  const fastDrive = Math.floor(rnd() * 8) // on a trip or two
  const oddStop = !local && rnd() < 0.15 // some days it stands at the roadside
  const out: TrackPoint[] = []
  let pos = WORKSHOP, t = start
  const put = (kmh: number) => {
    const p = along(r, pos), j = () => (rnd() - 0.5) * 0.00004
    out.push({ t, lat: p.lat + j(), lng: p.lng + j(), kmh: Math.round(kmh * 10) / 10 })
  }
  const park = (until: number) => { while (t < until) { put(0); t = Math.min(until, t + 10 * 60_000) } }
  let driveNo = 0
  const drive = (to: number) => {
    const speeds = Math.floor(driveNo++ / 2) === Math.floor(fastDrive / 2)
    const dir = Math.sign(to - pos), from = pos
    put(0)
    while (Math.abs(to - pos) > 5) {
      const left = Math.abs(to - pos), done = Math.abs(pos - from)
      const wave = 9 * Math.sin(pos / 900 + n)
      const want = Math.min(77, cruise + wave) + (speeds && Math.abs(pos - fastAt) < 900 ? 16 : 0)
      const kmh = Math.min(want, 12 + done / 8, 8 + left / 8) + rnd() * 2
      t += 10_000
      pos += dir * Math.min(left, (kmh / 3.6) * 10)
      put(kmh)
    }
    pos = to; t += 10_000; put(0)
  }
  let drives = 0
  for (const [min, to, via] of plan) {
    if (to === pos) continue
    park(Math.max(t, start + (min + slack()) * 60_000))
    const from = pos, left = t
    if (via !== undefined) { drive(via); park(t + (3.2 + rnd() * 2) * 60_000) }
    if (oddStop && ++drives === 4) { drive((from + to) / 2 + 1500); park(t + 26 * 60_000) }
    drive(to)
    // Paid as INZU's rules see it: a township to the gate, or the gate to a township from 06:00.
    if (to === GATE && from === town) runs.push({ depart: left, arrive: t, type: 'pickup', rule: 'Pickup' })
    else if (from === GATE && to === town && left - start >= 180 * 60_000) runs.push({ depart: left, arrive: t, type: 'knockoff', rule: 'Knock-off from the gate' })
  }
  park(start + 24 * 3600_000 - 60_000)
  // One bus loses signal for a while mid-drive, to show how that looks.
  if (n === 222) {
    const i = out.findIndex((p) => p.t > start + 200 * 60_000 && p.kmh > 40)
    return out.filter((p) => p.t < out[i].t + 5 * 60_000 || p.t > out[i].t + 17 * 60_000)
  }
  return out
}

const NAMES = ['A. Sample', 'B. Example', 'C. Demo', 'D. Test', 'E. Trial', 'F. Sampler']
/** Invented Bus Allocation and Daily Plan rows for the invented runs: a few missing, one never driven. */
export function simulateRecords(fleet: string, day: TrackDay): { logs: TripRecord[]; plans: TripRecord[] } {
  const rnd = random(`rec|${fleet}|${day.date}`), n = Number(fleet.replace(/\D/g, '')) || 0
  const logs: TripRecord[] = [], plans: TripRecord[] = []
  day.runs.forEach((r, i) => {
    const type = r.type, driver = NAMES[(n + (r.depart - dayStart(day.date) > 9 * 3600_000 ? 3 : 0)) % NAMES.length]
    const base = { type, driver, time: clock(r.depart - 4 * 60_000), route: type === 'pickup' ? 'Township to the gate' : 'Gate to township' }
    const x = rnd()
    if (x > 0.05) plans.push({ ...base, id: `p${i}` })
    if (x > 0.25) logs.push({ ...base, id: `l${i}`, passengers: 20 + Math.round(rnd() * 20) })
  })
  if (day.points.length && rnd() < 0.2) plans.push({ id: 'px', type: 'pickup', driver: NAMES[n % NAMES.length], time: '11:10', route: 'Township to the gate' })
  return { logs, plans }
}
