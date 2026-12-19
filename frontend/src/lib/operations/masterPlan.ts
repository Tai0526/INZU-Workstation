import { useSyncExternalStore } from 'react'
import { getActor } from '@/lib/audit/actor'
import type { BranchCode } from '@/lib/roles'
import { createSyncConfig } from '@/lib/supabase/syncTable'
import { DEFAULT_TO_LOCATION, type DailyPlanTrip, type TripType } from './types'

/**
 * Master Plan — the standing, repeating set of trips a branch runs. The Daily
 * Plan is prefilled from it, so planners only make the day's small changes
 * instead of rebuilding the same sheet every evening.
 *
 * Each trip says which weekdays it runs (0 = Sun … 6 = Sat), so weekend runs
 * can differ from weekdays.
 *
 * Stored as one jsonb row in `app_config` (key `op_master_plan`), the same
 * migration-free pattern as the bus-run ↔ plan link: it ships with the frontend
 * and needs no database change.
 */
export interface MasterTrip {
  id: string
  branch: BranchCode
  trip_type: TripType
  fleet_no: string
  reg_no: string
  from_location: string
  to_location: string
  departure_time: string // HH:MM
  driver_name: string
  days: number[] // weekdays it runs, 0 = Sun … 6 = Sat
  updated_by: string
  updated_at: string
}
export type MasterTripDraft = Omit<MasterTrip, 'id' | 'branch' | 'updated_by' | 'updated_at'> & { id?: string }

export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 0] // display order: Mon → Sun
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const GATE = DEFAULT_TO_LOCATION

/** Make a trip's two ends consistent with its type (the Main Mine Gate end auto-fills). */
export function withGate<R extends { trip_type: TripType; from_location: string; to_location: string }>(row: R, t: TripType): R {
  return t === 'pickup'
    ? { ...row, trip_type: t, to_location: GATE, from_location: row.from_location === GATE ? '' : row.from_location }
    : { ...row, trip_type: t, from_location: GATE, to_location: row.to_location === GATE ? '' : row.to_location }
}

/** "Mon–Fri", "Every day", "Sat, Sun", … */
export function daysLabel(days: number[]): string {
  const set = new Set(days)
  if (set.size === 7) return 'Every day'
  if (set.size === 0) return 'No days'
  const key = ALL_DAYS.filter((d) => set.has(d)).join('')
  if (key === '12345') return 'Mon–Fri'
  if (key === '123456') return 'Mon–Sat'
  if (key === '60') return 'Weekends'
  return ALL_DAYS.filter((d) => set.has(d)).map((d) => DAY_SHORT[d]).join(', ')
}

export const weekdayOf = (isoDate: string) => new Date(`${isoDate}T00:00:00`).getDay()

/** Same run = same type, bus, time and both ends. Used to avoid loading a trip twice. */
export const tripKey = (t: { trip_type: string; fleet_no: string; departure_time: string; from_location: string; to_location: string }) =>
  [t.trip_type, t.fleet_no, t.departure_time, t.from_location, t.to_location].map((s) => s.trim().toLowerCase()).join('|')

const cfg = createSyncConfig<MasterTrip[]>({ key: 'op_master_plan', lsKey: 'inzu_op_master_plan', default: [] })

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `mp_${Date.now()}_${Math.round(Math.random() * 1e6)}`)
const byTime = (a: MasterTrip, b: MasterTrip) => (a.departure_time || '99').localeCompare(b.departure_time || '99') || a.trip_type.localeCompare(b.trip_type)

export const masterPlanStore = {
  all: () => cfg.get(),
  forBranch: (branch: BranchCode) => cfg.get().filter((t) => t.branch === branch).sort(byTime),
  /** Trips that run on a given date's weekday. */
  forDate: (branch: BranchCode, isoDate: string) => {
    const wd = weekdayOf(isoDate)
    return masterPlanStore.forBranch(branch).filter((t) => t.days.includes(wd))
  },
  /** Replace one branch's master plan, keeping the other branches untouched. Unchanged rows keep their audit stamp. */
  saveBranch(branch: BranchCode, drafts: MasterTripDraft[]) {
    const prev = new Map(cfg.get().map((t) => [t.id, t]))
    const now = new Date().toISOString()
    const who = getActor().name
    const next: MasterTrip[] = drafts.map((d) => {
      const clean = {
        trip_type: d.trip_type, fleet_no: d.fleet_no.trim(), reg_no: d.reg_no.trim(), from_location: d.from_location.trim(),
        to_location: d.to_location.trim(), departure_time: d.departure_time, driver_name: d.driver_name.trim(),
        days: ALL_DAYS.filter((x) => d.days.includes(x)),
      }
      const old = d.id ? prev.get(d.id) : undefined
      const same = old && JSON.stringify({ ...clean }) === JSON.stringify({
        trip_type: old.trip_type, fleet_no: old.fleet_no, reg_no: old.reg_no, from_location: old.from_location,
        to_location: old.to_location, departure_time: old.departure_time, driver_name: old.driver_name, days: old.days,
      })
      return same ? old! : { ...clean, id: d.id ?? newId(), branch, updated_by: who, updated_at: now }
    })
    cfg.set([...cfg.get().filter((t) => t.branch !== branch), ...next])
  },
  subscribe: cfg.subscribe,
}

export const useMasterPlan = () => useSyncExternalStore(cfg.subscribe, cfg.get, cfg.get)

// ── Daily Plan ↔ Master Plan ────────────────────────────────────────────

/** Which Master Plan trip each saved Daily Plan trip came from, so a run that was
 *  changed on the day (bus swap, new time) still counts as loaded. Kept in
 *  app_config like the bus-run link (no migration); entries older than 45 days
 *  are pruned on write so the row stays small. */
type Link = { m: string; d: string } // master trip id, plan date
const linkCfg = createSyncConfig<Record<string, Link>>({ key: 'op_plan_master_links', lsKey: 'inzu_op_plan_master_links', default: {} })
export const useMasterLinks = () => useSyncExternalStore(linkCfg.subscribe, linkCfg.get, linkCfg.get)
export function linkToMaster(pairs: { tripId: string; masterId: string; date: string }[]) {
  if (!pairs.length) return
  const cutoff = new Date(Date.now() - 45 * 86_400_000).toISOString().slice(0, 10)
  const next: Record<string, Link> = {}
  for (const [k, v] of Object.entries(linkCfg.get())) if (v.d >= cutoff) next[k] = v
  for (const p of pairs) next[p.tripId] = { m: p.masterId, d: p.date }
  linkCfg.set(next)
}

/** Master trips for `date` that aren't in the day yet — not saved (linked or an identical run) and not already on the sheet. */
export function masterTripsToLoad(branch: BranchCode, date: string, saved: DailyPlanTrip[], onSheet: { masterId?: string }[] = []): MasterTrip[] {
  const links = linkCfg.get()
  const usedIds = new Set([...saved.map((t) => links[t.id]?.m).filter(Boolean), ...onSheet.map((r) => r.masterId).filter(Boolean)])
  const have = new Set(saved.map(tripKey))
  return masterPlanStore.forDate(branch, date).filter((t) => !usedIds.has(t.id) && !have.has(tripKey(t)))
}

// ── Why a planned trip changed ──────────────────────────────────────────
export const CHANGE_REASONS = ['Breakdown', 'Bus swap', 'Driver change', 'Time change', 'Route change', 'Correction', 'Other'] as const

export interface TripCore { trip_type: TripType; fleet_no: string; from_location: string; to_location: string; departure_time: string; driver_name: string }

/** Plain-English list of what differs between the planned trip and the edited one. */
export function describeChange(before: TripCore, after: TripCore): string[] {
  const out: string[] = []
  const v = (s: string) => s.trim() || 'none'
  if (before.fleet_no.trim() !== after.fleet_no.trim()) out.push(`Bus ${v(before.fleet_no)} → ${v(after.fleet_no)}`)
  if (before.departure_time !== after.departure_time) out.push(`Time ${v(before.departure_time)} → ${v(after.departure_time)}`)
  if (before.trip_type !== after.trip_type || before.from_location.trim() !== after.from_location.trim() || before.to_location.trim() !== after.to_location.trim())
    out.push(`Route ${before.from_location} → ${before.to_location} changed to ${after.from_location} → ${after.to_location}`)
  if (before.driver_name.trim() !== after.driver_name.trim()) out.push(`Driver ${v(before.driver_name)} → ${v(after.driver_name)}`)
  return out
}

/** The text kept in the trip's notes: "Breakdown: Bus INZ 226 → INZ 300 — engine fault". */
export function changeNote(reason: string, note: string, changes: string[]): string {
  return `${reason}${changes.length ? `: ${changes.join('; ')}` : ''}${note.trim() ? ` — ${note.trim()}` : ''}`
}
