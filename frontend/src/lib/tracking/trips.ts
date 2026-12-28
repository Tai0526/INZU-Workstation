/**
 * Turning a bus's GPS day into trips a person can follow: paid or unpaid, who drove,
 * where it was speeding, and what is worth checking. Pure functions (tests/trips.test.ts).
 */
import { DAY_MS, clock, dayStart, legsOf, metres, placeAt, type TrackPlace, type TrackPoint } from './replay.ts'

/** A paid run, as the trip rules found it (the same rules as Trip Verification). */
export interface PaidRun { depart: number; arrive: number; type: 'pickup' | 'knockoff'; rule: string }
/** One operating day of one bus. */
export interface TrackDay { date: string; points: TrackPoint[]; runs: PaidRun[] }

/** Limit on the open road, and where Geotab's own rule starts counting (GPS wobbles by a km/h or two). */
export const SPEED_LIMIT = 80
export const SPEEDING_OVER = 82
export interface Speeding { from: number; to: number; peak: number; lat: number; lng: number; near: string }
export interface Halt { from: number; to: number; lat: number; lng: number; name: string }
export interface Trip {
  id: string; date: string; paid: boolean; type: 'pickup' | 'knockoff' | ''; what: string
  from: number; to: number; fromName: string; toName: string; km: number; maxKmh: number
  speeding: Speeding[]; stops: Halt[]; lost: { from: number; to: number }[]
}
/** Standing somewhere between trips. */
export interface Standing extends Halt { date: string }

/** Unpaid moves shorter than this (parking, fuel pump) are not listed. */
const MIN_KM = 1
/** An unpaid drive goes on through a stop shorter than this. */
const JOIN_MS = 10 * 60_000

/** The GPS name for a point: the zone it is in, else "Near …" within 1.5 km, else ''. */
export function nameAt(zones: TrackPlace[], p: { lat: number; lng: number }): string {
  const inside = placeAt(zones, p)
  if (inside) return inside
  let best = '', d = 1500
  for (const z of zones) for (const q of z.points) { const m = metres(p, q); if (m < d) { d = m; best = z.name } }
  return best && `Near ${best}`
}

/** Dipping under the limit for less than this is still the same bout of speeding. */
const SAME_BURST = 60_000
export function speedingIn(pts: TrackPoint[], zones: TrackPlace[]): Speeding[] {
  const out: { s: Speeding; n: number }[] = []
  for (const p of pts) {
    if (p.kmh <= SPEEDING_OVER) continue
    const last = out[out.length - 1]
    if (last && p.t - last.s.to <= SAME_BURST) { last.s.to = p.t; last.n++; if (p.kmh > last.s.peak) Object.assign(last.s, { peak: p.kmh, lat: p.lat, lng: p.lng }) }
    else out.push({ s: { from: p.t, to: p.t, peak: p.kmh, lat: p.lat, lng: p.lng, near: '' }, n: 1 })
  }
  // One lone reading is more likely a GPS jump than speeding.
  return out.filter((x) => x.n > 1).map(({ s }) => ({ ...s, near: nameAt(zones, s) }))
}

const kindAt = (zones: TrackPlace[], p: TrackPoint) => { const n = placeAt(zones, p); return zones.find((z) => z.name === n)?.kind }

export function tripsOf(day: TrackDay, zones: TrackPlace[]): { trips: Trip[]; standing: Standing[] } {
  const { date, points } = day
  const trips: Trip[] = [], standing: Standing[] = []
  const add = (pts: TrackPoint[], paid: PaidRun | null) => {
    if (pts.length < 2) return
    const legs = legsOf(pts), a = pts[0], b = pts[pts.length - 1]
    const km = legs.reduce((s, l) => s + l.km, 0)
    if (!paid && km < MIN_KM) return
    const ka = kindAt(zones, a), kb = kindAt(zones, b)
    trips.push({
      id: `${date}|${a.t}`, date, paid: !!paid, type: paid?.type ?? '',
      what: paid ? (paid.type === 'pickup' ? 'Pickup' : 'Knock-off') : ka === 'depot' || kb === 'depot' ? 'Workshop run' : ka === 'work' && kb === 'residential' ? 'Probably going to collect' : 'Other movement',
      from: a.t, to: b.t, fromName: nameAt(zones, a) || 'Unnamed place', toName: nameAt(zones, b) || 'Unnamed place',
      km, maxKmh: pts.reduce((m, p) => Math.max(m, p.kmh), 0), speeding: speedingIn(pts, zones),
      stops: legs.filter((l) => l.kind === 'stop').map((l) => ({ from: l.from, to: l.to, lat: l.lat, lng: l.lng, name: nameAt(zones, l) })),
      lost: legs.filter((l) => l.kind === 'lost').map((l) => ({ from: l.from, to: l.to })),
    })
  }
  // What lies between paid runs is unpaid driving, split where the bus stood for a while.
  const between = (pts: TrackPoint[]) => {
    let start = -1, end = -1
    const flush = () => { if (start >= 0) add(pts.filter((p) => p.t >= start && p.t <= end), null); start = -1 }
    for (const l of legsOf(pts)) {
      if (l.kind === 'stop' && (l.to - l.from >= JOIN_MS || start < 0)) { flush(); standing.push({ date, from: l.from, to: l.to, lat: l.lat, lng: l.lng, name: nameAt(zones, l) }) }
      else if (l.kind !== 'stop') { if (start < 0) start = l.from; end = l.to }
    }
    flush()
  }
  let at = -Infinity
  for (const r of [...day.runs].sort((x, y) => x.depart - y.depart)) {
    if (r.depart < at) continue
    between(points.filter((p) => p.t >= at && p.t <= r.depart))
    add(points.filter((p) => p.t >= r.depart && p.t <= r.arrive), r)
    at = r.arrive
  }
  between(points.filter((p) => p.t >= at))
  return { trips, standing }
}

// ── Who drove, and was it logged ─────────────────────────────────────────────
/** A row of Bus Allocation, the Daily Plan or the Master Plan, for this bus and day. */
export interface TripRecord { id: string; type: string; time: string; driver: string; route: string; passengers?: number | null; auto?: boolean }
export interface DayRecords { logs: TripRecord[]; plans: TripRecord[]; masters: TripRecord[]; weekly: (hm: string) => string }
export interface Driver { name: string; source: string; sure: boolean }
export interface TripInfo { driver: Driver | null; log: TripRecord | null; plan: TripRecord | null }

const MATCH_MIN = 60
/** Minutes since the operating day began at 03:00, so 01:00 comes after 23:00. */
const opMinutes = (hm: string) => { const [h, m] = hm.split(':').map(Number); return isNaN(h) ? NaN : ((h * 60 + (m || 0) - 180) + 1440) % 1440 }
const tidy = (s: string) => (s || '').replace(/\s*\(demo\)$/, '').trim()

/** Pair each paid trip with the nearest record of the same kind; each record is used once. */
export function pair(trips: Trip[], records: TripRecord[]): Map<string, TripRecord> {
  const all = trips.filter((t) => t.paid).flatMap((t) => records.filter((r) => r.type === t.type)
    .map((r) => ({ t, r, d: Math.abs(opMinutes(r.time) - opMinutes(clock(t.from))) })).filter((x) => x.d <= MATCH_MIN)).sort((a, b) => a.d - b.d)
  const out = new Map<string, TripRecord>(), used = new Set<string>()
  for (const { t, r } of all) if (!out.has(t.id) && !used.has(r.id)) { out.set(t.id, r); used.add(r.id) }
  return out
}

/** Bus Allocation says who drove; without it, the Daily, Weekly, then Master Plan. */
export function infoFor(trips: Trip[], rec: DayRecords): { info: Map<string, TripInfo>; unseen: TripRecord[] } {
  const logs = pair(trips, rec.logs), plans = pair(trips, rec.plans), masters = pair(trips, rec.masters)
  const info = new Map<string, TripInfo>()
  for (const t of trips.filter((x) => x.paid)) {
    const log = logs.get(t.id) ?? null, plan = plans.get(t.id) ?? null
    const from: [string, string][] = [[log?.driver ?? '', 'Bus Allocation'], [plan?.driver ?? '', 'Daily Plan'], [rec.weekly(clock(t.from)), 'Weekly Plan'], [masters.get(t.id)?.driver ?? '', 'Master Plan']]
    const hit = from.find(([n]) => tidy(n))
    info.set(t.id, { log, plan, driver: hit ? { name: tidy(hit[0]), source: hit[1], sure: hit[1] === 'Bus Allocation' } : null })
  }
  // Nobody records unpaid driving, so take whoever drove the nearest paid trip.
  for (const t of trips.filter((x) => !x.paid)) {
    const near = trips.filter((p) => info.get(p.id)?.driver && p.paid).map((p) => ({ p, gap: Math.max(p.from - t.to, t.from - p.to, 0) })).filter((x) => x.gap <= 3 * 3600_000).sort((a, b) => a.gap - b.gap)[0]
    const week = tidy(rec.weekly(clock(t.from)))
    info.set(t.id, { log: null, plan: null, driver: near ? { name: info.get(near.p.id)!.driver!.name, source: 'nearest paid trip', sure: false } : week ? { name: week, source: 'Weekly Plan', sure: false } : null })
  }
  // Logged or planned, but no such trip on the GPS. One line per trip, the log first.
  const usedLogs = new Set([...logs.values()].map((r) => r.id)), usedPlans = new Set([...plans.values()].map((r) => r.id))
  const unseen = rec.logs.filter((r) => !usedLogs.has(r.id) && !r.auto)
  for (const r of rec.plans) {
    if (usedPlans.has(r.id) || unseen.some((u) => u.type === r.type && Math.abs(opMinutes(u.time) - opMinutes(r.time)) <= MATCH_MIN)) continue
    unseen.push(r)
  }
  return { info, unseen }
}

// ── What is worth checking ───────────────────────────────────────────────────
export type IssueKind = 'speeding' | 'lost' | 'unseen' | 'unrecorded' | 'stop' | 'unnamed'
export interface Issue { key: string; kind: IssueKind; at: number; date: string; tripId?: string; text: string; spot?: { lat: number; lng: number } }
const ORDER: IssueKind[] = ['speeding', 'unseen', 'unrecorded', 'lost', 'stop', 'unnamed']
const LONG_STOP = 15 * 60_000
const minutes = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` }

export function issuesOf(day: TrackDay, trips: Trip[], standing: Standing[], info: Map<string, TripInfo>, unseen: TripRecord[], now: number): Issue[] {
  const out: Issue[] = []
  const add = (kind: IssueKind, at: number, text: string, tripId?: string, spot?: { lat: number; lng: number }) => out.push({ key: `${kind}|${at}|${tripId ?? ''}|${text}`, kind, at, date: day.date, tripId, text, spot })
  for (const t of trips) {
    if (t.speeding.length) {
      const top = t.speeding.reduce((a, b) => (b.peak > a.peak ? b : a))
      add('speeding', top.from, `${Math.round(top.peak)} km/h ${top.near ? top.near.replace(/^Near /, 'near ').replace(/^(?!near )/, 'at ') : 'on the road'}${t.speeding.length > 1 ? `, and over the limit ${t.speeding.length - 1} more time${t.speeding.length > 2 ? 's' : ''} on this trip` : ''}`, t.id, top)
    }
    for (const l of t.lost) add('lost', l.from, `No GPS signal for ${minutes(l.to - l.from)} during a trip`, t.id)
    for (const s of t.stops) if (s.to - s.from >= LONG_STOP && !placeAtNamed(s)) add('stop', s.from, `Stood ${minutes(s.to - s.from)} on the way${s.name ? `, ${s.name.replace(/^Near/, 'near')}` : ', at no named place'}`, t.id, s)
    const i = info.get(t.id)
    if (t.paid && i && !i.log && !i.plan) add('unrecorded', t.from, `Paid trip to ${t.toName} that nobody logged or planned`, t.id)
    if (!t.paid && t.toName === 'Unnamed place') add('unnamed', t.to, `Drove ${t.km.toFixed(0)} km to a place with no GPS name`, t.id)
  }
  // Standing at the end of an unpaid trip to an unnamed place is already covered above.
  for (const s of standing) if (!placeAtNamed(s) && s.to - s.from >= LONG_STOP && !out.some((i) => i.kind === 'unnamed' && Math.abs(i.at - s.from) < 60_000)) add('stop', s.from, `Stood ${minutes(s.to - s.from)}${s.name ? ` ${s.name.replace(/^Near/, 'near')}` : ' at no named place'}`, undefined, s)
  if (day.points.length > 1) {
    const heard = day.points[day.points.length - 1].t
    for (const r of unseen) {
      const at = dayStart(day.date) + opMinutes(r.time) * 60_000
      if (isNaN(at) || at + 90 * 60_000 > Math.min(now, Math.max(heard, dayStart(day.date) + DAY_MS - 1))) continue
      add('unseen', at, `${r.type === 'pickup' ? 'Pickup' : 'Knock-off'} at ${r.time} (${r.route}) is on record, but the GPS shows no such trip`)
    }
  }
  return out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.at - b.at)
}
const placeAtNamed = (h: Halt) => !!h.name && !h.name.startsWith('Near ')
