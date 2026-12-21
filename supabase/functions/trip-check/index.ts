// Geotab trip check — verifies the day's planned and logged bus runs against
// what the buses actually did, and auto-logs planned runs nobody logged.
//
// For each branch with active rules (geo_trip_rules) and each operating day
// being checked (today; also yesterday until 04:00, since the day runs 03:00 →
// 02:00):
//   1. reads the Daily Plan, Bus Allocation runs, places/zones and rules;
//   2. reads each bus's GPS from Geotab (READ ONLY — the client refuses any
//      call that could change Geotab) and turns it into runs by the rules;
//   3. verifyDay() gives each planned / logged trip a verdict;
//   4. a planned trip that Geotab saw run but nobody logged within 3 hours is
//      AUTO-LOGGED into op_allocations: source 'auto', passengers = the bus's
//      seat capacity, linked to its plan through plan_trip_id. If a person
//      later removes an auto-logged run it is not added again;
//      One run gets one entry: a planned run a person logged without its plan link
//      is tied to the plan, and an untouched auto-logged copy of it is removed;
//   5. writes the verdicts to geo_trip_checks (one row per trip, ids stable,
//      so rows update rather than pile up) and removes ones no longer true.
//      An unplanned run someone marked "Not a trip" stays dismissed.
//
// Called by pg_cron every 30 minutes (migration 0010, header x-cron-secret) or
// by an operations user pressing "Check now" (their JWT).
//
// Deploy:   supabase functions deploy trip-check   (verify_jwt is off in
//           config.toml — this function does its own auth)
// Secrets:  GEOTAB_USER, GEOTAB_PASSWORD, GEOTAB_DATABASE (GEOTAB_SERVER
//           optional), CRON_SECRET (shared with daily-reminders)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { GeotabClient, allDevicesByFleet, gpsOf, opDayWindow, zonesOf } from '../_shared/geotab.ts'
import {
  buildScope, canonFleet, detectRuns, extendThroughGate, joinStopOvers, movementsOf, shownName, strictRules, siteDate, siteHM, siteMinutes, stopsText, reconcileDay, visitsOf,
  type Check, type DetectedRun, type LoggedRun, type PlanTrip, type PlaceDef, type Rule,
} from '../_shared/tripCheck.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const OPS_ROLES = ['administrator', 'operations_manager', 'asst_operations_manager', 'route_supervisor']
const OFFSET = 2 // site time is UTC+2 (CAT, no DST)
const SYSTEM = 'Geotab (auto)'

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
  const db = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

  // ── Who is asking ──────────────────────────────────────────────────────
  const cronSecret = Deno.env.get('CRON_SECRET') ?? ''
  const fromCron = !!cronSecret && req.headers.get('x-cron-secret') === cronSecret
  if (!fromCron) {
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader) return json({ error: 'Missing authorization' }, 401)
    const caller = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } })
    const { data: { user }, error } = await caller.auth.getUser()
    if (error || !user) return json({ error: 'Not authenticated' }, 401)
    const { data: prof } = await db.from('profiles').select('role, active').eq('id', user.id).single()
    if (!prof || !prof.active || !OPS_ROLES.includes(prof.role)) return json({ error: 'Operations access required' }, 403)
  }

  const login = { user: Deno.env.get('GEOTAB_USER') ?? '', password: Deno.env.get('GEOTAB_PASSWORD') ?? '', database: Deno.env.get('GEOTAB_DATABASE') ?? '', server: Deno.env.get('GEOTAB_SERVER') }
  if (!login.user || !login.password || !login.database) return json({ error: 'The Geotab login is not set (GEOTAB_USER, GEOTAB_PASSWORD, GEOTAB_DATABASE secrets).' }, 500)

  const body = await req.json().catch(() => ({})) as { date?: string; branch?: string; dry?: boolean }
  // dry: work everything out and report it, but write nothing (for checking new rules).
  const dry = body.dry === true
  const nowIso = new Date().toISOString()
  const today = siteDate(nowIso, OFFSET)
  const yesterday = siteDate(new Date(Date.now() - 86400_000).toISOString(), OFFSET)
  const dates = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? [body.date]
    : siteMinutes(nowIso, OFFSET) < 4 * 60 ? [yesterday, today] : [today]

  const { data: ruleRows, error: rErr } = await db.from('geo_trip_rules').select('*').eq('active', true)
  if (rErr) return json({ error: `Could not read rules: ${rErr.message}` }, 500)
  const branches = [...new Set((ruleRows ?? []).map((r: Row) => r.branch as string))].filter((b) => !body.branch || b === body.branch)
  if (!branches.length) return json({ ok: true, message: 'No active rules, nothing to check.' })

  try {
    const geotab = new GeotabClient(login)
    await geotab.authenticate()
    const [devices, zones] = await Promise.all([allDevicesByFleet(geotab), zonesOf(geotab)])
    const summary: Row[] = []

    for (const branch of branches) {
      const [places, areas, vehicles, excludedQ] = await Promise.all([
        db.from('geo_places').select('*').eq('branch', branch),
        db.from('geo_areas').select('*').eq('branch', branch),
        db.from('vehicles').select('fleet_no, reg_plate, capacity, status, type').eq('branch', branch),
        db.from('geo_excluded_vehicles').select('fleet_no').eq('branch', branch),
      ])
      // Buses geotab-lab leaves out: other contracts (OMEGA, Solwezi), written off, dead trackers.
      const excluded = new Set(((excludedQ.data ?? []) as Row[]).map((r) => canonFleet(r.fleet_no)))
      const placeDefs = (places.data ?? []) as PlaceDef[]
      const rules = (ruleRows ?? []).filter((r: Row) => r.branch === branch) as Rule[]
      const scope = buildScope((places.data ?? []) as PlaceDef[], zones, (areas.data ?? []) as never)
      const vehByFleet = new Map<string, Row>(((vehicles.data ?? []) as Row[]).map((v) => [canonFleet(v.fleet_no), v]))
      // The older, app_config link list (allocation id → plan trip id).
      const { data: linkRow } = await db.from('app_config').select('value').eq('key', 'alloc_plan_links').maybeSingle()
      const links = (linkRow?.value ?? {}) as Record<string, string>

      for (const date of dates) {
        const win = opDayWindow(date, OFFSET)
        if (win.fromIso > nowIso) continue
        const toIso = win.toIso < nowIso ? win.toIso : nowIso

        const [planQ, allocQ, prevQ] = await Promise.all([
          db.from('op_daily_plan').select('*').eq('branch', branch).eq('date', date),
          db.from('op_allocations').select('*').eq('branch', branch).eq('date', date),
          db.from('geo_trip_checks').select('*').eq('branch', branch).eq('date', date),
        ])
        if (planQ.error || allocQ.error || prevQ.error) throw new Error((planQ.error ?? allocQ.error ?? prevQ.error)!.message)
        const planRows = (planQ.data ?? []) as Row[]
        const plan = planRows as PlanTrip[]
        const planIds = new Set(plan.map((t) => t.id))
        const logged: LoggedRun[] = ((allocQ.data ?? []) as Row[]).map((a) => ({
          id: a.id, fleet_no: a.fleet_no, trip_type: a.trip_type, location: a.location, departure_time: a.departure_time,
          plan_trip_id: planIds.has(links[a.id]) ? links[a.id] : a.plan_trip_id ?? '',
          auto: a.source === 'auto' || a.source === 'auto_corrected', untouched: a.source === 'auto',
        }))
        const prev = new Map<string, Row>(((prevQ.data ?? []) as Row[]).map((c) => [c.id, c]))

        // Every bus that could have run: in the plan, logged, or an active bus of this branch.
        const fleets = new Set<string>()
        for (const t of [...plan, ...logged]) if (t.fleet_no) fleets.add(canonFleet(t.fleet_no))
        for (const [f, v] of vehByFleet) if ((v.type ?? 'bus') === 'bus' && v.status !== 'disposed') fleets.add(f)
        // Excluded buses are still watched, but only for gate pickups / knock-offs, in
        // case they covered for (or swapped with) a planned bus. See verifyDay.
        for (const f of excluded) if (vehByFleet.has(f) || fleets.has(f)) fleets.add(f)

        const reporting = new Set<string>()
        const detected: DetectedRun[] = []
        const todo = [...fleets].filter((f) => devices.has(f))
        for (let i = 0; i < todo.length; i += 5) { // five buses at a time
          await Promise.all(todo.slice(i, i + 5).map(async (f) => {
            // Usually one tracker; with a live and a retired one, keep whichever reported more.
            let pts: Awaited<ReturnType<typeof gpsOf>> = []
            for (const dev of devices.get(f)!) {
              const got = await gpsOf(geotab, dev.id, win.fromIso, toIso)
              if (got.length > pts.length) pts = got
            }
            if (pts.length > 1) reporting.add(f)
            const name = vehByFleet.get(f)?.fleet_no ?? f
            const moves = joinStopOvers(movementsOf(name, visitsOf(pts, scope, 10, name)))
            const runs = detectRuns(moves, excluded.has(f) ? strictRules(rules) : rules, OFFSET)
            detected.push(...extendThroughGate(runs, moves, placeDefs))
          }))
        }

        const { checks, linked, superseded } = reconcileDay({ date, nowIso, plan, logged, detected, reporting, utcOffset: OFFSET, rules, places: placeDefs, excluded })

        // ── One run, one entry ───────────────────────────────────────────
        // Tie runs people logged without a plan link to their planned trip, then remove
        // the system's own copies of them (only ones nobody has touched).
        if (!dry) {
          for (const l of linked) {
            const { error } = await db.from('op_allocations').update({ plan_trip_id: l.plan_trip_id }).eq('id', l.allocation_id)
            if (error) throw new Error(`Linking a logged run: ${error.message}`)
          }
          if (superseded.length) {
            const { error } = await db.from('op_allocations').delete().in('id', superseded).eq('source', 'auto')
            if (error) throw new Error(`Removing a repeated auto-logged run: ${error.message}`)
          }
        }

        // ── Auto-log runs nobody logged within 3 hours ───────────────────
        //  • planned, its own bus ran it            → logged against the plan
        //  • planned, another bus ran it (swap)     → logged against the plan, with that bus
        //  • not planned, and no plan it replaced   → logged as an unplanned run
        // Passengers = the bus's seats until a person enters the real count. A run a
        // person removed is never added again (its check row remembers it).
        let autoLogged = 0
        for (const c of checks) {
          if (!c.detected || !c.due || dry) continue
          const planned = c.kind === 'plan' && (c.status === 'ran_not_logged' || c.status === 'other_bus')
          const unplanned = c.kind === 'geotab' && c.status === 'unplanned_run'
          if (!planned && !unplanned) continue
          const old = prev.get(c.id)
          if (old?.status === 'auto_logged' || old?.status === 'dismissed') {
            // Already auto-logged once and the run is gone: a person removed it.
            if (unplanned) { c.status = 'dismissed'; c.note = old.status === 'dismissed' ? old.note : 'Its auto-logged run was removed, so it is not added again' }
            else c.note += ' — its auto-logged run was removed, so it is not added again'
            continue
          }
          const d = c.detected
          const p = planned ? planRows.find((t) => t.id === c.plan_trip_id)! : null
          const busName = c.status === 'other_bus' || !p ? d.fleet : p.fleet_no
          const veh = vehByFleet.get(canonFleet(busName))
          const time = siteHM(d.depart, OFFSET)
          const fromName = shownName(d.from, placeDefs), toName = shownName(d.to, placeDefs)
          const seen = `left ${fromName} ${time}, ${stopsText(d.stops, OFFSET)}reached ${toName} ${siteHM(d.arrive, OFFSET)}`
          const id = p ? `AL-auto-${p.id}` : `AL-auto-${date}-${canonFleet(d.fleet)}-${time.replace(':', '')}`
          const notes = p
            ? (c.status === 'other_bus'
              ? `Auto-logged: ${veh?.fleet_no ?? d.fleet} ran it instead of ${p.fleet_no} (${seen}). Not logged within 3 h.`
              : `Auto-logged: Geotab saw it ${seen}. Not logged within 3 h.`)
            : `Auto-logged: unplanned move seen by Geotab (${d.rule_name}), ${seen}. Not logged within 3 h.`
          const { error } = await db.from('op_allocations').upsert({
            id, branch, date, trip_type: p?.trip_type ?? d.trip_type,
            driver_name: p && c.status !== 'other_bus' ? p.driver_name ?? '' : '',
            fleet_no: veh?.fleet_no ?? busName, reg_no: veh?.reg_plate || (p && c.status !== 'other_bus' ? p.reg_no : '') || '',
            route_id: '', location: p ? `${p.from_location} → ${p.to_location}` : `${fromName} → ${toName}`,
            // A planned run keeps its planned time; when the bus actually moved is kept beside it.
            departure_time: p?.departure_time || time, moved_time: time,
            passengers: veh?.capacity ?? null, planned_km: 0, plan_trip_id: p?.id ?? null, source: 'auto', notes,
            created_by: SYSTEM, created_at: nowIso, updated_by: SYSTEM, updated_at: nowIso,
          }, { onConflict: 'id', ignoreDuplicates: true })
          if (error) { c.note += ` — auto-log failed: ${error.message}`; continue }
          c.status = 'auto_logged'; c.allocation_id = id; c.note = notes; autoLogged++
        }

        // ── Save the verdicts ────────────────────────────────────────────
        const rows = checks.map((c: Check) => {
          const old = prev.get(c.id)
          const keepDismissed = old?.status === 'dismissed' && c.status === 'unplanned_run'
          return {
            id: c.id, branch, date, kind: c.kind, plan_trip_id: c.plan_trip_id, allocation_id: c.allocation_id, fleet_no: c.fleet_no,
            trip_type: c.trip_type, planned_time: c.planned_time, route: c.route,
            status: keepDismissed ? 'dismissed' : c.status, note: keepDismissed ? old!.note : c.note,
            detected: c.detected, rule_id: c.rule_id, checked_at: nowIso,
            created_by: old?.created_by || SYSTEM, created_at: old?.created_at || nowIso,
            updated_by: keepDismissed ? old!.updated_by : SYSTEM, updated_at: keepDismissed ? old!.updated_at : nowIso,
          }
        })
        if (rows.length && !dry) {
          const { error } = await db.from('geo_trip_checks').upsert(rows, { onConflict: 'id' })
          if (error) throw new Error(`Saving checks: ${error.message}`)
        }
        // Keep a Geotab-only run's row once it was auto-logged or dismissed: it is the
        // memory that stops a removed auto-logged run being added back.
        const stale = [...prev.values()].filter((o) => !rows.some((r) => r.id === o.id)
          && !(o.kind === 'geotab' && (o.status === 'auto_logged' || o.status === 'dismissed'))).map((o) => o.id as string)
        if (stale.length && !dry) await db.from('geo_trip_checks').delete().in('id', stale)

        const tally: Record<string, number> = {}
        for (const r of rows) tally[r.status] = (tally[r.status] ?? 0) + 1
        summary.push({
          branch, date, buses: todo.length, reporting: reporting.size, runs: detected.length, autoLogged, linked: linked.length, duplicatesRemoved: superseded.length, tally,
          ...(dry ? {
            dry: true, linkedRuns: linked, superseded,
            detected: detected.map((d) => `${siteHM(d.depart, OFFSET)} ${d.fleet} ${d.trip_type} ${d.from} → ${(d.stops ?? []).map((s) => `(${s.place} ${siteHM(s.arrive, OFFSET)}) `).join('')}${d.to} [${d.rule_name}]`).sort(),
            plan: rows.filter((r) => r.kind === 'plan').map((r) => `${r.planned_time} ${r.fleet_no} ${r.trip_type} ${r.route}: ${r.status}`).sort(),
          } : {}),
        })
      }
    }
    return json({ ok: true, checked_at: nowIso, geotab_calls: geotab.calls, summary })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
})
