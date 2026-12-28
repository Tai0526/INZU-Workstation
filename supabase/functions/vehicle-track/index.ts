// Vehicle tracking — READ ONLY. Reads positions from Geotab for the Tracking page and
// saves nothing. (The Geotab client itself refuses any call that could change Geotab.)
//
//   { action: 'live',   branch }                  → { vehicles }  latest position of each vehicle
//   { action: 'track',  branch, fleet_no, dates } → { days }      one vehicle's operating days (up to 7):
//                                                                its points, and the paid runs in them by the
//                                                                same rules as trip-check
//   { action: 'places', branch }                  → { places }    Geotab zones around the branch, by name
//
// The caller must be signed in, active, allowed to see Operations, and asking about a
// branch they belong to. Only vehicles in that branch's register are ever returned.
//
// Deploy:  supabase functions deploy vehicle-track   (verify_jwt off in config.toml;
//          this function does its own check). Uses the same GEOTAB_* secrets as trip-check.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { GeotabClient, allDevicesByFleet, gpsOf, opDayWindow, zonesOf } from '../_shared/geotab.ts'
import { buildScope, canonFleet, detectRuns, extendThroughGate, joinStopOvers, movementsOf, strictRules, visitsOf, type PlaceDef, type Rule } from '../_shared/tripCheck.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// Same defaults as the app (lib/permissions.ts, lib/roles.ts), used when an admin has not changed them.
const SEES_OPERATIONS = ['administrator', 'board_chairman', 'board_member', 'finance_director', 'managing_director', 'operations_manager',
  'asst_operations_manager', 'route_supervisor', 'bus_controller', 'tracker', 'fuel_controller', 'fuel_supervisor', 'viewer']
const ALL_BRANCHES = ['administrator', 'board_chairman', 'board_member', 'managing_director', 'finance_director', 'hr_manager']
const PAGE = '/operations/tracking'

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>
interface StatusInfo { device: { id: string }; dateTime: string; latitude: number; longitude: number; speed: number; bearing: number; isDeviceCommunicating: boolean }

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const url = Deno.env.get('SUPABASE_URL')!
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth) return json({ error: 'Missing authorization' }, 401)
  const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: { user }, error: userErr } = await caller.auth.getUser()
  if (userErr || !user) return json({ error: 'Not authenticated' }, 401)

  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: prof } = await db.from('profiles').select('role, active, branch, extra_branches, perm_overrides, hidden_pages').eq('id', user.id).single()
  if (!prof?.active) return json({ error: 'Your account is not active' }, 403)
  const { data: cfg } = await db.from('app_config').select('value').eq('key', 'role_perms').maybeSingle()
  const saved = (cfg?.value as Row | null)?.[prof.role]
  const access = prof.perm_overrides?.operations ?? (saved ? saved.operations ?? 'none' : SEES_OPERATIONS.includes(prof.role) ? 'view' : 'none')
  if (access === 'none' || (prof.hidden_pages ?? []).includes(PAGE)) return json({ error: 'You do not have access to vehicle tracking' }, 403)

  const body = await req.json().catch(() => ({})) as { action?: string; branch?: string; fleet_no?: string; dates?: string[] }
  const branch = String(body.branch ?? '')
  if (!branch || !(branch === prof.branch || (prof.extra_branches ?? []).includes(branch) || ALL_BRANCHES.includes(prof.role))) return json({ error: 'You do not have access to this branch' }, 403)

  const login = { user: Deno.env.get('GEOTAB_USER') ?? '', password: Deno.env.get('GEOTAB_PASSWORD') ?? '', database: Deno.env.get('GEOTAB_DATABASE') ?? '', server: Deno.env.get('GEOTAB_SERVER') }
  if (!login.user || !login.password || !login.database) return json({ error: 'The Geotab login is not set' }, 500)

  try {
    const { data: vehicles, error: vErr } = await db.from('vehicles').select('fleet_no').eq('branch', branch)
    if (vErr) throw new Error(`Could not read vehicles: ${vErr.message}`)
    const register = new Map<string, string>((vehicles ?? []).map((v: Row) => [canonFleet(v.fleet_no), v.fleet_no as string]))
    const geotab = new GeotabClient(login)

    if (body.action === 'live') {
      await geotab.authenticate()
      const [devices, infos] = await Promise.all([allDevicesByFleet(geotab), geotab.get<StatusInfo>('DeviceStatusInfo', { resultsLimit: 5000 })])
      const byDevice = new Map(infos.map((i) => [i.device?.id, i]))
      const out: Row[] = []
      for (const [f, name] of register) {
        // A bus can have a live and a retired tracker: the one heard from last is the live one.
        const i = (devices.get(f) ?? []).map((d) => byDevice.get(d.id)).filter((x): x is StatusInfo => !!x && !(x.latitude === 0 && x.longitude === 0))
          .sort((a, b) => b.dateTime.localeCompare(a.dateTime))[0]
        if (!i) continue
        const kmh = Math.max(0, i.speed ?? 0)
        out.push({ fleet_no: name, lat: i.latitude, lng: i.longitude, kmh, heading: i.bearing >= 0 ? i.bearing : 0, t: Date.parse(i.dateTime), state: !i.isDeviceCommunicating ? 'lost' : kmh > 5 ? 'moving' : 'stopped' })
      }
      return json({ vehicles: out })
    }

    if (body.action === 'track') {
      const f = canonFleet(String(body.fleet_no ?? '')), dates = Array.isArray(body.dates) ? body.dates.map(String) : []
      if (!register.has(f)) return json({ error: 'That vehicle is not in this branch' }, 404)
      if (!dates.length || dates.length > 7 || dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d)))) return json({ error: 'Choose between 1 and 7 valid dates' }, 400)
      const now = new Date().toISOString(), name = register.get(f)!
      await geotab.authenticate()
      const [devices, zones, places, areas, rulesQ, excluded] = await Promise.all([
        allDevicesByFleet(geotab), zonesOf(geotab), db.from('geo_places').select('*').eq('branch', branch), db.from('geo_areas').select('*').eq('branch', branch),
        db.from('geo_trip_rules').select('*').eq('branch', branch).eq('active', true), db.from('geo_excluded_vehicles').select('fleet_no').eq('branch', branch),
      ])
      const bad = places.error ?? areas.error ?? rulesQ.error ?? excluded.error
      if (bad) throw new Error(`Could not read the trip rules: ${bad.message}`)
      const scope = buildScope((places.data ?? []) as PlaceDef[], zones, (areas.data ?? []) as never)
      const all = (rulesQ.data ?? []) as Rule[]
      const rules = (excluded.data ?? []).some((x: Row) => canonFleet(x.fleet_no) === f) ? strictRules(all) : all
      const oneDay = async (date: string) => {
        const win = opDayWindow(date, 2, 3, 24)
        if (win.fromIso > now) return { date, points: [], runs: [] }
        let best: Awaited<ReturnType<typeof gpsOf>> = []
        for (const d of devices.get(f) ?? []) {
          const got = await gpsOf(geotab, d.id, win.fromIso, win.toIso < now ? win.toIso : now)
          if (got.length > best.length) best = got
        }
        const pts = best.filter((p) => !(p.latitude === 0 && p.longitude === 0))
        const moves = joinStopOvers(movementsOf(name, visitsOf(pts, scope, 10, name)))
        const atGate = detectRuns(moves, rules, 2)
        // Enterprise runs go on past the gate to the mine; the whole way is one paid trip.
        const runs = extendThroughGate(atGate, moves, (places.data ?? []) as PlaceDef[]).map((r, i) => {
          if (r.from === atGate[i].from) return r
          const before = moves.filter((m) => m.from === r.from && m.to === atGate[i].from && m.arrive <= r.depart).pop()
          return before ? { ...r, depart: before.depart } : r
        })
        return {
          date, points: pts.map((p) => [Date.parse(p.dateTime), +p.latitude.toFixed(6), +p.longitude.toFixed(6), Math.max(0, p.speed ?? 0)]),
          runs: runs.map((r) => ({ depart: Date.parse(r.depart), arrive: Date.parse(r.arrive), type: r.trip_type, rule: r.rule_name })),
        }
      }
      const days: unknown[] = []
      for (let i = 0; i < dates.length; i += 3) days.push(...await Promise.all(dates.slice(i, i + 3).map(oneDay)))
      return json({ days })
    }

    if (body.action === 'places') {
      const [places, zones] = await Promise.all([db.from('geo_places').select('place, kind, zones').eq('branch', branch), zonesOf(geotab)])
      if (places.error) throw new Error(`Could not read places: ${places.error.message}`)
      const kind = new Map<string, string>(((places.data ?? []) as Row[]).flatMap((p) => ((p.zones ?? []) as string[]).map((z) => [z, p.kind as string] as [string, string])))
      const box = (ps: { x: number; y: number }[]) => { const x = ps.map((p) => p.x), y = ps.map((p) => p.y); return { x0: Math.min(...x), x1: Math.max(...x), y0: Math.min(...y), y1: Math.max(...y) } }
      const home = zones.filter((z) => kind.has(z.name)).flatMap((z) => z.points)
      if (!home.length) return json({ places: [] })
      const h = box(home), PAD = 0.7, BIG = 0.09 // about 75 km around the branch; a zone over 10 km wide names nothing useful
      return json({ places: zones.filter((z) => {
        const b = box(z.points)
        return b.x1 > h.x0 - PAD && b.x0 < h.x1 + PAD && b.y1 > h.y0 - PAD && b.y0 < h.y1 + PAD && b.x1 - b.x0 < BIG && b.y1 - b.y0 < BIG
      }).map((z) => ({ name: z.name, kind: kind.get(z.name), points: z.points.map((p) => ({ lat: +p.y.toFixed(6), lng: +p.x.toFixed(6) })) })) })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Could not reach Geotab' }, 502)
  }
})
