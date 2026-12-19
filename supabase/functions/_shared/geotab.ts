/**
 * MyGeotab JSON-RPC client — READ ONLY. Ported from geotab-lab src/client.ts.
 *
 * This talks to FQM's live telematics database, so the transport itself refuses
 * any method that could change data: only Authenticate / Get / GetCountOf /
 * GetVersion / GetFeed get through, however the caller is written.
 *
 * Uses only `fetch`, so it runs unchanged in Deno (Edge Functions) and Node 22.
 * Credentials are passed in by the caller — from Supabase secrets in the Edge
 * Function, from a local .env in the dry-run script. Never from the browser.
 */
import { canonFleet, type GeotabZone, type GpsPt } from './tripCheck.ts'

const READ_ONLY = new Set(['Authenticate', 'Get', 'GetCountOf', 'GetVersion', 'GetFeed'])

export interface GeotabLogin { user: string; password: string; database: string; server?: string }
interface Creds { database: string; sessionId: string; userName: string }
export interface Device { id: string; name: string; serialNumber?: string; activeTo?: string }

export class GeotabClient {
  private creds: Creds | null = null
  private host: string
  private login: GeotabLogin
  calls = 0
  // (No constructor parameter properties: Node's built-in TypeScript stripping rejects them.)
  constructor(login: GeotabLogin) { this.login = login; this.host = login.server || 'my.geotab.com' }

  /** Log in. Geotab answers with the server that really holds the database; use it from then on. */
  async authenticate(): Promise<void> {
    const r = await this.rpc('Authenticate', { userName: this.login.user, password: this.login.password, database: this.login.database }) as { credentials: Creds; path?: string }
    this.creds = r.credentials
    if (r.path && r.path !== 'ThisServer') this.host = r.path.replace(/^https?:\/\//, '').replace(/\/$/, '')
  }

  async get<T = Record<string, unknown>>(typeName: string, params: Record<string, unknown> = {}): Promise<T[]> {
    if (!this.creds) await this.authenticate()
    return ((await this.rpc('Get', { typeName, credentials: this.creds, ...params })) ?? []) as T[]
  }

  private async rpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!READ_ONLY.has(method)) throw new Error(`Blocked: "${method}" can modify Geotab data. This client is read-only.`)
    this.calls++
    const res = await fetch(`https://${this.host}/apiv1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, params }) })
    if (!res.ok) throw new Error(`HTTP ${res.status} from Geotab`)
    const body = await res.json() as { result?: unknown; error?: { message: string; errors?: { name: string; message: string }[] } }
    if (body.error) {
      const detail = body.error.errors?.map((e) => `${e.name}: ${e.message}`).join('; ')
      // Never echo params: they can carry the password.
      throw new Error(`Geotab error on ${method}: ${detail || body.error.message}`)
    }
    return body.result
  }
}

/**
 * One tracker per fleet number. Two records can share a number — a live one and
 * a retired one (INZ224, INZ226) — so prefer the one with a real serial number.
 * Keys are canonFleet() form.
 */
export async function devicesByFleet(client: GeotabClient): Promise<Map<string, Device>> {
  const devices = await client.get<Device>('Device', { resultsLimit: 5000 })
  const dead = (s?: string) => !s || /^0[-0]*$/.test(s.replace(/-/g, '0'))
  const pick = new Map<string, Device>()
  for (const d of devices) {
    const f = canonFleet(d.name)
    if (!/^INZ\d+$/.test(f)) continue
    const cur = pick.get(f)
    if (!cur || (dead(cur.serialNumber) && !dead(d.serialNumber))) pick.set(f, d)
  }
  return pick
}

/**
 * Every tracker per bus. A bus can have a live and a retired device under the same
 * name (INZ224, INZ226 — geotab-lab FINDINGS), and serial numbers don't always say
 * which is dead, so the caller tries each and keeps the one that reports.
 */
export async function allDevicesByFleet(client: GeotabClient): Promise<Map<string, Device[]>> {
  const devices = await client.get<Device>('Device', { resultsLimit: 5000 })
  const out = new Map<string, Device[]>()
  for (const d of devices) {
    const f = canonFleet(d.name)
    if (!/^INZ\d+$/.test(f)) continue
    out.set(f, [...(out.get(f) ?? []), d])
  }
  return out
}

export async function zonesOf(client: GeotabClient): Promise<GeotabZone[]> {
  const z = await client.get<{ name: string; points?: { x: number; y: number }[] }>('Zone', { resultsLimit: 5000 })
  return z.filter((x) => (x.points?.length ?? 0) > 2).map((x) => ({ name: x.name, points: x.points! }))
}

export async function gpsOf(client: GeotabClient, deviceId: string, fromIso: string, toIso: string): Promise<GpsPt[]> {
  const pts = await client.get<GpsPt>('LogRecord', { search: { fromDate: fromIso, toDate: toIso, deviceSearch: { id: deviceId } }, resultsLimit: 50_000 })
  return pts.sort((a, b) => a.dateTime.localeCompare(b.dateTime))
}

/** The operating day: 03:00 site time for 23 hours (to 02:00 next morning), in UTC. */
export function opDayWindow(date: string, utcOffset = 2, startHour = 3, hours = 23): { fromIso: string; toIso: string } {
  const [y, m, d] = date.split('-').map(Number)
  const start = Date.UTC(y, m - 1, d, startHour - utcOffset, 0, 0)
  return { fromIso: new Date(start).toISOString(), toIso: new Date(start + hours * 3600_000).toISOString() }
}
