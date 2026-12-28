// node --test frontend/tests/replay.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { clock, dayStart, legsOf, opDate, placeAt, positionAt, skipStandstill, type TrackPoint } from '../src/lib/tracking/replay.ts'

const MIN = 60_000
const p = (min: number, lat: number, kmh: number): TrackPoint => ({ t: min * MIN, lat, lng: 25, kmh })
// 0.01° of latitude ≈ 1.11 km
const day = [p(0, -12, 0), p(10, -12, 0), p(11, -12.01, 60), p(12, -12.02, 70), p(13, -12.03, 0), p(40, -12.03, 0), p(41, -12.04, 60), p(55, -12.1, 60), p(56, -12.11, 60)]

test('position moves smoothly between points', () => {
  const a = positionAt(day, 11.5 * MIN)!
  assert.ok(Math.abs(a.lat + 12.015) < 1e-9); assert.equal(a.kmh, 65); assert.equal(a.state, 'moving')
  assert.ok(Math.abs(a.heading - 180) < 1)
})
test('nothing before the first point; holds after the last', () => {
  assert.equal(positionAt(day, -1), null)
  assert.equal(positionAt(day, 90 * MIN)!.state, 'none')
  assert.equal(positionAt(day, 90 * MIN)!.lat, -12.11)
})
test('a long silence in one place is parked; ending elsewhere is lost signal', () => {
  assert.equal(positionAt(day, 30 * MIN)!.state, 'stopped')
  const lost = positionAt(day, 48 * MIN)!
  assert.equal(lost.state, 'lost'); assert.equal(lost.lat, -12.04)
})
test('the day splits into stops, drives and lost signal, without gaps', () => {
  const l = legsOf(day)
  assert.deepEqual(l.map((x) => x.kind), ['stop', 'drive', 'stop', 'drive', 'lost', 'drive'])
  for (let i = 1; i < l.length; i++) assert.equal(l[i].from, l[i - 1].to)
  assert.ok(Math.abs(l[1].km - 3.34) < 0.02); assert.equal(l[1].maxKmh, 70)
})
test('a short halt is not a stop', () => {
  assert.deepEqual(legsOf([p(0, -12, 60), p(1, -12.01, 0), p(2, -12.01, 0), p(3, -12.02, 60)]).map((x) => x.kind), ['drive'])
})
test('empty and single-point days', () => { assert.deepEqual(legsOf([]), []); assert.deepEqual(legsOf([day[0]]), []); assert.equal(positionAt([], 5), null) })
test('skipping stops waits for every bus to be standing', () => {
  const a = legsOf(day), b = legsOf([p(0, -13, 0), p(20, -13, 0), p(21, -13.01, 60), p(22, -13.02, 60)])
  assert.equal(skipStandstill([a], 20 * MIN), 40 * MIN)
  assert.equal(skipStandstill([a, b], 14 * MIN), 20 * MIN)
  assert.equal(skipStandstill([a], 12 * MIN), 12 * MIN)
  assert.equal(skipStandstill([a], 80 * MIN), 80 * MIN)
})
test('the smallest place wins', () => {
  const sq = (name: string, s: number) => ({ name, points: [{ lat: -s, lng: -s }, { lat: -s, lng: s }, { lat: s, lng: s }, { lat: s, lng: -s }] })
  assert.equal(placeAt([sq('big', 5), sq('small', 1)], { lat: 0.5, lng: 0.5 }), 'small')
  assert.equal(placeAt([sq('big', 5)], { lat: 9, lng: 0 }), '')
})
test('the operating day starts at 03:00 site time', () => {
  assert.equal(new Date(dayStart('2026-12-21')).toISOString(), '2026-12-21T01:00:00.000Z')
  assert.equal(opDate(Date.parse('2026-12-22T00:59:00Z')), '2026-12-21')
  assert.equal(opDate(Date.parse('2026-12-22T01:00:00Z')), '2026-12-22')
  assert.equal(clock(Date.parse('2026-12-21T15:30:05Z'), true), '17:30:05')
})
