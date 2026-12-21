/**
 * Trip verification — did each bus actually make the runs it was planned for,
 * and do the runs people logged match what Geotab saw?
 *
 * Pure TypeScript with no imports, so the SAME code runs in:
 *   - the geotab-verify Edge Function (Deno, phase 2),
 *   - scripts/geotab-dryrun.ts (Node 22, run by hand against live Geotab),
 *   - tripCheck.test.ts (offline tests with made-up GPS).
 *
 * The path logic is geotab-lab's (src/rules.ts), which operations signed off
 * against real days: a bus's GPS track becomes a list of VISITS to named places,
 * consecutive visits become MOVEMENTS, and a movement is a run when one of the
 * business rules says so. It is read from the GPS path, never from Geotab's trip
 * list: buses don't switch off at the gate, so the trip list misses most runs.
 */

// ── Inputs ──────────────────────────────────────────────────────────────────
export interface Pt { x: number; y: number } // x = longitude, y = latitude
export interface GeotabZone { name: string; points: Pt[] }
/** One of our own surveyed areas (geo_areas): a polygon, or a circle in metres. */
export interface Area { name: string; points?: { lat: number; lng: number }[]; lat?: number | null; lng?: number | null; radius?: number | null }
/** A Workstation place and the zones/areas that mean it (geo_places). */
export interface PlaceDef {
  place: string; kind: string; zones: string[]; drop_off_zones?: string[]; pick_up_zones?: string[]
  /** The Workstation location names that mean this place ("Musele Junction (Kisasa)" → Kisasa). The first is shown on logged runs. */
  aliases?: string[]
  /** geotab-lab endpointFor: the place only counts for these buses; for any other it is a point on the road and is ignored. */
  only_for?: string[]
  /** geotab-lab projects: the place is ignored for these buses (e.g. Enterprise buses drive through Pineapple). */
  not_for?: string[]
}
export type TripType = 'pickup' | 'knockoff'
/** A business rule (geo_trip_rules). */
export interface Rule {
  id: string; name: string; trip_type: TripType
  from_place: string; from_areas: string[]
  to_places: string[]; to_areas: string[]
  window_from: string; window_to: string // site time HH:MM, end-exclusive, may wrap midnight
  active: boolean
}
export interface GpsPt { dateTime: string; latitude: number; longitude: number; speed?: number }

/** A planned Daily Plan trip. */
export interface PlanTrip { id: string; fleet_no: string; trip_type: TripType; from_location: string; to_location: string; departure_time: string; driver_name?: string }
/** A run someone logged in Bus Allocation. plan_trip_id = the plan it fulfils, if linked. */
export interface LoggedRun { id: string; fleet_no: string; trip_type: TripType; location: string; departure_time: string; plan_trip_id?: string
  /** The system logged it (a person may have corrected it since). */
  auto?: boolean
  /** The system logged it and nobody has touched it: it gives way to a person's log of the same run. */
  untouched?: boolean }

// ── Outputs ─────────────────────────────────────────────────────────────────
export interface Visit { place: string; enter: string; leave: string; stopped: boolean; areas: string[] }
/** A place a run called at on the way (dropping off or collecting) before going on. */
export interface Stop { place: string; arrive: string; leave: string }
export interface Movement { fleet: string; depart: string; arrive: string; from: string; to: string; fromAreas: string[]; toAreas: string[]; stops?: Stop[] }
export interface DetectedRun extends Movement { trip_type: TripType; rule_id: string; rule_name: string }

export type CheckStatus =
  | 'confirmed'        // logged, and Geotab saw the run ("Verified")
  | 'auto_logged'      // planned, ran, nobody logged it in time, so the system logged it
  | 'ran_not_logged'   // Geotab saw the run, nobody logged it in time
  | 'logged_not_seen'  // logged, but Geotab saw no such run
  | 'not_run'          // planned, not logged, and Geotab saw nothing
  | 'other_bus'        // the planned bus didn't run it, but another bus did
  | 'unplanned_run'    // Geotab saw a run that matches no plan and no log
  | 'no_tracker'       // the bus sent no GPS, so nothing can be said
  | 'no_rule'          // no Geotab rule covers this kind of trip at this time yet, so it can't be checked
  | 'pending'          // still inside the time people have to log it (detected is set if it already ran)
  | 'same_trip'        // planned twice: the bus made one run, credited to the other planned trip
  | 'dismissed'        // an unplanned run someone marked "not a trip" (kept by the server job)
export interface Check {
  id: string
  kind: 'plan' | 'logged' | 'geotab'
  plan_trip_id: string
  allocation_id: string
  fleet_no: string
  trip_type: TripType | ''
  planned_time: string
  route: string
  status: CheckStatus
  detected: DetectedRun | null
  rule_id: string
  note: string
  /** The 3-hour window for people to log it has passed (the server may auto-log it). */
  due: boolean
}

// ── Geometry (from geotab-lab src/geofences.ts) ─────────────────────────────
export function metresBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000, r = Math.PI / 180
  const dLat = (bLat - aLat) * r, dLng = (bLng - aLng) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}
export function inPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j]
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

// ── Places ──────────────────────────────────────────────────────────────────
export interface Scope {
  map: Map<string, string> // zone/area name → place
  areas: Area[]            // our surveyed areas that belong to a place (checked first)
  watched: GeotabZone[]    // Geotab zones that belong to a place, SMALLEST first
  only: Map<string, Set<string>> // place → the only buses (canonFleet) it counts for
  not: Map<string, Set<string>>  // place → buses it never counts for
}
/** Does this place count for this bus? */
export const placeCountsFor = (scope: Scope, place: string, fleet: string) => {
  if (!fleet) return true
  const f = canonFleet(fleet)
  const only = scope.only.get(place)
  if (only && only.size && !only.has(f)) return false
  return !scope.not.get(place)?.has(f)
}

/**
 * Everything place-lookup needs, built once. Zones nest (the gate's knock-off
 * area sits inside the half-kilometre boom-gate zone), so the smallest is tested
 * first — otherwise a precise area would lose to the big one it sits in.
 */
export function buildScope(places: PlaceDef[], zones: GeotabZone[], areas: Area[]): Scope {
  const map = new Map<string, string>()
  for (const p of places) for (const z of p.zones ?? []) if (!map.has(z)) map.set(z, p.place)
  const size = (pts: Pt[]) => {
    const la = pts.map((q) => q.y), lo = pts.map((q) => q.x)
    return (Math.max(...la) - Math.min(...la)) * (Math.max(...lo) - Math.min(...lo))
  }
  const watched = zones.filter((z) => map.has(z.name) && (z.points?.length ?? 0) > 2).sort((a, b) => size(a.points) - size(b.points))
  const only = new Map<string, Set<string>>(), not = new Map<string, Set<string>>()
  for (const p of places) {
    if (p.only_for?.length) only.set(p.place, new Set(p.only_for.map(canonFleet)))
    if (p.not_for?.length) not.set(p.place, new Set(p.not_for.map(canonFleet)))
  }
  return { map, areas: areas.filter((a) => map.has(a.name)), watched, only, not }
}

/** The place, and the precise area within it, that a point falls in. */
export function placeAt(p: Pt, scope: Scope): { place: string; area: string } | null {
  for (const a of scope.areas) {
    const place = scope.map.get(a.name)!
    if (a.points && a.points.length > 2 && inPolygon(p, a.points.map((q) => ({ x: q.lng, y: q.lat })))) return { place, area: a.name }
    if (a.lat != null && a.lng != null && a.radius != null && metresBetween(p.y, p.x, a.lat, a.lng) <= a.radius) return { place, area: a.name }
  }
  for (const z of scope.watched) if (inPolygon(p, z.points)) return { place: scope.map.get(z.name)!, area: z.name }
  return null
}

// ── Track → visits → movements (from geotab-lab src/rules.ts) ───────────────
export function visitsOf(points: GpsPt[], scope: Scope, mergeGapMinutes = 10, fleet = ''): Visit[] {
  const raw: Visit[] = []
  let cur: Visit | null = null
  const sorted = [...points].sort((a, b) => a.dateTime.localeCompare(b.dateTime))
  for (const pt of sorted) {
    const at = placeAt({ x: pt.longitude, y: pt.latitude }, scope)
    // A place that doesn't count for this bus is just road (geotab-lab endpointFor / projects).
    const hit = at && placeCountsFor(scope, at.place, fleet) ? at : null
    if (hit && cur && cur.place === hit.place) {
      cur.leave = pt.dateTime
      if (!cur.areas.includes(hit.area)) cur.areas.push(hit.area)
      if ((pt.speed ?? 0) === 0) cur.stopped = true
    } else {
      if (cur) raw.push(cur)
      cur = hit ? { place: hit.place, enter: pt.dateTime, leave: pt.dateTime, stopped: (pt.speed ?? 0) === 0, areas: [hit.area] } : null
    }
  }
  if (cur) raw.push(cur)
  // A bus weaving along a polygon edge crosses out and back: that is one visit.
  const merged: Visit[] = []
  for (const v of raw) {
    const last = merged[merged.length - 1]
    const gap = last ? (Date.parse(v.enter) - Date.parse(last.leave)) / 60000 : Infinity
    if (last && last.place === v.place && gap <= mergeGapMinutes) {
      last.leave = v.leave
      last.stopped = last.stopped || v.stopped
      for (const a of v.areas) if (!last.areas.includes(a)) last.areas.push(a)
    } else merged.push(v)
  }
  return merged
}

export function movementsOf(fleet: string, visits: Visit[]): Movement[] {
  const out: Movement[] = []
  for (let i = 1; i < visits.length; i++) {
    const a = visits[i - 1], b = visits[i]
    if (a.place === b.place) continue
    out.push({ fleet, depart: a.leave, arrive: b.enter, from: a.place, to: b.place, fromAreas: a.areas, toAreas: b.areas })
  }
  return out
}

/**
 * Places a bus calls at on its way to (or from) somewhere else. The Pineapple shuttle
 * (INZ 139) sets people down at the Kalumbila Housing stop, then carries on: gate →
 * Housing → Pineapple is ONE run to Pineapple with a stop, not a run to Housing.
 */
export const STOP_OVERS: { via: string; end: string }[] = [{ via: 'Kalumbila Housing', end: 'Pineapple' }]
const STOP_OVER_MAX = 20 // minutes: standing longer than this ends the run there

export function joinStopOvers(moves: Movement[]): Movement[] {
  const out: Movement[] = []
  for (const m of moves) {
    const last = out[out.length - 1]
    const wait = last ? (Date.parse(m.depart) - Date.parse(last.arrive)) / 60000 : Infinity
    // Same bus, one leg straight after the other through the stop, in either direction; not a loop back.
    const via = last && last.fleet === m.fleet && last.to === m.from && last.from !== m.to && wait >= 0 && wait <= STOP_OVER_MAX
      && STOP_OVERS.some((s) => s.via === m.from && (s.end === m.to || s.end === last.from))
    if (via) out[out.length - 1] = { ...last, to: m.to, arrive: m.arrive, toAreas: m.toAreas, stops: [...(last.stops ?? []), { place: m.from, arrive: last.arrive, leave: m.depart }] }
    else out.push(m)
  }
  return out
}

// ── Site time ───────────────────────────────────────────────────────────────
const toMin = (hm: string) => { const [h, m] = (hm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0) }
/** Minutes past midnight, site time, for a UTC timestamp. */
export const siteMinutes = (iso: string, utcOffset = 2) => { const d = new Date(Date.parse(iso) + utcOffset * 3600_000); return d.getUTCHours() * 60 + d.getUTCMinutes() }
/** The site calendar date (yyyy-mm-dd) of a UTC timestamp. */
export const siteDate = (iso: string, utcOffset = 2) => new Date(Date.parse(iso) + utcOffset * 3600_000).toISOString().slice(0, 10)
export const siteHM = (iso: string, utcOffset = 2) => { const m = siteMinutes(iso, utcOffset); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` }
/** Start-inclusive, end-exclusive; a window like 22:00–02:00 wraps midnight. */
export function inWindow(min: number, from: string, to: string): boolean {
  const a = toMin(from), b = toMin(to)
  return a <= b ? min >= a && min < b : min >= a || min < b
}

// ── Rules ───────────────────────────────────────────────────────────────────
const overlaps = (a: string[], b: string[]) => a.some((x) => b.includes(x))

/** The movements that one of the active rules calls a run. First matching rule wins. */
export function detectRuns(movements: Movement[], rules: Rule[], utcOffset = 2): DetectedRun[] {
  const active = rules.filter((r) => r.active)
  const out: DetectedRun[] = []
  for (const m of movements) {
    const min = siteMinutes(m.depart, utcOffset)
    const rule = active.find((r) =>
      r.from_place === m.from && r.to_places.includes(m.to) && inWindow(min, r.window_from, r.window_to)
      && (!r.from_areas?.length || overlaps(r.from_areas, m.fromAreas))
      && (!r.to_areas?.length || overlaps(r.to_areas, m.toAreas)))
    if (rule) out.push({ ...m, trip_type: rule.trip_type, rule_id: rule.id, rule_name: rule.name })
  }
  return out
}

/** Rules strict enough for a bus that is normally on other work (an excluded bus):
 *  only runs that start in a gate collection area or end in a gate drop-off area. */
export const strictRules = (rules: Rule[]) => rules.filter((r) => (r.from_areas?.length ?? 0) > 0 || (r.to_areas?.length ?? 0) > 0)

/**
 * Enterprise buses carry employees on past the gate to the mine (or quarry). A
 * pickup that reaches the gate and goes straight on to another place of work is
 * shown as reaching that place; a knock-off from the gate that came straight from
 * one is shown as leaving it. Times stay the gate times, so a run keeps its id.
 */
export function extendThroughGate(runs: DetectedRun[], movements: Movement[], places: PlaceDef[] = [], maxGapMinutes = 45): DetectedRun[] {
  const work = new Set(places.filter((p) => p.kind === 'work').map((p) => p.place))
  const gap = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60000
  return runs.map((r) => {
    if (r.trip_type === 'pickup') {
      const on = movements.find((m) => m.fleet === r.fleet && m.from === r.to && work.has(m.to) && m.to !== r.to && gap(r.arrive, m.depart) >= 0 && gap(r.arrive, m.depart) <= maxGapMinutes)
      return on ? { ...r, to: on.to, arrive: on.arrive } : r
    }
    const came = movements.find((m) => m.fleet === r.fleet && m.to === r.from && work.has(m.from) && m.from !== r.from && gap(m.arrive, r.depart) >= 0 && gap(m.arrive, r.depart) <= maxGapMinutes)
    return came ? { ...r, from: came.from } : r
  })
}

// ── Fleet numbers ───────────────────────────────────────────────────────────
/**
 * Geotab calls a bus "TRIBS INZ067 TPT INZU" or "INZ226"; the Workstation says
 * "INZ 067" / "INZ 226". Compare on INZ + the number without leading zeros
 * (geotab-lab lost INZ067 entirely once by comparing raw strings).
 */
export function canonFleet(name: string): string {
  const m = (name || '').toUpperCase().match(/INZ\s*0*(\d+)/)
  return m ? `INZ${Number(m[1])}` : (name || '').toUpperCase().replace(/\s+/g, '')
}

// ── Verification ────────────────────────────────────────────────────────────
export interface VerifyInput {
  date: string                 // the plan date, yyyy-mm-dd
  nowIso: string               // when the check runs
  plan: PlanTrip[]
  logged: LoggedRun[]
  detected: DetectedRun[]      // runs found from Geotab for this date
  reporting: Set<string>       // canonFleet of buses that sent GPS in the window
  graceHours?: number          // time people have to log a run (default 3)
  toleranceMinutes?: number    // how far a run may be from the planned time (default 90)
  swapToleranceMinutes?: number // tighter, for crediting a run to a different bus (default 45)
  utcOffset?: number
  /** The rules used to find runs. When given, a trip no active rule could detect
   *  (wrong type, or outside every rule's time window) is 'no_rule', not 'not_run'. */
  rules?: Rule[]
  /** Places with their Workstation names, so "Musele Junction (Kisasa)" in the plan matches a run to Kisasa. */
  places?: PlaceDef[]
  /** Buses normally on other work (OMEGA, Solwezi…). Their runs only count when they
   *  stand in for a planned trip or are in the plan themselves; otherwise they're ignored. */
  excluded?: Set<string>
}

/** lowercase Workstation location or place name → the place names (lowercase) it can mean. */
export function aliasMap(places: PlaceDef[] = []): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>()
  const add = (k: string, v: string) => { const key = k.trim().toLowerCase(); if (!key) return; const s = m.get(key) ?? new Set<string>(); s.add(v.trim().toLowerCase()); m.set(key, s) }
  for (const p of places) { add(p.place, p.place); for (const a of p.aliases ?? []) add(a, p.place) }
  return m
}
/** The Workstation name to show for a place (its first alias), e.g. "Enterprise Mine" → "Enterprise". */
export const shownName = (place: string, places: PlaceDef[] = []) => places.find((p) => p.place === place)?.aliases?.[0] || place

/** Which township a trip serves: where a pickup starts, where a knock-off ends. */
const townOf = (type: TripType | '', from: string, to: string) => (type === 'pickup' ? from : to).trim().toLowerCase()
const splitRoute = (loc: string) => (loc || '').split('→').map((s) => s.trim())
/** The township of a logged run. Uploaded sheets may give just the one place. */
const townOfLog = (l: LoggedRun) => { const [a = '', b = ''] = splitRoute(l.location); return b ? townOf(l.trip_type, a, b) : a.toLowerCase() }

/** How near (minutes) an unlinked log must be to a planned time, or to the time Geotab saw the bus leave, to be that trip. */
const LOG_NEAR_PLAN = 60, LOG_NEAR_RUN = 30
/** Two planned trips by one bus and driver, same route, this close (minutes) can't both be run: no bus gets there and back. */
const SAME_TRIP = 30

export interface DayResult {
  checks: Check[]
  /** Logged runs that turned out to be a planned trip logged without its link (Add run, Add many, Upload). */
  linked: { allocation_id: string; plan_trip_id: string }[]
  /** Untouched auto-logged runs that repeat a run already logged: safe to remove. */
  superseded: string[]
}

/** "stopped at Kalumbila Housing 16:37, " for a run that called somewhere on the way. */
export const stopsText = (stops: Stop[] | undefined, utcOffset = 2) => (stops ?? []).map((s) => `stopped at ${s.place} ${siteHM(s.arrive, utcOffset)}, `).join('')

export const verifyDay = (input: VerifyInput): Check[] => reconcileDay(input).checks

export function reconcileDay(input: VerifyInput): DayResult {
  const { date, plan, logged, detected, reporting } = input
  const grace = (input.graceHours ?? 3) * 60
  const tol = input.toleranceMinutes ?? 90
  const swapTol = input.swapToleranceMinutes ?? 45
  const off = input.utcOffset ?? 2
  const nowMin = siteDate(input.nowIso, off) > date ? Infinity : siteDate(input.nowIso, off) < date ? -Infinity : siteMinutes(input.nowIso, off)
  const runs = detected.filter((r) => siteDate(r.depart, off) === date).map((r) => ({ r, min: siteMinutes(r.depart, off), claimed: false }))
  const out: Check[] = []
  const aliases = aliasMap(input.places)
  const meaning = (town: string) => aliases.get(town) ?? new Set([town])
  /** A plan/log town (Workstation name) and a detected town (place name) are the same place. */
  const sameTown = (planTown: string, detTown: string) => !planTown || meaning(planTown).has(detTown)
  // Could any active rule have detected this trip? (type matches, time inside a window ± tolerance)
  const inWin = (m: number, from: string, to: string) => {
    const a = toMin(from) - tol, b = toMin(to) + tol
    const x = ((m % 1440) + 1440) % 1440
    return toMin(from) <= toMin(to)
      ? x >= a && x < b || x + 1440 >= a && x + 1440 < b || x - 1440 >= a && x - 1440 < b
      : x >= a || x < b // wraps midnight
  }
  const checkable = (type: string, hm: string, town = '') => !input.rules || input.rules.some((r) => r.active && r.trip_type === type
    && (!hm || inWin(toMin(hm), r.window_from, r.window_to))
    && (!town || !input.places || [...meaning(town)].some((t) => (type === 'pickup' ? [r.from_place] : r.to_places).some((x) => x.toLowerCase() === t))))

  const nearest = (pred: (x: typeof runs[number]) => boolean, at: number, within = tol) =>
    runs.filter((x) => !x.claimed && pred(x) && Math.abs(x.min - at) <= within).sort((a, b) => Math.abs(a.min - at) - Math.abs(b.min - at))[0]

  const planIds = new Set(plan.map((p) => p.id))
  const superseded = new Set<string>()
  const linked = new Map<string, string>() // allocation id → plan trip id, worked out here
  const loggedFor = new Map<string, LoggedRun>()
  const loose: LoggedRun[] = [] // logged runs with no (living) plan link
  for (const l of logged) {
    if (!l.plan_trip_id || !planIds.has(l.plan_trip_id)) { loose.push(l); continue }
    const first = loggedFor.get(l.plan_trip_id)
    if (!first) loggedFor.set(l.plan_trip_id, l)
    else if (l.untouched) superseded.add(l.id)
    else if (first.untouched) { superseded.add(first.id); loggedFor.set(l.plan_trip_id, l) }
  }

  // Planned trips, earliest first so each claims its own run before a later one can.
  const planSorted = [...plan].sort((a, b) => (a.departure_time || '').localeCompare(b.departure_time || ''))
  // Pass 1: the bus that should have run it — the one logged, else the one planned
  // (a log can record a swap made on the day).
  const own = new Map<string, typeof runs[number] | undefined>()
  for (const p of planSorted) {
    const at = toMin(p.departure_time)
    const town = townOf(p.trip_type, p.from_location, p.to_location)
    const bus = canonFleet(loggedFor.get(p.id)?.fleet_no || p.fleet_no)
    const hit = nearest((x) => canonFleet(x.r.fleet) === bus && x.r.trip_type === p.trip_type && sameTown(town, townOf(x.r.trip_type, x.r.from, x.r.to)), at)
    if (hit) hit.claimed = true
    own.set(p.id, hit)
  }
  // People also log planned trips through Add run, Add many or Upload, which carry no
  // link to the plan. Without this, the plan looks unlogged, so the job logs the run
  // AGAIN and the person's own entry is left "not seen by Geotab". Pair each loose log
  // with its planned trip: same bus, type and township, close to the planned time or to
  // when Geotab saw the bus leave. Closest pairs first; a person's log beats an untouched
  // auto-logged one, which is then superseded.
  const adopt = (ran: Map<string, typeof runs[number] | undefined>, onlySeen: boolean) => {
    const pairs: { l: LoggedRun; p: PlanTrip; cost: number }[] = []
    for (const l of loose) {
      if (linked.has(l.id) || !l.departure_time) continue
      const t = toMin(l.departure_time), town = townOfLog(l)
      for (const p of planSorted) {
        if (p.trip_type !== l.trip_type) continue
        const run = ran.get(p.id)
        const bus = onlySeen ? run?.r.fleet ?? '' : loggedFor.get(p.id)?.fleet_no || p.fleet_no
        if (!bus || canonFleet(bus) !== canonFleet(l.fleet_no)) continue
        const pt = townOf(p.trip_type, p.from_location, p.to_location)
        if (town && pt && ![...meaning(town)].some((x) => meaning(pt).has(x))) continue
        const offRun = run ? Math.abs(run.min - t) : Infinity
        const offPlan = onlySeen || !p.departure_time ? Infinity : Math.abs(toMin(p.departure_time) - t)
        if (offRun <= LOG_NEAR_RUN || offPlan <= LOG_NEAR_PLAN) pairs.push({ l, p, cost: Math.min(offRun, offPlan) })
      }
    }
    pairs.sort((a, b) => Number(!!a.l.untouched) - Number(!!b.l.untouched) || a.cost - b.cost)
    for (const { l, p } of pairs) {
      const has = loggedFor.get(p.id)
      if (linked.has(l.id) || (has && (!has.untouched || l.untouched))) continue
      if (has) superseded.add(has.id)
      loggedFor.set(p.id, l); linked.set(l.id, p.id)
    }
  }
  adopt(own, false)

  // The same trip planned twice (INZ 220 to Kisasa at 17:30 and again at 17:50, same
  // driver, one departure at 18:03): the run goes to the nearer time and the other is
  // marked as the same trip. Two departures seen = two real trips, left alone.
  const sameAs = new Map<string, PlanTrip>()
  for (let i = 0; i < planSorted.length; i++) for (let j = i + 1; j < planSorted.length; j++) {
    const a = planSorted[i], b = planSorted[j]
    if (!a.departure_time || !b.departure_time || toMin(b.departure_time) - toMin(a.departure_time) > SAME_TRIP) continue
    if (a.trip_type !== b.trip_type || !a.fleet_no || canonFleet(a.fleet_no) !== canonFleet(b.fleet_no)) continue
    if (a.driver_name && b.driver_name && a.driver_name.trim().toLowerCase() !== b.driver_name.trim().toLowerCase()) continue
    const ta = townOf(a.trip_type, a.from_location, a.to_location), tb = townOf(b.trip_type, b.from_location, b.to_location)
    if (![...meaning(ta)].some((x) => meaning(tb).has(x))) continue
    const ra = own.get(a.id), rb = own.get(b.id)
    if (!!ra === !!rb || sameAs.has(a.id) || sameAs.has(b.id)) continue
    // Until the later one is well past its time, it may still be a second run.
    if (nowMin < toMin(b.departure_time) + swapTol) continue
    const run = (ra ?? rb)!
    const keep = Math.abs(toMin(a.departure_time) - run.min) <= Math.abs(toMin(b.departure_time) - run.min) ? a : b
    const drop = keep === a ? b : a
    own.set(keep.id, run); own.set(drop.id, undefined); sameAs.set(drop.id, keep)
    const la = loggedFor.get(drop.id)
    if (la?.untouched) { // the system's log belongs with the trip that is kept
      loggedFor.delete(drop.id)
      if (loggedFor.has(keep.id)) superseded.add(la.id); else { loggedFor.set(keep.id, la); linked.set(la.id, keep.id) }
    }
  }

  // Pass 2: an unlogged planned trip its bus didn't run — did another bus run that
  // route close to the planned time? Not for logged trips (the log names the bus),
  // and not when the planned bus sent no GPS — it may have run with a dead
  // tracker, so crediting another bus would be a guess.
  const swap = new Map<string, typeof runs[number] | undefined>()
  for (const p of planSorted) {
    if (own.get(p.id) || sameAs.has(p.id) || loggedFor.has(p.id) || !reporting.has(canonFleet(p.fleet_no))) continue
    const at = toMin(p.departure_time)
    const town = townOf(p.trip_type, p.from_location, p.to_location)
    const hit = nearest((x) => x.r.trip_type === p.trip_type && sameTown(town, townOf(x.r.trip_type, x.r.from, x.r.to)), at, swapTol)
    if (hit) { hit.claimed = true; swap.set(p.id, hit) }
  }
  // The other bus's run may itself have been logged by hand: then that log is this trip.
  adopt(swap, true)
  for (const id of linked.values()) if (swap.get(id)) { own.set(id, swap.get(id)); swap.delete(id) }

  for (const p of planSorted) {
    const at = toMin(p.departure_time)
    const due = nowMin >= at + grace
    const log = loggedFor.get(p.id)
    const ran = own.get(p.id)
    const other = swap.get(p.id)
    const silent = !reporting.has(canonFleet(log?.fleet_no || p.fleet_no))
    let status: CheckStatus
    let note = ''
    const seen = (x: typeof runs[number]) => `left ${x.r.from} ${siteHM(x.r.depart, off)}, ${stopsText(x.r.stops, off)}reached ${x.r.to} ${siteHM(x.r.arrive, off)}`
    const twin = sameAs.get(p.id)
    if (twin) {
      status = 'same_trip'
      note = `the same trip as the ${twin.departure_time} one: ${p.fleet_no} made one run, not two`
    } else if (ran) {
      status = log ? (log.auto ? 'auto_logged' : 'confirmed') : due ? 'ran_not_logged' : 'pending'
      note = seen(ran) + (!log && due ? ` — not logged within ${grace / 60} h` : '')
    } else if (other) {
      status = 'other_bus'
      note = `${other.r.fleet} ran it instead (${seen(other)})`
    } else if (!checkable(p.trip_type, p.departure_time, townOf(p.trip_type, p.from_location, p.to_location))) {
      status = 'no_rule'
      note = `no Geotab rule covers ${p.trip_type === 'pickup' ? 'pickups' : 'knock-offs'} at ${p.departure_time || 'this time'} yet`
    } else if (log && nowMin < Math.max(at, toMin(log.departure_time)) + swapTol) {
      // Logged ahead of time, or only just: Geotab can't have the whole run yet.
      status = 'pending'
      note = 'logged; waiting for Geotab to see the run'
    } else if (log) {
      status = silent ? 'no_tracker' : 'logged_not_seen'
      note = silent ? `${p.fleet_no} sent no GPS, so the logged run can't be confirmed` : `logged, but Geotab saw no matching run within ${tol} min of ${p.departure_time}`
    } else if (!due) {
      status = 'pending'
    } else {
      status = silent ? 'no_tracker' : 'not_run'
      note = silent ? `${p.fleet_no} sent no GPS` : 'not logged, and Geotab saw no matching run'
    }
    const hit = ran ?? other
    out.push({
      id: `${date}|plan|${p.id}`, kind: 'plan', plan_trip_id: p.id, allocation_id: log?.id ?? '',
      fleet_no: p.fleet_no, trip_type: p.trip_type, planned_time: p.departure_time, route: `${p.from_location} → ${p.to_location}`,
      status, detected: hit ? hit.r : null, rule_id: hit?.r.rule_id ?? '', note, due,
    })
  }

  // Logged runs with no plan: check them against what's left. People's logs claim first,
  // so an untouched auto-logged copy of the same run is the one that gives way.
  for (const l of [...loose].sort((a, b) => Number(!!a.untouched) - Number(!!b.untouched))) {
    if (linked.has(l.id)) continue
    const town = townOfLog(l)
    if (l.untouched) {
      const t = toMin(l.departure_time)
      const same = (x: typeof runs[number]) => canonFleet(x.r.fleet) === canonFleet(l.fleet_no) && x.r.trip_type === l.trip_type && Math.abs(x.min - t) <= 2
      if (runs.some((x) => x.claimed && same(x)) && !runs.some((x) => !x.claimed && same(x))) { superseded.add(l.id); continue }
    }
    const at = toMin(l.departure_time)
    const hit = nearest((x) => canonFleet(x.r.fleet) === canonFleet(l.fleet_no) && x.r.trip_type === l.trip_type && sameTown(town, townOf(x.r.trip_type, x.r.from, x.r.to)), at)
    if (hit) hit.claimed = true
    const silent = !reporting.has(canonFleet(l.fleet_no))
    out.push({
      id: `${date}|logged|${l.id}`, kind: 'logged', plan_trip_id: '', allocation_id: l.id,
      fleet_no: l.fleet_no, trip_type: l.trip_type, planned_time: l.departure_time, route: l.location,
      status: hit ? (l.auto ? 'auto_logged' : 'confirmed') : !checkable(l.trip_type, l.departure_time, town) ? 'no_rule' : silent ? 'no_tracker' : 'logged_not_seen', detected: hit ? hit.r : null, rule_id: hit?.r.rule_id ?? '', due: true,
      note: hit ? `left ${hit.r.from} ${siteHM(hit.r.depart, off)}, ${stopsText(hit.r.stops, off)}reached ${hit.r.to} ${siteHM(hit.r.arrive, off)} (unplanned run)` : !checkable(l.trip_type, l.departure_time, town) ? 'no Geotab rule covers this trip yet' : silent ? `${l.fleet_no} sent no GPS` : 'logged, but Geotab saw no matching run',
    })
  }

  // Whatever Geotab saw that nothing claimed — except an excluded bus's own work.
  const plannedBuses = new Set(plan.map((p) => canonFleet(p.fleet_no)))
  for (const x of runs) {
    if (x.claimed) continue
    const f = canonFleet(x.r.fleet)
    if (input.excluded?.has(f) && !plannedBuses.has(f)) continue
    out.push({
      id: `${date}|geotab|${canonFleet(x.r.fleet)}|${x.r.depart}`, kind: 'geotab', plan_trip_id: '', allocation_id: '',
      fleet_no: x.r.fleet, trip_type: x.r.trip_type, planned_time: siteHM(x.r.depart, off), route: `${x.r.from} → ${x.r.to}`,
      status: 'unplanned_run', detected: x.r, rule_id: x.r.rule_id, note: `${x.r.rule_name}: not in the plan and not logged`,
      due: nowMin >= x.min + grace,
    })
  }
  return { checks: out, linked: [...linked].map(([allocation_id, plan_trip_id]) => ({ allocation_id, plan_trip_id })), superseded: [...superseded] }
}

export const STATUS_LABEL: Record<CheckStatus, string> = {
  confirmed: 'Verified',
  auto_logged: 'Auto-logged',
  ran_not_logged: 'Ran, not logged',
  logged_not_seen: 'Not seen by Geotab',
  not_run: 'Not run',
  other_bus: 'Ran by another bus',
  unplanned_run: 'Unplanned run (not logged)',
  no_tracker: 'No GPS',
  no_rule: 'No rule yet',
  pending: 'Waiting',
  same_trip: 'Same trip twice',
  dismissed: 'Not a trip',
}
