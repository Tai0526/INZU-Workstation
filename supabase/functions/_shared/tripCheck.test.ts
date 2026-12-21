// Offline tests for the trip verifier — made-up geometry and GPS, no Geotab.
// Run from the repo root:   node --test supabase/functions/_shared/tripCheck.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildScope, visitsOf, movementsOf, detectRuns, verifyDay, canonFleet, inWindow, extendThroughGate, strictRules, reconcileDay, joinStopOvers,
  type GeotabZone, type Area, type PlaceDef, type Rule, type GpsPt, type PlanTrip, type LoggedRun,
} from './tripCheck.ts'

// A box of ±d degrees around a point, as a Geotab zone polygon.
const box = (name: string, lat: number, lng: number, d: number): GeotabZone => ({
  name, points: [{ x: lng - d, y: lat - d }, { x: lng + d, y: lat - d }, { x: lng + d, y: lat + d }, { x: lng - d, y: lat + d }],
})
const GATE = { lat: -12.2535, lng: 25.4217 }
const KISASA = { lat: -12.30, lng: 25.30 }
const LUMWANA = { lat: -12.20, lng: 25.60 }

const zones: GeotabZone[] = [
  box('TRIDENT BOOM GATE AREA', GATE.lat, GATE.lng, 0.003),           // big gate zone
  box('(KNOCK OFF) START OFF POINT PAID TRIP AREA', GATE.lat, GATE.lng, 0.0003), // small, inside it
  box('CHISASA AREA', KISASA.lat, KISASA.lng, 0.01),
  box('LUMWANA EAST', LUMWANA.lat, LUMWANA.lng, 0.01),
]
const areas: Area[] = []
const places: PlaceDef[] = [
  { place: 'Main Mine Gate', kind: 'work', zones: ['(KNOCK OFF) START OFF POINT PAID TRIP AREA', 'TRIDENT BOOM GATE AREA'] },
  { place: 'Kisasa', kind: 'residential', zones: ['CHISASA AREA'] },
  { place: 'Lumwana East', kind: 'residential', zones: ['LUMWANA EAST'] },
]
const rules: Rule[] = [{
  id: 'R1', name: 'Morning knock-off', trip_type: 'knockoff', from_place: 'Main Mine Gate',
  from_areas: ['(KNOCK OFF) START OFF POINT PAID TRIP AREA'], to_places: ['Kisasa', 'Lumwana East', 'Pineapple'], to_areas: [],
  window_from: '06:00', window_to: '08:45', active: true,
}]
const scope = buildScope(places, zones, areas)

// Site time 2026-12-21 hh:mm (UTC+2) as a UTC ISO string.
const at = (hm: string) => { const [h, m] = hm.split(':').map(Number); return new Date(Date.UTC(2026, 11, 21, h - 2, m)).toISOString() }
// A straight drive from A to B, one point a minute, after waiting at A.
function drive(fromHM: string, wait: number, travel: number, a: { lat: number; lng: number }, b: { lat: number; lng: number }): GpsPt[] {
  const pts: GpsPt[] = []
  const [h, m] = fromHM.split(':').map(Number)
  const t0 = h * 60 + m
  const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
  for (let i = 0; i <= wait; i++) pts.push({ dateTime: at(hm(t0 + i)), latitude: a.lat, longitude: a.lng, speed: 0 })
  for (let i = 1; i <= travel; i++) {
    const f = i / travel
    pts.push({ dateTime: at(hm(t0 + wait + i)), latitude: a.lat + (b.lat - a.lat) * f, longitude: a.lng + (b.lng - a.lng) * f, speed: 60 })
  }
  for (let i = 1; i <= 5; i++) pts.push({ dateTime: at(hm(t0 + wait + travel + i)), latitude: b.lat, longitude: b.lng, speed: 0 })
  return pts
}
const runsOf = (fleet: string, pts: GpsPt[]) => detectRuns(movementsOf(fleet, visitsOf(pts, scope)), rules)

test('a knock-off from the gate to Kisasa in the window is detected', () => {
  const runs = runsOf('INZ 226', drive('06:30', 10, 30, GATE, KISASA))
  assert.equal(runs.length, 1)
  assert.equal(runs[0].trip_type, 'knockoff')
  assert.equal(runs[0].from, 'Main Mine Gate')
  assert.equal(runs[0].to, 'Kisasa')
  assert.equal(runs[0].rule_id, 'R1')
})

test('the smaller knock-off area wins over the big gate zone it sits in', () => {
  const v = visitsOf(drive('06:30', 10, 30, GATE, KISASA), scope)
  assert.ok(v[0].areas.includes('(KNOCK OFF) START OFF POINT PAID TRIP AREA'))
})

test('leaving outside the rule window is not a run', () => {
  assert.equal(runsOf('INZ 226', drive('05:00', 10, 30, GATE, KISASA)).length, 0) // leaves 05:10
  assert.equal(runsOf('INZ 226', drive('08:40', 10, 30, GATE, KISASA)).length, 0) // leaves 08:50
})

test('leaving the gate without being in the knock-off area is not a run', () => {
  const edge = { lat: GATE.lat + 0.002, lng: GATE.lng } // inside the big zone only
  assert.equal(runsOf('INZ 226', drive('06:30', 10, 30, edge, KISASA)).length, 0)
})

test('windows are end-exclusive and can wrap midnight', () => {
  assert.equal(inWindow(8 * 60 + 45, '06:00', '08:45'), false)
  assert.equal(inWindow(6 * 60, '06:00', '08:45'), true)
  assert.equal(inWindow(23 * 60 + 30, '22:00', '02:00'), true)
  assert.equal(inWindow(60, '22:00', '02:00'), true)
  assert.equal(inWindow(3 * 60, '22:00', '02:00'), false)
})

test('fleet numbers compare across Geotab and Workstation spellings', () => {
  assert.equal(canonFleet('TRIBS INZ067 TPT INZU'), canonFleet('INZ 067'))
  assert.equal(canonFleet('INZ226'), canonFleet('INZ 226'))
  assert.notEqual(canonFleet('INZ 226'), canonFleet('INZ 26'))
})

// ── Verification ────────────────────────────────────────────────────────────
const plan: PlanTrip[] = [
  { id: 'P1', fleet_no: 'INZ 226', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Kisasa', departure_time: '06:40' },
  { id: 'P2', fleet_no: 'INZ 220', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Lumwana East', departure_time: '06:30' },
  { id: 'P3', fleet_no: 'INZ 131', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Kisasa', departure_time: '07:00' },
  { id: 'P4', fleet_no: 'INZ 120', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Lumwana East', departure_time: '07:30' },
  { id: 'P5', fleet_no: 'INZ 300', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Kisasa', departure_time: '08:00' },
]
const detected = [
  ...runsOf('INZ 226', drive('06:30', 10, 30, GATE, KISASA)),   // P1 ran (leaves 06:40)
  ...runsOf('INZ 220', drive('06:20', 12, 30, GATE, LUMWANA)),  // P2 ran (leaves 06:32)
  ...runsOf('INZ 230', drive('07:30', 5, 30, GATE, LUMWANA)),   // P4's route, but by INZ 230
  ...runsOf('INZ 222', drive('08:15', 5, 30, GATE, KISASA)),    // nobody planned this
]
const logged: LoggedRun[] = [
  { id: 'A1', fleet_no: 'INZ 226', trip_type: 'knockoff', location: 'Main Mine Gate → Kisasa', departure_time: '06:45', plan_trip_id: 'P1' },
  { id: 'A3', fleet_no: 'INZ 131', trip_type: 'knockoff', location: 'Main Mine Gate → Kisasa', departure_time: '07:00', plan_trip_id: 'P3' },
]
const reporting = new Set(['INZ226', 'INZ220', 'INZ131', 'INZ120', 'INZ230', 'INZ222'].map(canonFleet)) // INZ 300 silent

function check(nowHM: string) {
  const out = verifyDay({ date: '2026-12-21', nowIso: at(nowHM), plan, logged, detected, reporting })
  return Object.fromEntries(out.map((c) => [c.plan_trip_id || c.id, c]))
}

test('a planned, logged run that Geotab saw is confirmed', () => {
  assert.equal(check('12:00').P1.status, 'confirmed')
})

test('a run Geotab saw but nobody logged is flagged only after 3 hours', () => {
  assert.equal(check('08:00').P2.status, 'pending')        // 06:30 + 3 h not reached
  const late = check('10:00').P2
  assert.equal(late.status, 'ran_not_logged')
  assert.match(late.note, /not logged within 3 h/)
})

test('a logged run Geotab never saw is flagged', () => {
  assert.equal(check('12:00').P3.status, 'logged_not_seen')
})

test('another bus running the planned route is spotted as a swap', () => {
  const c = check('12:00').P4
  assert.equal(c.status, 'other_bus')
  assert.equal(c.detected?.fleet, 'INZ 230')
})

test('a bus that sent no GPS is "no tracker", not "not run"', () => {
  assert.equal(check('12:00').P5.status, 'no_tracker')
})

test('a run nobody planned or logged is listed as unplanned', () => {
  const extra = verifyDay({ date: '2026-12-21', nowIso: at('12:00'), plan, logged, detected, reporting }).filter((c) => c.kind === 'geotab')
  assert.equal(extra.length, 1)
  assert.equal(extra[0].status, 'unplanned_run')
  assert.equal(extra[0].fleet_no, 'INZ 222')
})

test('checking again gives the same ids (rows update, never duplicate)', () => {
  const a = verifyDay({ date: '2026-12-21', nowIso: at('12:00'), plan, logged, detected, reporting }).map((c) => c.id)
  const b = verifyDay({ date: '2026-12-21', nowIso: at('13:00'), plan, logged, detected, reporting }).map((c) => c.id)
  assert.deepEqual(a, b)
})

test('a planned run the system logged itself is "auto-logged", not "verified"', () => {
  const plan = [{ id: 'A1', fleet_no: 'INZ 226', trip_type: 'knockoff' as const, from_location: 'Main Mine Gate', to_location: 'Kisasa', departure_time: '07:00' }]
  const logged = [{ id: 'AL-auto-A1', fleet_no: 'INZ 226', trip_type: 'knockoff' as const, location: 'Main Mine Gate → Kisasa', departure_time: '07:05', plan_trip_id: 'A1', auto: true }]
  const detected = [{ fleet: 'INZ 226', depart: '2026-12-19T05:05:00Z', arrive: '2026-12-19T05:40:00Z', from: 'Main Mine Gate', to: 'Kisasa', fromAreas: [], toAreas: [], trip_type: 'knockoff' as const, rule_id: 'R', rule_name: 'Morning knock-off' }]
  const [c] = verifyDay({ date: '2026-12-19', nowIso: '2026-12-19T12:00:00Z', plan, logged, detected, reporting: new Set(['INZ226']) })
  assert.equal(c.status, 'auto_logged')
})

test('an unplanned run is due for auto-logging only 3 hours after it left', () => {
  const detected = [{ fleet: 'INZ 230', depart: '2026-12-19T05:41:00Z', arrive: '2026-12-19T06:15:00Z', from: 'Main Mine Gate', to: 'Kisasa', fromAreas: [], toAreas: [], trip_type: 'knockoff' as const, rule_id: 'R', rule_name: 'Morning knock-off' }]
  const at = (iso: string) => verifyDay({ date: '2026-12-19', nowIso: iso, plan: [], logged: [], detected, reporting: new Set(['INZ230']) })[0]
  assert.equal(at('2026-12-19T08:00:00Z').due, false) // 10:00 site, left 07:41
  assert.equal(at('2026-12-19T08:45:00Z').due, true)  // 10:45 site
  const logged = [{ id: 'AL-auto-x', fleet_no: 'INZ 230', trip_type: 'knockoff' as const, location: 'Main Mine Gate → Kisasa', departure_time: '07:41', auto: true }]
  const [c] = verifyDay({ date: '2026-12-19', nowIso: '2026-12-19T12:00:00Z', plan: [], logged, detected, reporting: new Set(['INZ230']) })
  assert.equal(c.kind, 'logged'); assert.equal(c.status, 'auto_logged')
})

test('a trip no rule can detect is "no rule yet", never "not run"', () => {
  const extra: PlanTrip[] = [
    { id: 'Q1', fleet_no: 'INZ 120', trip_type: 'pickup', from_location: 'Kisasa', to_location: 'Main Mine Gate', departure_time: '07:00' }, // no pickup rule
    { id: 'Q2', fleet_no: 'INZ 120', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Kisasa', departure_time: '17:00' }, // outside the window
    { id: 'Q3', fleet_no: 'INZ 120', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Kisasa', departure_time: '09:30' }, // window + tolerance: still checked
  ]
  const out = Object.fromEntries(verifyDay({ date: '2026-12-21', nowIso: at('23:59'), plan: [...plan, ...extra], logged, detected, reporting, rules }).map((c) => [c.plan_trip_id || c.id, c]))
  assert.equal(out.Q1.status, 'no_rule')
  assert.equal(out.Q2.status, 'no_rule')
  assert.equal(out.Q3.status, 'not_run')
  assert.equal(out.P3.status, 'logged_not_seen') // in the window: still judged
})

test('a place that only counts for one bus is road for every other bus (geotab-lab endpointFor)', () => {
  const HOUSING = { lat: -12.28, lng: 25.34 } // on the road between Kisasa and the gate
  const zs = [...zones, box('Housing Bus - Pick Up Point', HOUSING.lat, HOUSING.lng, 0.005)]
  const ps: PlaceDef[] = [...places, { place: 'Kalumbila Housing', kind: 'residential', zones: ['Housing Bus - Pick Up Point'], only_for: ['INZ139'] }]
  const sc = buildScope(ps, zs, areas)
  // Gate → (through Housing) → Kisasa, one point a minute.
  const pts: GpsPt[] = []
  const t0 = Date.parse(at('06:30'))
  const path = [GATE, GATE, GATE, HOUSING, HOUSING, KISASA, KISASA]
  path.forEach((p, i) => pts.push({ dateTime: new Date(t0 + i * 10 * 60000).toISOString(), latitude: p.lat, longitude: p.lng, speed: 10 }))
  const other = movementsOf('INZ 226', visitsOf(pts, sc, 10, 'INZ 226')).map((m) => `${m.from}>${m.to}`)
  const own = movementsOf('INZ 139', visitsOf(pts, sc, 10, 'INZ 139')).map((m) => `${m.from}>${m.to}`)
  assert.deepEqual(other, ['Main Mine Gate>Kisasa'])
  assert.deepEqual(own, ['Main Mine Gate>Kalumbila Housing', 'Kalumbila Housing>Kisasa'])
})

test('a Workstation name like "Musele Junction (Kisasa)" matches a run Geotab saw to Kisasa', () => {
  const ps: PlaceDef[] = [...places.map((p) => (p.place === 'Kisasa' ? { ...p, aliases: ['Kisasa', 'Musele Junction (Kisasa)'] } : p))]
  const pl: PlanTrip[] = [{ id: 'M1', fleet_no: 'INZ 226', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Musele Junction (Kisasa)', departure_time: '06:40' }]
  const lg: LoggedRun[] = [{ id: 'B1', fleet_no: 'INZ 226', trip_type: 'knockoff', location: 'Main Mine Gate → Musele Junction (Kisasa)', departure_time: '06:45', plan_trip_id: 'M1' }]
  const out = verifyDay({ date: '2026-12-21', nowIso: at('12:00'), plan: pl, logged: lg, detected, reporting, rules, places: ps })
  assert.equal(out.find((c) => c.plan_trip_id === 'M1')!.status, 'confirmed')
  // A place no rule serves is "no rule yet", even inside the window.
  const nsh: PlanTrip[] = [{ id: 'N1', fleet_no: 'INZ 131', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Nshinengeni', departure_time: '07:00' }]
  const out2 = verifyDay({ date: '2026-12-21', nowIso: at('23:00'), plan: nsh, logged: [], detected, reporting, rules, places: ps })
  assert.equal(out2[0].status, 'no_rule')
})

test('an excluded bus counts only when it stands in for a planned trip', () => {
  // INZ 300 is planned 08:00 Gate → Kisasa but silent; INZ 130 (OMEGA) runs it instead.
  const pl: PlanTrip[] = [{ id: 'X1', fleet_no: 'INZ 120', trip_type: 'knockoff', from_location: 'Main Mine Gate', to_location: 'Kisasa', departure_time: '08:00' }]
  const omega = runsOf('INZ 130', drive('07:55', 5, 30, GATE, KISASA))   // covers X1
  const omega2 = runsOf('INZ 130', drive('06:00', 5, 30, GATE, LUMWANA)) // its own work: ignored
  const rep = new Set([...reporting, 'INZ130'])
  const out = verifyDay({ date: '2026-12-21', nowIso: at('23:00'), plan: pl, logged: [], detected: [...omega, ...omega2], reporting: rep, excluded: new Set(['INZ130']) })
  assert.equal(out.find((c) => c.plan_trip_id === 'X1')!.status, 'other_bus')
  assert.equal(out.filter((c) => c.kind === 'geotab').length, 0)
  // Strict rules keep only the gate-area ones.
  assert.ok(strictRules(rules).every((r) => r.from_areas.length || r.to_areas.length))
})

test('an Enterprise pickup that goes on past the gate shows it reached Enterprise', () => {
  const mv = [
    { fleet: 'INZ 121', depart: at('05:00'), arrive: at('05:30'), from: 'Kisasa', to: 'Main Mine Gate', fromAreas: [], toAreas: [] },
    { fleet: 'INZ 121', depart: at('05:40'), arrive: at('06:20'), from: 'Main Mine Gate', to: 'Enterprise Mine', fromAreas: [], toAreas: [] },
    { fleet: 'INZ 121', depart: at('17:00'), arrive: at('17:40'), from: 'Enterprise Mine', to: 'Main Mine Gate', fromAreas: [], toAreas: [] },
    { fleet: 'INZ 121', depart: at('17:50'), arrive: at('18:20'), from: 'Main Mine Gate', to: 'Kisasa', fromAreas: [], toAreas: [] },
  ]
  const runs = [
    { ...mv[0], trip_type: 'pickup' as const, rule_id: 'P', rule_name: 'p' },
    { ...mv[3], trip_type: 'knockoff' as const, rule_id: 'K', rule_name: 'k' },
  ]
  const ps: PlaceDef[] = [...places, { place: 'Enterprise Mine', kind: 'work', zones: [] }]
  const [pu, ko] = extendThroughGate(runs, mv, ps)
  assert.equal(pu.to, 'Enterprise Mine'); assert.equal(pu.depart, at('05:00')); assert.equal(pu.arrive, at('06:20'))
  assert.equal(ko.from, 'Enterprise Mine'); assert.equal(ko.depart, at('17:50')) // keeps its gate time (and id)
})

// ── One run, one entry (people log through Add run / Add many / Upload with no plan link) ──
const KO = 'knockoff' as const
const trip = (id: string, fleet_no: string, departure_time: string, to = 'Pineapple', from = 'Main Mine Gate'): PlanTrip => ({ id, fleet_no, trip_type: KO, from_location: from, to_location: to, departure_time })
const seen = (fleet: string, hm: string, to = 'Pineapple') => ({ fleet, depart: at(hm), arrive: at('20:00'), from: 'Main Mine Gate', to, fromAreas: [], toAreas: [], trip_type: KO, rule_id: 'R', rule_name: 'Knock-off' })
const byHand = (id: string, fleet_no: string, departure_time: string, to = 'Pineapple', plan_trip_id = ''): LoggedRun => ({ id, fleet_no, trip_type: KO, location: `Main Mine Gate → ${to}`, departure_time, plan_trip_id })
const byJob = (id: string, fleet_no: string, departure_time: string, plan_trip_id = '', to = 'Pineapple'): LoggedRun => ({ ...byHand(id, fleet_no, departure_time, to, plan_trip_id), auto: true, untouched: true })
const day = (plan: PlanTrip[], logged: LoggedRun[], detected: ReturnType<typeof seen>[], places?: PlaceDef[]) =>
  reconcileDay({ date: '2026-12-21', nowIso: at('14:00'), plan, logged, detected, places, reporting: new Set(detected.map((d) => canonFleet(d.fleet))) })

test('a planned run logged by hand without its link is Verified, not auto-logged again', () => {
  const d = day([trip('P', 'INZ 120', '08:30')], [byHand('M', 'INZ 120', '08:28')], [seen('INZ 120', '08:29')])
  assert.deepEqual(d.checks.map((c) => [c.kind, c.status, c.allocation_id]), [['plan', 'confirmed', 'M']])
  assert.deepEqual(d.linked, [{ allocation_id: 'M', plan_trip_id: 'P' }])
})

test("a person's log replaces the untouched auto-logged copy of the same planned run", () => {
  const d = day([trip('P', 'INZ 120', '08:30')], [byHand('M', 'INZ 120', '08:28'), byJob('AL', 'INZ 120', '08:30', 'P')], [seen('INZ 120', '08:29')])
  assert.deepEqual(d.superseded, ['AL'])
  assert.deepEqual(d.checks.map((c) => [c.status, c.allocation_id]), [['confirmed', 'M']])
})

test('an auto-logged run a person has corrected is never removed', () => {
  const d = day([trip('P', 'INZ 120', '08:30')], [byHand('M', 'INZ 120', '08:28'), { ...byJob('AL', 'INZ 120', '08:30', 'P'), untouched: false }], [seen('INZ 120', '08:29')])
  assert.deepEqual(d.superseded, []); assert.deepEqual(d.linked, [])
})

test('two trips by one bus each pair with their own planned trip', () => {
  const d = day([trip('P1', 'INZ 135', '06:10'), trip('P2', 'INZ 135', '07:10')], [byHand('B', 'INZ 135', '07:18'), byHand('A', 'INZ 135', '06:10')], [seen('INZ 135', '06:11'), seen('INZ 135', '07:17')])
  assert.deepEqual(d.checks.map((c) => [c.plan_trip_id, c.allocation_id, c.status]), [['P1', 'A', 'confirmed'], ['P2', 'B', 'confirmed']])
})

test('an early run logged at the time it really left still finds its planned trip', () => {
  const places: PlaceDef[] = [{ place: 'Enterprise Resettlement', kind: 'residential', zones: [], aliases: ['Resettlement', 'Resettlement-Housing'] }]
  const d = day([trip('P', 'INZ 121', '07:30', 'Resettlement-Housing', 'Enterprise')], [byHand('M', 'INZ 121', '06:50', 'Resettlement')], [seen('INZ 121', '06:53', 'Enterprise Resettlement')], places)
  assert.deepEqual(d.checks.map((c) => [c.status, c.allocation_id]), [['confirmed', 'M']])
})

test('a different town, type or far-off time stays an unplanned run', () => {
  const far = day([trip('P', 'INZ 120', '08:30')], [byHand('M', 'INZ 120', '06:30'), byHand('K', 'INZ 120', '08:30', 'Kisasa')], [seen('INZ 120', '08:29')])
  assert.deepEqual(far.linked, [])
})

test('an unplanned run logged by the system and then by a person keeps only the person\'s', () => {
  const d = day([], [byJob('AL', 'INZ 132', '12:35'), byHand('M', 'INZ 132', '12:30')], [seen('INZ 132', '12:35')])
  assert.deepEqual(d.superseded, ['AL'])
  assert.deepEqual(d.checks.map((c) => [c.status, c.allocation_id]), [['confirmed', 'M']])
})

test('a run auto-logged as unplanned, then again against a plan added later, keeps the planned one', () => {
  const d = day([trip('P', 'INZ 139', '06:10')], [byJob('U', 'INZ 139', '06:11'), byJob('AL', 'INZ 139', '06:10', 'P')], [seen('INZ 139', '06:11')])
  assert.deepEqual(d.superseded, ['U'])
  // …and when only the unplanned one exists, it becomes the planned run instead of being logged twice.
  const e = day([trip('P', 'INZ 139', '06:10')], [byJob('U', 'INZ 139', '06:11')], [seen('INZ 139', '06:11')])
  assert.deepEqual(e.linked, [{ allocation_id: 'U', plan_trip_id: 'P' }]); assert.deepEqual(e.superseded, [])
})

test('a swap logged by hand for the bus that really ran it is that planned trip', () => {
  const d = reconcileDay({ date: '2026-12-21', nowIso: at('14:00'), plan: [trip('P', 'INZ 226', '08:00')], logged: [byHand('M', 'INZ 122', '08:14')], detected: [seen('INZ 122', '08:14')], reporting: new Set(['INZ226', 'INZ122']) })
  assert.deepEqual(d.checks.map((c) => [c.kind, c.status, c.allocation_id]), [['plan', 'confirmed', 'M']])
})

test('two real unplanned runs by one bus are both kept', () => {
  const d = day([], [byJob('A', 'INZ 120', '06:30'), byJob('B', 'INZ 120', '08:20')], [seen('INZ 120', '06:30'), seen('INZ 120', '08:20')])
  assert.deepEqual(d.superseded, []); assert.equal(d.checks.length, 2)
})

test('a trip logged before it is due waits for Geotab instead of "not seen"', () => {
  const at2 = (hm: string) => reconcileDay({ date: '2026-12-21', nowIso: at(hm), plan: [trip('P', 'INZ 122', '12:30')], logged: [byHand('M', 'INZ 122', '12:30', 'Pineapple', 'P')], detected: [], reporting: new Set(['INZ122']) }).checks[0].status
  assert.equal(at2('11:00'), 'pending'); assert.equal(at2('14:00'), 'logged_not_seen')
})

// ── A stop on the way (INZ 139: gate → Kalumbila Housing → Pineapple) ──
const leg = (from: string, to: string, depart: string, arrive: string) => ({ fleet: 'INZ 139', from, to, depart: at(depart), arrive: at(arrive), fromAreas: [from], toAreas: [to] })
test('gate → Housing → Pineapple is one run to Pineapple with a stop, both ways', () => {
  const [m, ...rest] = joinStopOvers([leg('Main Mine Gate', 'Kalumbila Housing', '16:32', '16:37'), leg('Kalumbila Housing', 'Pineapple', '16:39', '16:46')])
  assert.equal(rest.length, 0)
  assert.deepEqual([m.from, m.to, m.depart, m.arrive, m.toAreas], ['Main Mine Gate', 'Pineapple', at('16:32'), at('16:46'), ['Pineapple']])
  assert.deepEqual(m.stops, [{ place: 'Kalumbila Housing', arrive: at('16:37'), leave: at('16:39') }])
  const back = joinStopOvers([leg('Pineapple', 'Kalumbila Housing', '17:00', '17:05'), leg('Kalumbila Housing', 'Main Mine Gate', '17:07', '17:14')])
  assert.deepEqual(back.map((x) => [x.from, x.to]), [['Pineapple', 'Main Mine Gate']])
})
test('a long wait, a different end, or a loop back is not joined', () => {
  assert.equal(joinStopOvers([leg('Main Mine Gate', 'Kalumbila Housing', '16:32', '16:37'), leg('Kalumbila Housing', 'Pineapple', '17:30', '17:36')]).length, 2)
  assert.equal(joinStopOvers([leg('Main Mine Gate', 'Kalumbila Housing', '16:32', '16:37'), leg('Kalumbila Housing', 'Kisasa', '16:39', '17:10')]).length, 2)
  assert.equal(joinStopOvers([leg('Pineapple', 'Kalumbila Housing', '16:32', '16:37'), leg('Kalumbila Housing', 'Pineapple', '16:39', '16:45')]).length, 2)
})

// ── The same trip planned twice (INZ 220 to Kisasa, 17:30 and 17:50) ──
const twice = (nowHM: string, det: ReturnType<typeof seen>[], logged: LoggedRun[] = [], driver2 = 'Joseph') => reconcileDay({
  date: '2026-12-21', nowIso: at(nowHM), logged, detected: det, reporting: new Set(['INZ220']),
  plan: [{ ...trip('A', 'INZ 220', '17:30', 'Kisasa'), driver_name: 'Joseph' }, { ...trip('B', 'INZ 220', '17:50', 'Kisasa'), driver_name: driver2 }] })
const st2 = (r: ReturnType<typeof twice>) => r.checks.map((c) => [c.plan_trip_id, c.status])
test('one departure for a trip planned twice goes to the nearer time; the other is the same trip', () => {
  const logs = [byHand('L1', 'INZ 220', '18:09', 'Kisasa', 'A'), byHand('L2', 'INZ 220', '18:00', 'Kisasa', 'B')]
  assert.deepEqual(st2(twice('21:30', [seen('INZ 220', '18:03', 'Kisasa')], logs)), [['A', 'same_trip'], ['B', 'confirmed']])
  assert.deepEqual(twice('21:30', [seen('INZ 220', '18:03', 'Kisasa')], logs).superseded, [])
})
test('two departures, or two drivers, are two trips', () => {
  assert.ok(!st2(twice('21:30', [seen('INZ 220', '17:31', 'Kisasa'), seen('INZ 220', '18:03', 'Kisasa')])).some(([, s]) => s === 'same_trip'))
  assert.ok(!st2(twice('21:30', [seen('INZ 220', '18:03', 'Kisasa')], [], 'Albert')).some(([, s]) => s === 'same_trip'))
})
test('the second one is not called the same trip while it could still run', () => {
  assert.ok(!st2(twice('18:10', [seen('INZ 220', '17:33', 'Kisasa')])).some(([, s]) => s === 'same_trip'))
})
