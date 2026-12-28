import type { BranchCode } from '@/lib/roles'
import { isSupabaseConfigured, requireSupabase } from '@/lib/supabase/client'
import { opDate, positionAt, type TrackPlace, type VehicleState } from './replay'
import type { TrackDay, TripRecord } from './trips'

/**
 * Where Tracking gets its positions. Live site: the read-only `vehicle-track`
 * function, which asks Geotab. Local mode: invented movements (simulate.ts).
 */
export interface LiveVehicle { fleet_no: string; lat: number; lng: number; kmh: number; heading: number; t: number; state: VehicleState }
export const isSimulated = !isSupabaseConfigured
/** How often the live map asks again. */
export const LIVE_EVERY_MS = isSimulated ? 3_000 : 30_000

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await requireSupabase().functions.invoke('vehicle-track', { body })
  if (error) {
    let msg = error.message
    try { const b = await (error as { context?: Response }).context?.json(); if (b?.error) msg = b.error } catch { /* keep msg */ }
    throw new Error(msg)
  }
  return data as T
}

const simDays = new Map<string, TrackDay>()
async function simDay(fleet: string, date: string) {
  const key = `${fleet}|${date}`
  if (!simDays.has(key)) simDays.set(key, (await import('./simulate')).simulateDay(fleet, date))
  return simDays.get(key)!
}

export async function fetchLive(branch: BranchCode, fleets: string[]): Promise<LiveVehicle[]> {
  if (!isSimulated) return (await call<{ vehicles: LiveVehicle[] }>({ action: 'live', branch })).vehicles
  const now = Date.now(), date = opDate(now)
  const all = await Promise.all(fleets.map(async (f) => {
    const p = positionAt((await simDay(f, date)).points, now)
    return p && { fleet_no: f, t: now, ...p }
  }))
  return all.filter((v): v is LiveVehicle => !!v)
}

/** Days already over don't change, so they are asked for once. */
const past = new Map<string, TrackDay>()
const CHUNK = 7

/** One vehicle's operating days (each 03:00 to 03:00), in the order asked, points oldest first. */
export async function fetchDays(branch: BranchCode, fleet: string, dates: string[]): Promise<TrackDay[]> {
  const now = Date.now(), today = opDate(now)
  if (isSimulated) return Promise.all(dates.map(async (d) => {
    const day = await simDay(fleet, d)
    return { date: d, points: day.points.filter((p) => p.t <= now), runs: day.runs.filter((r) => r.arrive <= now) }
  }))
  const key = (d: string) => `${branch}|${fleet}|${d}`
  const got = new Map(dates.filter((d) => past.has(key(d))).map((d) => [d, past.get(key(d))!]))
  const need = dates.filter((d) => !got.has(d))
  for (let i = 0; i < need.length; i += CHUNK) {
    const { days } = await call<{ days: { date: string; points: [number, number, number, number][]; runs: TrackDay['runs'] }[] }>({ action: 'track', branch, fleet_no: fleet, dates: need.slice(i, i + CHUNK) })
    for (const d of days) {
      const day: TrackDay = { date: d.date, runs: d.runs, points: d.points.map(([t, lat, lng, kmh]) => ({ t, lat, lng, kmh })) }
      got.set(d.date, day)
      if (d.date < today) past.set(key(d.date), day)
    }
  }
  return dates.map((d) => got.get(d) ?? { date: d, points: [], runs: [] })
}

/** Invented log and plan rows to go with invented runs; null on the live site, where the real ones are used. */
export async function sampleRecords(fleet: string, day: TrackDay): Promise<{ logs: TripRecord[]; plans: TripRecord[] } | null> {
  return isSimulated ? (await import('./simulate')).simulateRecords(fleet, day) : null
}

/** GPS zones, by their Geotab names. */
export async function fetchPlaces(branch: BranchCode): Promise<TrackPlace[]> {
  if (isSimulated) return (await import('./simulate')).SIM_PLACES
  return (await call<{ places: TrackPlace[] }>({ action: 'places', branch })).places
}
