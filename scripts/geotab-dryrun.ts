/**
 * Geotab trip check — DRY RUN. Reads Geotab, prints verdicts, writes nothing.
 *
 * It runs the exact checker the server job will run (supabase/functions/_shared
 * /tripCheck.ts) against one day, so the rules can be checked against what you
 * know really happened before the job is switched on.
 *
 *   1. In the Workstation: Operations → Trip Verification → pick the day →
 *      "Download day for dry run". Save the .json next to this script.
 *   2. Put your Geotab login in scripts/.env (copy scripts/.env.example).
 *      It is gitignored and only ever sent to Geotab.
 *   3. From the repo root:
 *        node --env-file=scripts/.env scripts/geotab-dryrun.ts scripts/<the file>.json
 *      Add --at 14:30 to check "as if it were 14:30 that day" (default: now).
 *
 * Geotab is only ever read: the client refuses any call that could change it.
 */
import { readFileSync } from 'node:fs'
import { GeotabClient, devicesByFleet, gpsOf, opDayWindow, zonesOf } from '../supabase/functions/_shared/geotab.ts'
import {
  buildScope, canonFleet, detectRuns, movementsOf, siteHM, verifyDay, visitsOf, STATUS_LABEL,
  type Area, type DetectedRun, type LoggedRun, type PlaceDef, type PlanTrip, type Rule,
} from '../supabase/functions/_shared/tripCheck.ts'

interface DayFile { format: 'inzu-trip-check-day'; date: string; branch: string; plan: PlanTrip[]; logged: LoggedRun[]; places: PlaceDef[]; areas: Area[]; rules: Rule[] }

const args = process.argv.slice(2)
const file = args.find((a) => a.endsWith('.json'))
if (!file) { console.error('Usage: node --env-file=scripts/.env scripts/geotab-dryrun.ts <day file>.json [--at HH:MM]'); process.exit(1) }
const atIdx = args.indexOf('--at')
const day = JSON.parse(readFileSync(file, 'utf8')) as DayFile
if (day.format !== 'inzu-trip-check-day') { console.error('That is not a day file from Trip Verification.'); process.exit(1) }

const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Missing ${k} in scripts/.env`); process.exit(1) } return v }
const client = new GeotabClient({ user: need('GEOTAB_USER'), password: need('GEOTAB_PASSWORD'), database: need('GEOTAB_DATABASE'), server: process.env.GEOTAB_SERVER })

const offset = 2
const nowIso = atIdx >= 0
  ? (() => { const [h, m] = args[atIdx + 1].split(':').map(Number); const [y, mo, d] = day.date.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, d, h - offset, m)).toISOString() })()
  : new Date().toISOString()

console.log(`\nTrip check (dry run) — ${day.branch}, ${day.date}, as at ${siteHM(nowIso)} site time`)
console.log(`${day.plan.length} planned trips, ${day.logged.length} logged runs, ${day.rules.filter((r) => r.active).length} active rules\n`)

await client.authenticate()
const [devices, zones] = await Promise.all([devicesByFleet(client), zonesOf(client)])
const scope = buildScope(day.places, zones, day.areas)
const missingZones = day.places.flatMap((p) => p.zones).filter((z) => !zones.some((g) => g.name === z) && !day.areas.some((a) => a.name === z))
if (missingZones.length) console.log(`Zones named in Places but not found in Geotab: ${[...new Set(missingZones)].join(', ')}\n`)

// Every bus that appears in the plan or the logs.
const fleetNames = new Map<string, string>() // canon → Workstation spelling
for (const t of [...day.plan, ...day.logged]) if (t.fleet_no) fleetNames.set(canonFleet(t.fleet_no), t.fleet_no)
const { fromIso, toIso } = opDayWindow(day.date, offset)
const reporting = new Set<string>()
const detected: DetectedRun[] = []
for (const [canon, name] of fleetNames) {
  const dev = devices.get(canon)
  if (!dev) { console.log(`  ${name}: no tracker found in Geotab`); continue }
  const pts = await gpsOf(client, dev.id, fromIso, toIso)
  if (pts.length > 1) reporting.add(canon)
  const runs = detectRuns(movementsOf(name, visitsOf(pts, scope)), day.rules, offset)
  detected.push(...runs)
  console.log(`  ${name.padEnd(8)} ${String(pts.length).padStart(6)} GPS points  ${runs.length} run(s)${runs.map((r) => `  [${siteHM(r.depart)} ${r.from} → ${r.to}]`).join('')}`)
}

const checks = verifyDay({ date: day.date, nowIso, plan: day.plan, logged: day.logged, detected, reporting })
const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n))
console.log(`\n${pad('Time', 6)} ${pad('Bus', 9)} ${pad('Type', 9)} ${pad('Route', 34)} ${pad('Verdict', 28)} Why`)
for (const c of checks.sort((a, b) => a.planned_time.localeCompare(b.planned_time))) {
  console.log(`${pad(c.planned_time || '—', 6)} ${pad(c.fleet_no, 9)} ${pad(c.trip_type, 9)} ${pad(c.route, 34)} ${pad(STATUS_LABEL[c.status], 28)} ${c.note}`)
}
const tally = checks.reduce<Record<string, number>>((m, c) => { m[c.status] = (m[c.status] ?? 0) + 1; return m }, {})
console.log(`\n${Object.entries(tally).map(([k, v]) => `${STATUS_LABEL[k as keyof typeof STATUS_LABEL]}: ${v}`).join(' · ')}`)
console.log(`${client.calls} Geotab calls. Nothing was written anywhere.\n`)
