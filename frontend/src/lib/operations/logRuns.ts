import type { GeoPlace } from '@/lib/geotab/store'
import { allocPlanLinks, allocationsStore, dailyPlanStore } from './store'
import type { Allocation, AllocationInput, DailyPlanTrip, TripType } from './types'

/**
 * One run, one entry. Runs are logged from a planned trip's card, Add run, Add many
 * and Upload, and Geotab logs the ones people miss. Every save goes through here so
 * the same run isn't written twice:
 *   • it is a planned trip nobody logged  → saved and tied to that trip
 *   • the system already auto-logged it   → that entry takes the person's details
 *   • a person already logged it          → reported as a duplicate, not saved
 * The trip-check job (supabase/functions/_shared/tripCheck.ts, reconcileDay) applies
 * the same rule on the server for anything that slips past.
 */
const NEAR_PLAN = 60 // minutes from the planned time
const NEAR_MOVED = 30 // minutes from when Geotab saw the bus leave
const SAME_RUN = 10 // two entries this close, same bus and route, are one run

const canonFleet = (s: string) => { const m = String(s || '').toUpperCase().match(/INZ\s*0*(\d+)/); return m ? `INZ${parseInt(m[1], 10)}` : String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '') }
const toMin = (hm?: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(hm || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null }
const gap = (a?: string, b?: string) => { const x = toMin(a), y = toMin(b); return x === null || y === null ? Infinity : Math.abs(x - y) }
/** The township end of a route: where a pickup starts, where a knock-off ends. */
const townOf = (type: TripType, location: string) => {
  const [a = '', b = ''] = (location || '').split('→').map((s) => s.trim().toLowerCase())
  return b ? (type === 'pickup' ? a : b) : a
}
function townMatcher(places: GeoPlace[]) {
  const means = new Map<string, Set<string>>()
  for (const p of places) for (const n of [p.place, ...(p.aliases ?? [])]) {
    const k = n.trim().toLowerCase(); if (!k) continue
    means.set(k, (means.get(k) ?? new Set<string>()).add(p.place))
  }
  return (a: string, b: string) => a === b || !a || !b || [...(means.get(a) ?? [])].some((x) => means.get(b)?.has(x))
}

const SAME_TRIP = 30
/** Planned trips that look like one trip entered twice: same bus, driver, type and route within 30 min. Key → the other's time. */
export function plannedTwice<T extends { fleet_no: string; driver_name: string; trip_type: TripType; from_location: string; to_location: string; departure_time: string }>(
  trips: T[], keyOf: (t: T) => string, together: (a: T, b: T) => boolean = () => true): Map<string, string> {
  const out = new Map<string, string>()
  const town = (t: T) => townOf(t.trip_type, `${t.from_location} → ${t.to_location}`)
  trips.forEach((a, i) => trips.slice(i + 1).forEach((b) => {
    if (!a.fleet_no || canonFleet(a.fleet_no) !== canonFleet(b.fleet_no) || a.trip_type !== b.trip_type || town(a) !== town(b) || !together(a, b)) return
    if (a.driver_name && b.driver_name && a.driver_name !== b.driver_name) return
    const d = gap(a.departure_time, b.departure_time)
    if (d > 0 && d <= SAME_TRIP) { out.set(keyOf(a), b.departure_time); out.set(keyOf(b), a.departure_time) }
  }))
  return out
}

/** The living plan trip a run is tied to: the shared link list first, else the run's own column. */
export function planOf(a: Allocation, links: Record<string, string>, planIds: Set<string>): string {
  if (planIds.has(links[a.id])) return links[a.id]
  return a.plan_trip_id && planIds.has(a.plan_trip_id) ? a.plan_trip_id : ''
}
/** Which run stands for each planned trip: a person's before an untouched auto-logged one, then the earliest entry. */
export function runsByPlan(runs: Allocation[], links: Record<string, string>, planIds: Set<string>): Map<string, Allocation> {
  const m = new Map<string, Allocation>()
  const rank = (a: Allocation) => `${a.source === 'auto' ? 1 : 0}${a.created_at}`
  for (const a of runs) {
    const pid = planOf(a, links, planIds); if (!pid) continue
    const cur = m.get(pid)
    if (!cur || rank(a) < rank(cur)) m.set(pid, a)
  }
  return m
}
/** Run id → the entry it repeats: same bus, type and township within a few minutes, or the same planned trip twice. */
export function duplicatesOf(runs: Allocation[], links: Record<string, string>, planIds: Set<string>, places: GeoPlace[]): Map<string, Allocation> {
  const same = townMatcher(places), kept = new Set([...runsByPlan(runs, links, planIds).values()].map((a) => a.id))
  const out = new Map<string, Allocation>()
  for (const a of runs) {
    if (kept.has(a.id)) continue
    const pid = planOf(a, links, planIds)
    const twin = runs.find((b) => b.id !== a.id && !out.has(b.id) && canonFleet(a.fleet_no) === canonFleet(b.fleet_no) && a.trip_type === b.trip_type
      && (pid ? kept.has(b.id) && planOf(b, links, planIds) === pid
        : same(townOf(a.trip_type, a.location), townOf(b.trip_type, b.location)) && Math.min(gap(a.departure_time, b.departure_time), gap(a.departure_time, b.moved_time)) <= SAME_RUN))
    if (twin) out.set(a.id, twin)
  }
  return out
}

export type LogMatch =
  | { kind: 'new' }
  | { kind: 'plan'; trip: DailyPlanTrip }
  | { kind: 'auto'; run: Allocation; trip?: DailyPlanTrip }
  | { kind: 'duplicate'; run: Allocation }

/** What a run about to be logged already is, if anything. `dayRuns` / `dayPlan`: that branch and date. */
export function matchRun(x: AllocationInput, dayPlan: DailyPlanTrip[], dayRuns: Allocation[], links: Record<string, string>, places: GeoPlace[]): LogMatch {
  if (toMin(x.departure_time) === null) return { kind: 'new' }
  const same = townMatcher(places), town = townOf(x.trip_type, x.location), bus = canonFleet(x.fleet_no)
  const like = dayRuns.filter((a) => canonFleet(a.fleet_no) === bus && a.trip_type === x.trip_type && same(town, townOf(a.trip_type, a.location)))
  const offBy = (a: Allocation) => Math.min(gap(x.departure_time, a.departure_time), gap(x.departure_time, a.moved_time))
  const twin = like.filter((a) => a.source !== 'auto' && offBy(a) <= SAME_RUN).sort((a, b) => offBy(a) - offBy(b))[0]
  if (twin) return { kind: 'duplicate', run: twin }

  const planIds = new Set(dayPlan.map((t) => t.id)), byPlan = runsByPlan(dayRuns, links, planIds)
  const trips = dayPlan.flatMap((trip) => {
    const run = byPlan.get(trip.id)
    if (trip.trip_type !== x.trip_type || canonFleet(run?.fleet_no || trip.fleet_no) !== bus) return []
    if (!same(town, townOf(trip.trip_type, `${trip.from_location} → ${trip.to_location}`))) return []
    const plan = gap(x.departure_time, trip.departure_time), moved = gap(x.departure_time, run?.moved_time)
    return plan <= NEAR_PLAN || moved <= NEAR_MOVED ? [{ trip, run, off: Math.min(plan, moved) }] : []
  }).sort((a, b) => a.off - b.off)
  // Its planned trip is already logged by someone, just with another time typed in.
  if (trips[0]?.run && trips[0].run.source !== 'auto' && trips[0].off <= SAME_RUN) return { kind: 'duplicate', run: trips[0].run }
  const free = trips.find((t) => !t.run || t.run.source === 'auto')
  if (free) return free.run ? { kind: 'auto', run: free.run, trip: free.trip } : { kind: 'plan', trip: free.trip }
  const auto = like.filter((a) => a.source === 'auto' && !planOf(a, links, planIds) && offBy(a) <= SAME_RUN).sort((a, b) => offBy(a) - offBy(b))[0]
  return auto ? { kind: 'auto', run: auto } : { kind: 'new' }
}

export interface SaveResult { saved: number; tied: number; updated: number; duplicates: { input: AllocationInput; run: Allocation }[] }

/** Save runs through the rule above. `force`: save duplicates too (the person said it really is another run). */
export function saveRuns(inputs: AllocationInput[], places: GeoPlace[], force = false): SaveResult {
  const res: SaveResult = { saved: 0, tied: 0, updated: 0, duplicates: [] }
  for (const x of inputs) {
    const here = (r: { branch: string; date: string }) => r.branch === x.branch && r.date === x.date
    const m = matchRun(x, dailyPlanStore.list().filter(here), allocationsStore.list().filter(here), allocPlanLinks.get(), places)
    if (m.kind === 'duplicate' && !force) { res.duplicates.push({ input: x, run: m.run }); continue }
    if (m.kind === 'auto') {
      // Keep the planned and Geotab times; take what the person knows. No count yet = still a seat count.
      allocationsStore.update(m.run.id, {
        driver_name: x.driver_name || m.run.driver_name, notes: x.passengers == null ? m.run.notes : x.notes,
        ...(x.passengers == null ? {} : { passengers: x.passengers, source: 'auto_corrected' as const }),
      })
      res.updated++
      continue
    }
    allocationsStore.add(m.kind === 'plan' ? { ...x, plan_trip_id: m.trip.id } : x)
    res.saved++
    if (m.kind === 'plan') res.tied++
  }
  return res
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
export function saveSummary(r: SaveResult): string {
  return [
    `${plural(r.saved, 'run')} saved${r.tied ? ` (${r.tied} matched to the plan)` : ''}`,
    r.updated ? `${plural(r.updated, 'auto-logged run')} updated with your entry` : '',
    r.duplicates.length ? `${r.duplicates.length} skipped, already logged: ${r.duplicates.slice(0, 5).map((d) => `${d.input.fleet_no} ${d.input.departure_time}`).join(', ')}${r.duplicates.length > 5 ? '…' : ''}` : '',
  ].filter(Boolean).join('. ') + '.'
}
