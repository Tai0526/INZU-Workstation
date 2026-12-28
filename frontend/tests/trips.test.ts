// node --test frontend/tests/trips.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { dayStart, type TrackPlace, type TrackPoint } from '../src/lib/tracking/replay.ts'
import { infoFor, issuesOf, nameAt, speedingIn, tripsOf, type DayRecords, type TrackDay } from '../src/lib/tracking/trips.ts'

const D = '2026-12-21', T0 = dayStart(D), MIN = 60_000
const sq = (name: string, lat: number, kind?: string): TrackPlace => ({ name, kind, points: [{ lat: lat - 0.004, lng: 24.996 }, { lat: lat - 0.004, lng: 25.004 }, { lat: lat + 0.004, lng: 25.004 }, { lat: lat + 0.004, lng: 24.996 }] })
const zones = [sq('GATE', -12, 'work'), sq('TOWN', -12.2, 'residential'), sq('Workshop', -12.05, 'depot')]
// One point a minute; ~1.11 km a minute at 67 km/h.
function drive(pts: TrackPoint[], to: number, kmh = 67) {
  let { t, lat } = pts[pts.length - 1]
  while (Math.abs(to - lat) > 1e-6) { t += MIN; lat += Math.sign(to - lat) * Math.min(0.01, Math.abs(to - lat)); pts.push({ t, lat, lng: 25, kmh: Math.abs(to - lat) > 1e-6 ? kmh : 0 }) }
}
const wait = (pts: TrackPoint[], min: number) => { const p = pts[pts.length - 1]; pts.push({ ...p, t: p.t + min * MIN, kmh: 0 }) }
function sample() {
  const pts: TrackPoint[] = [{ t: T0, lat: -12.05, lng: 25, kmh: 0 }]
  wait(pts, 60); drive(pts, -12.2); wait(pts, 20) // 04:00 workshop → town
  const a = pts[pts.length - 1].t; drive(pts, -12); const b = pts[pts.length - 1].t // paid pickup
  wait(pts, 2); drive(pts, -12.05) // straight on to the workshop, no real stop at the gate
  wait(pts, 300)
  return { day: { date: D, points: pts, runs: [{ depart: a, arrive: b, type: 'pickup', rule: 'r' }] } as TrackDay, a, b }
}
const none: DayRecords = { logs: [], plans: [], masters: [], weekly: () => '' }

test('a day becomes unpaid, paid, unpaid, even with no long stop at the gate', () => {
  const { day } = sample(), { trips } = tripsOf(day, zones)
  assert.deepEqual(trips.map((t) => [t.paid, t.fromName, t.toName, t.what]), [[false, 'Workshop', 'TOWN', 'Workshop run'], [true, 'TOWN', 'GATE', 'Pickup'], [false, 'GATE', 'Workshop', 'Workshop run']])
  assert.ok(Math.abs(trips[1].km - 22.2) < 0.2)
})
test('GPS names: inside, near, none', () => {
  assert.equal(nameAt(zones, { lat: -12, lng: 25 }), 'GATE'); assert.equal(nameAt(zones, { lat: -12.01, lng: 25 }), 'Near GATE'); assert.equal(nameAt(zones, { lat: -12.12, lng: 25 }), '')
})
test('speeding: 82 and one-off jumps do not count; close bursts are one', () => {
  const p = (s: number, kmh: number) => ({ t: s * 1000, lat: -12.1, lng: 25, kmh })
  assert.equal(speedingIn([p(0, 82), p(10, 81), p(20, 82)], zones).length, 0)
  assert.equal(speedingIn([p(0, 70), p(10, 130), p(20, 70)], zones).length, 0)
  const s = speedingIn([p(0, 84), p(10, 96), p(20, 80), p(30, 85), p(130, 88), p(140, 89)], zones)
  assert.deepEqual(s.map((x) => [x.from, x.to, x.peak]), [[0, 30_000, 96], [130_000, 140_000, 89]])
})
test('driver: Bus Allocation, then Daily, Weekly, Master; unpaid takes the nearest', () => {
  const { day } = sample(), { trips } = tripsOf(day, zones)
  const r = (driver: string, time = '04:40', type = 'pickup') => ({ id: driver + time, type, time, driver, route: 'x' })
  const who = (x: Partial<DayRecords>) => { const i = infoFor(trips, { ...none, ...x }).info.get(trips[1].id)!.driver; return i && `${i.name}/${i.source}/${i.sure}` }
  assert.equal(who({ logs: [r('Ann')], plans: [r('Ben')] }), 'Ann/Bus Allocation/true')
  assert.equal(who({ logs: [r('')], plans: [r('Ben (demo)')] }), 'Ben/Daily Plan/false')
  assert.equal(who({ weekly: () => 'Cy', masters: [r('Di')] }), 'Cy/Weekly Plan/false')
  assert.equal(who({ masters: [r('Di')] }), 'Di/Master Plan/false')
  assert.equal(who({ logs: [r('Ann', '07:00')] }), null); assert.equal(who({ logs: [r('Ann', '04:40', 'knockoff')] }), null)
  const near = infoFor(trips, { ...none, logs: [r('Ann')] }).info.get(trips[2].id)!.driver!
  assert.equal(near.name, 'Ann'); assert.equal(near.sure, false)
})
test('records with no trip are reported once, and not before their time is well past', () => {
  const { day } = sample(), { trips, standing } = tripsOf(day, zones)
  const late = { id: 'a', type: 'knockoff', time: '08:00', driver: '', route: 'Gate to town' }
  const { info, unseen } = infoFor(trips, { ...none, logs: [late], plans: [{ ...late, id: 'b', time: '08:10' }] })
  assert.deepEqual(unseen.map((u) => u.id), ['a'])
  const kinds = (now: number) => issuesOf(day, trips, standing, info, unseen, now).map((i) => i.kind)
  assert.deepEqual(kinds(T0 + 24 * 60 * MIN), ['unseen', 'unrecorded'])
  assert.deepEqual(kinds(T0 + 5.5 * 60 * MIN), ['unrecorded'])
})
test('a long stop at no named place, and a drive to nowhere named, are worth checking', () => {
  const pts: TrackPoint[] = [{ t: T0, lat: -12.05, lng: 25, kmh: 0 }]
  wait(pts, 10); drive(pts, -12.12); wait(pts, 40); drive(pts, -12.2); wait(pts, 30)
  const day = { date: D, points: pts, runs: [] }, { trips, standing } = tripsOf(day, zones)
  assert.deepEqual(issuesOf(day, trips, standing, infoFor(trips, none).info, [], Infinity).map((i) => i.kind), ['unnamed'])
})
test('after midnight belongs to the same operating day', () => {
  const pts: TrackPoint[] = [{ t: T0 + 21.5 * 60 * MIN, lat: -12, lng: 25, kmh: 0 }]
  drive(pts, -12.2)
  const { trips } = tripsOf({ date: D, points: pts, runs: [{ depart: pts[0].t, arrive: pts[pts.length - 1].t, type: 'knockoff', rule: '' }] }, zones)
  const i = infoFor(trips, { ...none, logs: [{ id: 'x', type: 'knockoff', time: '23:55', driver: 'Eve', route: '' }] })
  assert.equal(i.info.get(trips[0].id)!.driver!.name, 'Eve')
})
test('no GPS that day', () => { assert.deepEqual(tripsOf({ date: D, points: [], runs: [] }, zones), { trips: [], standing: [] }) })
