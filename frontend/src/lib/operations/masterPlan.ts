import { useSyncExternalStore } from 'react'
import { getActor } from '@/lib/audit/actor'
import type { BranchCode } from '@/lib/roles'
import { createSyncTable } from '@/lib/supabase/syncTable'
import { DEFAULT_TO_LOCATION, type DailyPlanTrip, type TripType } from './types'

/**
 * Master Plan — the standing, repeating set of trips a branch runs. The Daily
 * Plan is prefilled from it, so planners only make the day's small changes
 * instead of rebuilding the same sheet every evening.
 *
 * Each trip says which weekdays it runs (0 = Sun … 6 = Sat), so weekend runs
 * can differ from weekdays.
 *
 * Stored in its own table, `op_master_plan` (migration 0009), one row per trip,
 * so it is shared, backed up and restorable like the rest of the plan.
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
  created_by: string; created_at: string; updated_by: string; updated_at: string
}
export type MasterTripDraft = Omit<MasterTrip, 'id' | 'branch' | 'created_by' | 'created_at' | 'updated_by' | 'updated_at'> & { id?: string }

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

const table = createSyncTable<MasterTrip>({ table: 'op_master_plan', lsKey: 'inzu_op_master_plan_v2', seed: [] })

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `mp_${Date.now()}_${Math.round(Math.random() * 1e6)}`)
const byTime = (a: MasterTrip, b: MasterTrip) => (a.departure_time || '99').localeCompare(b.departure_time || '99') || a.trip_type.localeCompare(b.trip_type)
const sameDays = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i])

export const masterPlanStore = {
  all: () => table.load(),
  forBranch: (branch: BranchCode) => table.load().filter((t) => t.branch === branch).sort(byTime),
  /** Trips that run on a given date's weekday. */
  forDate: (branch: BranchCode, isoDate: string) => {
    const wd = weekdayOf(isoDate)
    return masterPlanStore.forBranch(branch).filter((t) => (t.days ?? []).includes(wd))
  },
  /**
   * Save one branch's master plan. The sync layer writes only the rows that
   * changed (and deletes removed ones), so unchanged trips keep their audit stamp
   * and two planners editing different trips don't overwrite each other.
   */
  saveBranch(branch: BranchCode, drafts: MasterTripDraft[], note = '') {
    const all = table.load()
    const prev = new Map(all.map((t) => [t.id, t]))
    const now = new Date().toISOString()
    const who = getActor().name
    const next: MasterTrip[] = drafts.map((d) => {
      const clean = {
        trip_type: d.trip_type, fleet_no: d.fleet_no.trim(), reg_no: d.reg_no.trim(), from_location: d.from_location.trim(),
        to_location: d.to_location.trim(), departure_time: d.departure_time, driver_name: d.driver_name.trim(),
        days: ALL_DAYS.filter((x) => d.days.includes(x)),
      }
      const old = d.id ? prev.get(d.id) : undefined
      if (old) {
        const same = old.trip_type === clean.trip_type && old.fleet_no === clean.fleet_no && old.reg_no === clean.reg_no
          && old.from_location === clean.from_location && old.to_location === clean.to_location && old.departure_time === clean.departure_time
          && old.driver_name === clean.driver_name && sameDays(old.days ?? [], clean.days)
        return same ? old : { ...old, ...clean, updated_by: who, updated_at: now }
      }
      return { ...clean, id: newId(), branch, created_by: who, created_at: now, updated_by: who, updated_at: now }
    })
    const before = all.filter((t) => t.branch === branch)
    table.commit([...all.filter((t) => t.branch !== branch), ...next])
    recordVersion(branch, before, next, note, who, now)
  },
  /** Put an earlier version back. It is saved as a new version, so nothing is lost. */
  restore(v: MasterPlanVersion) {
    masterPlanStore.saveBranch(v.branch, v.trips.map(({ id, ...t }) => ({ ...t, id })), `Restored version ${v.version}`)
  },
  subscribe: table.subscribe,
}

export const useMasterPlan = () => useSyncExternalStore(table.subscribe, table.load, table.load)

// ── Versions: every save is kept, with who, when, why and what changed ──
export interface MasterPlanVersion {
  id: string
  branch: BranchCode
  version: number
  note: string // why it changed (optional, typed on save)
  summary: string // "2 added · 1 removed · 3 changed"
  changes: string[] // one line per trip that changed
  trips: MasterTrip[] // the whole plan as saved
  trip_count: number
  created_by: string; created_at: string; updated_by: string; updated_at: string
}
// Own table `op_master_plan_versions` (migration 0011): insert-only on the server.
const versions = createSyncTable<MasterPlanVersion>({ table: 'op_master_plan_versions', lsKey: 'inzu_op_master_plan_versions', seed: [] })
export const useMasterPlanVersions = () => useSyncExternalStore(versions.subscribe, versions.load, versions.load)
export const versionsFor = (branch: BranchCode) => versions.load().filter((v) => v.branch === branch).sort((a, b) => b.version - a.version)

const tripName = (t: MasterTrip) => `${t.fleet_no} ${t.departure_time || '--:--'} ${t.trip_type === 'knockoff' ? 'knock-off' : 'pickup'} ${t.from_location} → ${t.to_location}`
const FIELDS: [keyof MasterTrip, string][] = [['trip_type', 'type'], ['fleet_no', 'bus'], ['departure_time', 'time'], ['from_location', 'from'], ['to_location', 'to'], ['driver_name', 'driver']]
/** What changed between two saves of a branch's plan, one line per trip. */
export function diffPlans(before: MasterTrip[], after: MasterTrip[]) {
  const old = new Map(before.map((t) => [t.id, t]))
  const lines: string[] = []
  let added = 0, removed = 0, changed = 0
  for (const t of after) {
    const o = old.get(t.id)
    if (!o) { added++; lines.push(`Added ${tripName(t)} (${daysLabel(t.days ?? [])})`); continue }
    const diffs = FIELDS.filter(([k]) => (o[k] ?? '') !== (t[k] ?? '')).map(([k, label]) => `${label} ${o[k] || '—'} → ${t[k] || '—'}`)
    if (!sameDays(o.days ?? [], t.days ?? [])) diffs.push(`days ${daysLabel(o.days ?? [])} → ${daysLabel(t.days ?? [])}`)
    if (diffs.length) { changed++; lines.push(`${tripName(o)}: ${diffs.join(', ')}`) }
  }
  const keep = new Set(after.map((t) => t.id))
  for (const o of before) if (!keep.has(o.id)) { removed++; lines.push(`Removed ${tripName(o)}`) }
  const summary = [added && `${added} added`, removed && `${removed} removed`, changed && `${changed} changed`].filter(Boolean).join(' · ') || 'No trip changes'
  return { summary, lines, any: added + removed + changed > 0 }
}

function recordVersion(branch: BranchCode, before: MasterTrip[], after: MasterTrip[], note: string, who: string, now: string) {
  const d = diffPlans(before, after)
  const mine = versionsFor(branch)
  if (!d.any && !note.trim()) return // nothing to keep
  const last = mine[0]
  const add: MasterPlanVersion[] = []
  // First time versions are kept: also store how the plan looked before, as version 1.
  if (!last && before.length) add.push({ id: newId(), branch, version: 1, note: 'Plan as it was before versions were kept', summary: 'Starting point', changes: [], trips: [...before].sort(byTime), trip_count: before.length, created_by: before[0].updated_by || 'Unknown', created_at: before.reduce((m, t) => (t.updated_at > m ? t.updated_at : m), ''), updated_by: who, updated_at: now })
  const n = (last?.version ?? 0) + add.length + 1
  add.push({ id: newId(), branch, version: n, note: note.trim(), summary: d.summary, changes: d.lines, trips: [...after].sort(byTime), trip_count: after.length, created_by: who, created_at: now, updated_by: who, updated_at: now })
  versions.commit([...versions.load(), ...add])
}

// ── Daily Plan ↔ Master Plan ────────────────────────────────────────────

/** Which Master Plan trip each saved Daily Plan trip came from, so a run that was
 *  changed on the day (bus swap, new time) still counts as loaded. Its own table,
 *  `op_plan_master_link` (id = the Daily Plan trip's id). */
interface MasterLink { id: string; master_id: string; date: string; branch: string; created_by: string; created_at: string; updated_by: string; updated_at: string }
const links = createSyncTable<MasterLink>({ table: 'op_plan_master_link', lsKey: 'inzu_op_plan_master_link', seed: [] })
export const useMasterLinks = () => useSyncExternalStore(links.subscribe, links.load, links.load)
export function linkToMaster(branch: BranchCode, pairs: { tripId: string; masterId: string; date: string }[]) {
  if (!pairs.length) return
  const now = new Date().toISOString()
  const who = getActor().name
  const byId = new Map(links.load().map((l) => [l.id, l]))
  for (const p of pairs) byId.set(p.tripId, { id: p.tripId, master_id: p.masterId, date: p.date, branch, created_by: who, created_at: now, updated_by: who, updated_at: now })
  links.commit([...byId.values()])
}
export const masterIdOf = (tripId: string) => links.load().find((l) => l.id === tripId)?.master_id

/** Master trips for `date` that aren't in the day yet — not saved (linked or an identical run) and not already on the sheet. */
export function masterTripsToLoad(branch: BranchCode, date: string, saved: DailyPlanTrip[], onSheet: { masterId?: string }[] = []): MasterTrip[] {
  const linked = new Map(links.load().map((l) => [l.id, l.master_id]))
  const usedIds = new Set([...saved.map((t) => linked.get(t.id)).filter(Boolean), ...onSheet.map((r) => r.masterId).filter(Boolean)])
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
