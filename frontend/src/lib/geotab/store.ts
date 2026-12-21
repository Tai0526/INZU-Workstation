import { useSyncExternalStore } from 'react'
import { getActor } from '@/lib/audit/actor'
import type { BranchCode } from '@/lib/roles'
import { createSyncTable } from '@/lib/supabase/syncTable'
import { isSupabaseConfigured, requireSupabase } from '@/lib/supabase/client'
import type { TripType } from '@/lib/operations/types'

/**
 * Geotab trip verification — what the zones mean, the business rules, and the
 * verifier's results. Each is its own table (migration 0009) so it's shared,
 * backed up and restorable. Field names match the columns 1:1, and the shapes
 * match supabase/functions/_shared/tripCheck.ts, which does the checking.
 */
type Audit = { created_by: string; created_at: string; updated_by: string; updated_at: string }

export type PlaceKind = 'residential' | 'work' | 'depot'
export interface GeoPlace extends Audit { id: string; branch: BranchCode; place: string; kind: PlaceKind; zones: string[]; drop_off_zones: string[]; pick_up_zones: string[]; notes: string
  /** Workstation names for the place; only_for / not_for: buses it counts for / is ignored for (migration 0012). */
  aliases?: string[]; only_for?: string[]; not_for?: string[] }
export interface GeoArea extends Audit { id: string; branch: BranchCode; name: string; points: { lat: number; lng: number }[]; lat: number | null; lng: number | null; radius: number | null; notes: string }
export interface TripRule extends Audit {
  id: string; branch: BranchCode; name: string; trip_type: TripType
  from_place: string; from_areas: string[]; to_places: string[]; to_areas: string[]
  window_from: string; window_to: string; active: boolean; notes: string
}
export type CheckStatus = 'confirmed' | 'auto_logged' | 'ran_not_logged' | 'logged_not_seen' | 'not_run' | 'other_bus' | 'unplanned_run' | 'no_tracker' | 'no_rule' | 'pending' | 'same_trip' | 'dismissed'
export interface TripCheck extends Audit {
  id: string; branch: BranchCode; date: string; kind: 'plan' | 'logged' | 'geotab'
  plan_trip_id: string; allocation_id: string; fleet_no: string; trip_type: string; planned_time: string; route: string
  status: CheckStatus; detected: { fleet: string; depart: string; arrive: string; from: string; to: string; rule_id: string; rule_name: string; stops?: { place: string; arrive: string; leave: string }[] } | null
  rule_id: string; note: string; checked_at: string
}

export type StatusTone = 'good' | 'auto' | 'warn' | 'bad' | 'neutral'
export const STATUS_META: Record<CheckStatus, { label: string; tone: StatusTone }> = {
  confirmed: { label: 'Verified', tone: 'good' },
  auto_logged: { label: 'Auto-logged', tone: 'auto' },
  ran_not_logged: { label: 'Ran, not logged', tone: 'warn' },
  logged_not_seen: { label: 'Not seen by Geotab', tone: 'bad' },
  not_run: { label: 'Not run', tone: 'bad' },
  other_bus: { label: 'Ran by another bus', tone: 'warn' },
  unplanned_run: { label: 'Unplanned, not logged', tone: 'warn' },
  no_tracker: { label: 'No GPS', tone: 'neutral' },
  no_rule: { label: 'No rule yet', tone: 'neutral' },
  pending: { label: 'Waiting', tone: 'neutral' },
  same_trip: { label: 'Same trip twice', tone: 'warn' },
  dismissed: { label: 'Not a trip', tone: 'neutral' },
}

// ── Seeds: used only in local mode (no database). In production the same rows
//    come from migration 0009. From geotab-lab's routes.json / geofences.json.
const S = { created_by: 'System (seed)', created_at: '2026-12-19T00:00:00Z', updated_by: 'System (seed)', updated_at: '2026-12-19T00:00:00Z' }
const GATE_PICKUP = ['MAIN MINE GATE - knock off', '(KNOCK OFF) START OFF POINT PAID TRIP AREA', 'Enterprise Paid Trip Area (Start/End)']
const GATE_DROPOFF = ['MAIN MINE GATE - drop off', '(PICK UP) DROP OFF POINT PAID TRIP AREA', 'Enterprise Paid Trip Area (Start/End)']
const gp = (id: string, place: string, kind: PlaceKind, zones: string[], notes = 'From geotab-lab', drop: string[] = [], pick: string[] = []): GeoPlace =>
  ({ id, branch: 'trident', place, kind, zones, drop_off_zones: drop, pick_up_zones: pick, notes, ...S })
const PLACE_SEED: GeoPlace[] = [
  gp('GP-T-KISASA', 'Kisasa', 'residential', ['CHISASA AREA', 'Kisasa', 'Bus Pick Up - Kisasa']),
  gp('GP-T-PINEAPPLE', 'Pineapple', 'residential', ['PINEAPPLE AREA'], 'From geotab-lab. Sentinel only - Enterprise buses drive through it.'),
  gp('GP-T-LUMWANA', 'Lumwana East', 'residential', ['LUMWANA EAST', 'Bus Pick Up - Lumwana East']),
  gp('GP-T-GATE', 'Main Mine Gate', 'work', ['MAIN MINE GATE - drop off', 'MAIN MINE GATE - knock off', '(PICK UP) DROP OFF POINT PAID TRIP AREA', '(KNOCK OFF) START OFF POINT PAID TRIP AREA', 'Enterprise Paid Trip Area (Start/End)', 'TRIDENT BOOM GATE AREA'], 'From geotab-lab', GATE_DROPOFF, GATE_PICKUP),
  gp('GP-T-TWE', 'TWE', 'work', ['TRIDENT WOODLANDS ESTATE'], 'From geotab-lab. Sentinel only.'),
  gp('GP-T-WORKSHOP', 'Inzu Workshop', 'depot', ['Inzu Workshop']),
  gp('GP-T-KHOUSING', 'Kalumbila Housing', 'residential', ['Housing Bus - Pick Up Point'], 'From geotab-lab. Sentinel staff shuttle.'),
]
const AREA_SEED: GeoArea[] = [
  { id: 'GA-T-GATE-DROP', branch: 'trident', name: 'MAIN MINE GATE - drop off', lat: null, lng: null, radius: null, notes: 'Surveyed (geotab-lab). Where employees are set down for shift.', ...S,
    points: [{ lat: -12.2540278, lng: 25.4218889 }, { lat: -12.2550000, lng: 25.4214722 }, { lat: -12.2548056, lng: 25.4212222 }, { lat: -12.2538611, lng: 25.4214722 }] },
  { id: 'GA-T-GATE-KO', branch: 'trident', name: 'MAIN MINE GATE - knock off', lat: null, lng: null, radius: null, notes: 'Surveyed (geotab-lab). Where employees are collected at end of shift.', ...S,
    points: [{ lat: -12.2533056, lng: 25.4213611 }, { lat: -12.2531111, lng: 25.4219722 }, { lat: -12.2534167, lng: 25.4221944 }, { lat: -12.2538056, lng: 25.4216111 }] },
]
const RULE_SEED: TripRule[] = [
  { id: 'GR-T-KO-MORNING', branch: 'trident', name: 'Morning knock-off', trip_type: 'knockoff', from_place: 'Main Mine Gate', from_areas: GATE_PICKUP,
    to_places: ['Kisasa', 'Lumwana East', 'Pineapple'], to_areas: [], window_from: '06:00', window_to: '08:45', active: true,
    notes: 'Leaving the knock-off area for a township 06:00-08:45 is a knock-off trip.', ...S },
]

const newId = (p: string) => `${p}-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now()}`
function crud<T extends Audit & { id: string }>(table: string, lsKey: string, seed: T[], prefix: string) {
  const t = createSyncTable<T>({ table, lsKey, seed })
  return {
    list: () => t.load(),
    add(data: Omit<T, keyof Audit | 'id'>): T {
      const now = new Date().toISOString(), who = getActor().name
      const item = { ...(data as object), id: newId(prefix), created_by: who, created_at: now, updated_by: who, updated_at: now } as T
      t.commit([...t.load(), item]); return item
    },
    update(id: string, patch: Partial<T>) {
      const now = new Date().toISOString(), who = getActor().name
      t.commit(t.load().map((x) => (x.id === id ? { ...x, ...patch, id, updated_by: who, updated_at: now } : x)))
    },
    remove(id: string) { t.commit(t.load().filter((x) => x.id !== id)) },
    subscribe: t.subscribe,
    snapshot: () => t.load(),
  }
}

export const geoPlacesStore = crud<GeoPlace>('geo_places', 'inzu_geo_places', PLACE_SEED, 'GP')
export const geoAreasStore = crud<GeoArea>('geo_areas', 'inzu_geo_areas', AREA_SEED, 'GA')
export const tripRulesStore = crud<TripRule>('geo_trip_rules', 'inzu_geo_trip_rules', RULE_SEED, 'GR')
// Written by the server job (phase 2); the app only reads it.
const checks = createSyncTable<TripCheck>({ table: 'geo_trip_checks', lsKey: 'inzu_geo_trip_checks', seed: [] })

export const useGeoPlaces = () => useSyncExternalStore(geoPlacesStore.subscribe, geoPlacesStore.snapshot, geoPlacesStore.snapshot)
export const useGeoAreas = () => useSyncExternalStore(geoAreasStore.subscribe, geoAreasStore.snapshot, geoAreasStore.snapshot)
export const useTripRules = () => useSyncExternalStore(tripRulesStore.subscribe, tripRulesStore.snapshot, tripRulesStore.snapshot)
export const useTripChecks = () => useSyncExternalStore(checks.subscribe, checks.load, checks.load)

/** Mark a Geotab-only run "not a trip" (a positioning run, fuel trip…). The server job keeps it dismissed. */
export function dismissCheck(id: string) {
  const now = new Date().toISOString()
  checks.commit(checks.load().map((c) => (c.id === id ? { ...c, status: 'dismissed' as const, note: `Marked not a trip by ${getActor().name}`, updated_by: getActor().name, updated_at: now } : c)))
}

/** Site wall-clock HH:MM (UTC+2) of an ISO time Geotab reported. */
export function siteHM(iso: string, withSeconds = false): string {
  const d = new Date(Date.parse(iso) + 2 * 3600_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${withSeconds ? `:${p(d.getUTCSeconds())}` : ''}`
}

/** "stopped at Kalumbila Housing 16:37–16:39, " for a run that called somewhere on the way; '' otherwise. */
export const stopsLine = (d: NonNullable<TripCheck['detected']>, withSeconds = false) =>
  (d.stops ?? []).map((s) => `stopped at ${s.place} ${siteHM(s.arrive, withSeconds)}–${siteHM(s.leave, withSeconds)}, `).join('')

/** Ask the server to check now (otherwise it runs every 30 minutes). */
export async function runTripCheck(date: string): Promise<{ ok: boolean; message: string }> {
  if (!isSupabaseConfigured) return { ok: false, message: 'Checks run on the server — not available in local mode.' }
  const { data, error } = await requireSupabase().functions.invoke('trip-check', { body: { date } })
  if (error) {
    let msg = error.message
    try { const b = await (error as { context?: Response }).context?.json(); if (b?.error) msg = b.error } catch { /* keep msg */ }
    return { ok: false, message: msg }
  }
  const s = (data?.summary ?? []) as { autoLogged: number; runs: number }[]
  const auto = s.reduce((n, x) => n + x.autoLogged, 0), runs = s.reduce((n, x) => n + x.runs, 0)
  return { ok: true, message: `Checked: ${runs} run${runs === 1 ? '' : 's'} seen by Geotab${auto ? `, ${auto} auto-logged` : ''}.` }
}
