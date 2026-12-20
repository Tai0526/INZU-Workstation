import type { BranchCode } from '@/lib/roles'
import { driversStore } from '@/lib/drivers/store'
import { driverShiftOnDate, dutyBlocks, SHIFT_META } from '@/lib/drivers/schedule'
import { datesInRange, fridayOf } from '@/lib/drivers/duty'
import type { Driver } from '@/lib/drivers/types'
import { weeklyAssignStore } from './store'
import { masterPlanStore, type MasterTrip } from './masterPlan'
import type { WeeklyAssignment } from './types'

/**
 * Keeps the Master Plan's drivers in step with the Weekly Plan.
 *
 * When a bus's crew changes in the Weekly Plan, that bus's Master Plan trips
 * take the new driver: whoever the Weekly Plan has on the bus for that day and
 * time (a bus with a day and a night driver gives each trip the driver whose
 * shift covers its departure time).
 *
 * A driver set by hand in the Master Plan stays as it is until that bus is
 * changed in the Weekly Plan again. Nothing is synced on page load, only on a
 * Weekly Plan change.
 */

const canon = (s: string) => s.replace(/\s*\(demo\)$/, '').trim().toLowerCase()
const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const coverStart = (a: WeeklyAssignment) => a.cover_start || a.week_start
const coverEnd = (a: WeeklyAssignment) => a.cover_end || a.week_end
const weekday = (iso: string) => new Date(`${iso}T00:00:00`).getDay()
const hoursOf = (hm: string) => { const [h, m] = (hm || '').split(':').map(Number); return Number.isFinite(h) ? h + (m || 0) / 60 : null }

/** The current Weekly Plan period (Friday → Thursday) and its dates. */
export function currentWeek(today = isoOf(new Date())) {
  const start = fridayOf(today)
  const d = new Date(`${start}T00:00:00`); d.setDate(d.getDate() + 6)
  return { start, end: isoOf(d), dates: datesInRange(start, isoOf(d)) }
}

/** Does this driver's shift on `date` cover `time`? Off-duty (overtime) cover counts as covering. */
function covers(d: Driver | undefined, date: string, time: string, overtime: boolean): boolean {
  if (!d || overtime) return true
  const st = driverShiftOnDate(d, date)
  if (SHIFT_META[st].kind === 'off') return false
  const h = hoursOf(time)
  if (h === null) return true
  const blocks = dutyBlocks(d, st)
  if (!blocks.length) return true
  // Blocks are in hours; a block past midnight has end > 24. Allow 90 min either side
  // so a 04:20 pickup belongs to the crew that starts at 05:00.
  return blocks.some(([s, e]) => { const x = h < s - 12 ? h + 24 : h; return x >= s - 1.5 && x <= e + 1.5 })
}

/** The Weekly Plan's driver on `fleet` for a trip at `time` on `date`, or null if the bus has nobody that week. */
export function weeklyDriverFor(branch: BranchCode, fleet: string, date: string, time: string): { id: string; name: string } | null {
  const onBus = weeklyAssignStore.list().filter((a) => a.branch === branch && a.fleet_no === fleet && coverStart(a) <= date && date <= coverEnd(a))
  if (!onBus.length) return null
  const byId = new Map(driversStore.list().map((d) => [d.id, d]))
  // Overtime cover first (it stands in for the regular driver), then whoever's shift covers the time.
  const ranked = [...onBus].sort((a, b) => Number(b.overtime) - Number(a.overtime))
  const pick = ranked.find((a) => covers(byId.get(a.driver_id), date, time, !!a.overtime))
    ?? ranked.find((a) => { const d = byId.get(a.driver_id); return d && SHIFT_META[driverShiftOnDate(d, date)].kind !== 'off' })
    ?? ranked[0]
  return { id: pick.driver_id, name: pick.driver_name.replace(/\s*\(demo\)$/, '') }
}

/** The week (start → end) a period start belongs to. */
export function weekOf(start: string) {
  const d = new Date(`${start}T00:00:00`); d.setDate(d.getDate() + 6)
  return { start, end: isoOf(d), dates: datesInRange(start, isoOf(d)) }
}

/** The date in a week a standing trip next runs (today or later; else its first day). */
function runDateThisWeek(t: Pick<MasterTrip, 'days'>, week = currentWeek()): string | null {
  const today = isoOf(new Date())
  const runs = week.dates.filter((d) => (t.days ?? []).includes(weekday(d)))
  return runs.find((d) => d >= today) ?? runs[0] ?? null
}

/** The driver each of these buses' Master Plan trips should have, per the Weekly Plan for `week`. */
export function masterDriversFromWeekly(branch: BranchCode, trips: MasterTrip[], fleets: Set<string>, week = currentWeek()): Map<string, string> {
  const out = new Map<string, string>()
  for (const t of trips) {
    if (!t.fleet_no || !fleets.has(t.fleet_no)) continue
    const date = runDateThisWeek(t, week)
    if (!date) continue
    const w = weeklyDriverFor(branch, t.fleet_no, date, t.departure_time)
    const name = w?.name ?? '' // nobody on the bus any more → "Any driver"
    if (canon(name) !== canon(t.driver_name)) out.set(t.id, name)
  }
  return out
}

/** Buses whose crew differs between two lists of Weekly Plan rows, with the week each change is in. */
export function changedBuses(before: WeeklyAssignment[], after: WeeklyAssignment[], branch: BranchCode): Map<string, Set<string>> {
  const sig = (rows: WeeklyAssignment[]) => {
    const m = new Map<string, string[]>()
    for (const a of rows) if (a.branch === branch) {
      const k = `${a.week_start}|${a.fleet_no}`
      m.set(k, [...(m.get(k) ?? []), `${a.driver_id}:${a.overtime ? 1 : 0}:${a.cover_start ?? ''}:${a.cover_end ?? ''}`])
    }
    for (const [k, v] of m) m.set(k, v.sort())
    return m
  }
  const b = sig(before), a = sig(after)
  const out = new Map<string, Set<string>>() // week start → buses
  for (const k of new Set([...b.keys(), ...a.keys()])) {
    if ((b.get(k) ?? []).join(',') === (a.get(k) ?? []).join(',')) continue
    const [week, fleet] = k.split('|')
    out.set(week, (out.get(week) ?? new Set()).add(fleet))
  }
  return out
}

/** Weekly → Master, for the buses that just changed in the Weekly Plan. Returns how many trips changed. */
export function syncMasterFromWeekly(branch: BranchCode, changes: Map<string, Set<string>>): number {
  let trips = masterPlanStore.forBranch(branch)
  const updates = new Map<string, string>()
  for (const [start, fleets] of changes) {
    for (const [id, name] of masterDriversFromWeekly(branch, trips, fleets, weekOf(start))) updates.set(id, name)
  }
  if (!updates.size) return 0
  trips = trips.map((t) => (updates.has(t.id) ? { ...t, driver_name: updates.get(t.id)! } : t))
  masterPlanStore.saveBranch(branch, trips, 'Drivers updated from the Weekly Plan')
  return updates.size
}
