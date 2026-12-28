import type { BranchCode } from '@/lib/roles'
import { isSupabaseConfigured, requireSupabase } from '@/lib/supabase/client'
import { opDate, positionAt, type TrackPlace, type TrackPoint, type VehicleState } from './replay'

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

const simDays = new Map<string, TrackPoint[]>()
async function simDay(fleet: string, date: string) {
  const key = `${fleet}|${date}`
  if (!simDays.has(key)) simDays.set(key, (await import('./simulate')).simulateDay(fleet, date))
  return simDays.get(key)!
}

export async function fetchLive(branch: BranchCode, fleets: string[]): Promise<LiveVehicle[]> {
  if (!isSimulated) return (await call<{ vehicles: LiveVehicle[] }>({ action: 'live', branch })).vehicles
  const now = Date.now(), date = opDate(now)
  const all = await Promise.all(fleets.map(async (f) => {
    const p = positionAt(await simDay(f, date), now)
    return p && { fleet_no: f, t: now, ...p }
  }))
  return all.filter((v): v is LiveVehicle => !!v)
}

/** One vehicle's operating day (03:00 to 03:00), oldest first. */
export async function fetchTrack(branch: BranchCode, fleet: string, date: string): Promise<TrackPoint[]> {
  if (isSimulated) { const now = Date.now(); return (await simDay(fleet, date)).filter((p) => p.t <= now) }
  const { points } = await call<{ points: [number, number, number, number][] }>({ action: 'track', branch, fleet_no: fleet, date })
  return points.map(([t, lat, lng, kmh]) => ({ t, lat, lng, kmh }))
}

export async function fetchPlaces(branch: BranchCode): Promise<TrackPlace[]> {
  if (isSimulated) return (await import('./simulate')).SIM_PLACES
  return (await call<{ places: TrackPlace[] }>({ action: 'places', branch })).places
}
