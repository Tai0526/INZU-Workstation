import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Plus, Pencil, Trash2, Upload, Download, CheckCircle2, AlertTriangle, UploadCloud, FileText, FileType, Mail,
  Clock, Users, Bus, Check, Minus, ArrowRightLeft, Lock, Satellite, Bot, EyeOff,
  ChevronLeft, ChevronRight, ChevronDown, Search, X, Sunrise, Sun, Moon, AlarmClock,
} from 'lucide-react'
import { useAuth } from '@/auth/AuthContext'
import { ROLES, BRANCHES, type BranchCode } from '@/lib/roles'
import { canEdit } from '@/lib/permissions'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'
import SearchableSelect from '@/components/ui/SearchableSelect'
import { useVehicles } from '@/lib/fleet/store'
import { useDrivers } from '@/lib/drivers/store'
import { useAllocations, allocationsStore, useDailyPlan, useAllocPlanLinks, allocPlanLinks } from '@/lib/operations/store'
import { useTripChecks, dismissCheck, siteHM, type TripCheck } from '@/lib/geotab/store'
import StatusPill from '@/components/geotab/StatusPill'
import { type Allocation, type AllocationInput, type DailyPlanTrip, type TripType, TRIP_LABEL, DEFAULT_TO_LOCATION } from '@/lib/operations/types'
import { useLocations } from '@/lib/operations/locations'
import { downloadAllocTemplate, parseAllocations, exportAllocations, type AllocImportResult } from '@/lib/operations/excel'
import { exportReportWord, esc, type ReportInput } from '@/lib/reports/exporter'
import { downloadTablePdf, type PdfTable } from '@/lib/reports/pdfDoc'
import { useRecipients, recipientsStore, isValidEmail } from '@/lib/reports/recipients'

const inputCls = 'w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-navy outline-none focus:border-brand'
// Build <select> options, keeping a current value that's no longer in the list visible.
const withCurrent = (val: string, opts: string[]) => (val && !opts.includes(val) ? [val, ...opts] : opts)
// The site's calendar day (local time, not UTC — UTC is still "yesterday" until 02:00 CAT).
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const shiftDate = (iso: string, days: number) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10) }
const toMin = (hm: string) => { const [h, m] = (hm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0) }
const LATE_AFTER_MIN = 30 // a planned run this long past its time, not logged and not seen running, is "late"

// Time-of-day groups for the board.
const PERIODS = [
  { key: 'morning', label: 'Morning', hint: 'before 12:00', icon: Sunrise },
  { key: 'afternoon', label: 'Afternoon', hint: '12:00 – 17:00', icon: Sun },
  { key: 'evening', label: 'Evening & night', hint: 'after 17:00', icon: Moon },
  { key: 'none', label: 'No time set', hint: '', icon: Clock },
] as const
const periodOf = (hm: string) => (!hm ? 'none' : toMin(hm) < 12 * 60 ? 'morning' : toMin(hm) < 17 * 60 ? 'afternoon' : 'evening')

type Show = 'all' | 'attention' | 'tolog' | 'logged' | 'unplanned' | 'verified'
const SHOW_LABEL: Record<Show, string> = { all: 'All', attention: 'Needs attention', tolog: 'To log', logged: 'Logged', unplanned: 'Unplanned', verified: 'Verified' }
// One trip of the day on the board, whatever it is: a planned trip (logged or not),
// an unplanned logged run, or a run only Geotab saw.
type ItemBase = { key: string; time: string; type: TripType; text: string; attention: boolean; late: boolean; verified: boolean; group: 'tolog' | 'logged' | 'unplanned' }
type Item = ItemBase & (
  | { kind: 'plan'; trip: DailyPlanTrip; actual?: Allocation; check?: TripCheck }
  | { kind: 'run'; run: Allocation; check?: TripCheck }
  | { kind: 'geo'; check: TripCheck })

/** Excel / PDF / Word / Email behind one button. */
function ExportMenu({ items }: { items: { label: string; icon: ReactNode; onClick: () => void }[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div ref={ref} className="relative">
      <Button variant="secondary" onClick={() => setOpen((o) => !o)}><Download size={15} /> Export <ChevronDown size={14} className={open ? 'rotate-180 transition' : 'transition'} /></Button>
      {open && (
        <div className="absolute left-0 z-30 mt-1 w-48 sm:left-auto sm:right-0 overflow-hidden rounded-lg border border-black/10 bg-white py-1 shadow-lg">
          {items.map((it) => (
            <button key={it.label} onClick={() => { setOpen(false); it.onClick() }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-navy hover:bg-canvas">{it.icon} {it.label}</button>
          ))}
        </div>
      )}
    </div>
  )
}
const nowHM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
// Mine entry points — the fixed end of every run (the other end is a searchable place).
const GATES = [DEFAULT_TO_LOCATION, 'TWE']
const joinRoute = (from: string, to: string) => [from.trim(), to.trim()].filter(Boolean).join(' → ')
// Split a stored "From → To" route back into its two ends, for the PDF columns.
// Older single-place rows default the mine-gate end by trip type.
const splitRoute = (location: string, type: TripType): [string, string] => {
  const parts = (location || '').split('→').map((s) => s.trim()).filter(Boolean)
  if (parts.length >= 2) return [parts[0], parts[1]]
  const single = parts[0] || ''
  return type === 'pickup' ? [single, DEFAULT_TO_LOCATION] : [DEFAULT_TO_LOCATION, single]
}
// A run is "planned" when it fulfils a Daily Plan trip that still exists.
// `plannedIds` is the set of allocation ids that are linked to a live plan trip.
const isPlannedRun = (a: Allocation, plannedIds: Set<string>) => plannedIds.has(a.id)
// Quick-pick reasons offered when logging a run (free text is still allowed).
const RUN_REASONS = ['Breakdown', 'Tyre puncture', 'Delay', 'Traffic', 'No passengers', 'Late driver']
// "INZ 067", "INZ67", "inz-67" → INZ67, so Workstation and Geotab bus names compare.
const canonFleet = (s: string) => { const m = String(s || '').toUpperCase().match(/INZ\s*0*(\d+)/); return m ? `INZ${parseInt(m[1], 10)}` : String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '') }
const isAuto = (a?: Allocation) => a?.source === 'auto' || a?.source === 'auto_corrected'
type RunModalState = { open: boolean; editing: Allocation | null; prefill?: AllocationInput }

/** What Geotab saw, as "INZ 226 left Main Mine Gate 06:12:31, reached Kisasa 06:48:05". */
function seenLine(c: TripCheck) {
  const d = c.detected!
  return `${d.fleet} left ${d.from} ${siteHM(d.depart, true)}, reached ${d.to} ${siteHM(d.arrive, true)}`
}
/** The Geotab time beside a verdict; tap for the exact times. */
function GeotabTime({ check, open, onToggle }: { check?: TripCheck; open: boolean; onToggle: () => void }) {
  if (!check?.detected) return null
  return (
    <button onClick={onToggle} title={open ? 'Hide Geotab times' : 'Exact times from Geotab'}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${open ? 'border-navy bg-navy text-white' : 'border-black/10 bg-white text-navy hover:bg-canvas'}`}>
      <Satellite size={11} className={open ? '' : 'text-status-neutral'} /> GPS {siteHM(check.detected.depart)}
    </button>
  )
}
function GeotabDetail({ check }: { check?: TripCheck }) {
  if (!check) return null
  return (
    <div className="mt-1.5 rounded-lg bg-canvas px-2 py-1.5 text-[11px] text-status-neutral">
      {check.detected ? <>Geotab: <span className="font-medium text-navy">{seenLine(check)}</span></> : check.note}
      {check.detected && check.status !== 'confirmed' && check.note && <div>{check.note}</div>}
      <div className="mt-0.5 opacity-70">Checked {new Date(check.checked_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
    </div>
  )
}

// ── Reports (PDF + Word + email) — built from the actuals ─────────────────────
function allocReport(date: string, branchLabel: string, pickups: Allocation[], knockoffs: Allocation[], plannedIds: Set<string>): ReportInput {
  const group = (label: string, runs: Allocation[]) => {
    const pax = runs.reduce((s, r) => s + (r.passengers ?? 0), 0)
    const rows = runs.map((r) => {
      const tag = isPlannedRun(r, plannedIds) ? 'Planned' : 'Unplanned'
      return `<tr><td>${esc(r.driver_name || '—')}</td><td>${esc(r.fleet_no)}</td><td>${esc(r.reg_no)}</td><td>${esc(r.location)}</td><td>${esc(r.departure_time || '—')}</td><td class="num">${r.passengers ?? '—'}</td><td>${tag}</td><td>${esc(r.notes || '')}</td></tr>`
    }).join('')
    const head = '<tr><th>Driver</th><th>Fleet No</th><th>Reg No</th><th>Route</th><th>Time</th><th class="num">Pax</th><th>Status</th><th>Notes</th></tr>'
    const empty = '<tr><td colspan="8" style="text-align:center;color:#6B7280">None</td></tr>'
    const total = runs.length ? `<tr class="tot"><td colspan="5">Total passengers</td><td class="num">${pax}</td><td colspan="2"></td></tr>` : ''
    return `<h2>${label} — ${runs.length} run${runs.length === 1 ? '' : 's'}</h2><table><thead>${head}</thead><tbody>${rows || empty}${total}</tbody></table>`
  }
  const totalPax = pickups.concat(knockoffs).reduce((s, r) => s + (r.passengers ?? 0), 0)
  return {
    title: `Daily Bus Allocation — ${branchLabel}`,
    subtitle: `${date} · ${pickups.length + knockoffs.length} runs · ${totalPax} passengers`,
    body: group('Pickups', pickups) + group('Knock-offs', knockoffs),
    landscape: true,
    filenameBase: `Bus Allocation - ${branchLabel} - ${date}`,
  }
}
function allocPdf(date: string, branchLabel: string, pickups: Allocation[], knockoffs: Allocation[], plannedIds: Set<string>) {
  const head = ['Driver', 'Fleet No', 'Reg No', 'From', 'To', 'Time', 'Pax', 'Status', 'Notes']
  const rowsOf = (runs: Allocation[], type: TripType) => runs.map((r) => {
    const [from, to] = splitRoute(r.location, type)
    return [r.driver_name || '-', r.fleet_no, r.reg_no, from, to, r.departure_time || '-', r.passengers ?? '-', isPlannedRun(r, plannedIds) ? 'Planned' : 'Unplanned', r.notes || '']
  })
  const totalPax = pickups.concat(knockoffs).reduce((s, r) => s + (r.passengers ?? 0), 0)
  // Fixed widths for the narrow columns; From/To/Notes share the rest — keeps the
  // 9 columns fitting an A4 portrait page.
  const colStyles = { 0: { cellWidth: 70 }, 1: { cellWidth: 44 }, 2: { cellWidth: 50 }, 5: { cellWidth: 30 }, 6: { cellWidth: 24, halign: 'right' as const }, 7: { cellWidth: 48 } }
  const tables: PdfTable[] = [
    { heading: `Pickups (${pickups.length})`, head, rows: rowsOf(pickups, 'pickup'), columnStyles: colStyles },
    { heading: `Knock-offs (${knockoffs.length})`, head, rows: rowsOf(knockoffs, 'knockoff'), columnStyles: colStyles, breakBefore: true },
  ]
  return {
    title: `Daily Bus Allocation — ${branchLabel}`,
    subtitle: `${date} · ${pickups.length + knockoffs.length} runs · ${totalPax} passengers · pickups & knock-offs on separate pages`,
    tables, landscape: false, dense: true,
    filename: `Bus Allocation - ${branchLabel} - ${date}.pdf`,
  }
}

export default function BusAllocation() {
  const { user } = useAuth()
  const role = user!.role
  const branch = user!.branch
  const branchLabel = BRANCHES.find((b) => b.code === branch)!.short
  const canPlan = canEdit(role, 'operations') || role === 'route_supervisor'
  const isAdmin = role === 'administrator' // only the admin can re-open a finalised run

  const allocations = useAllocations()
  const dailyPlan = useDailyPlan()
  const links = useAllocPlanLinks() // allocation id → plan trip id (migration-free link)
  const vehicles = useVehicles().filter((v) => v.branch === branch)
  const drivers = useDrivers().filter((d) => d.branch === branch)
  const locations = useLocations(branch)

  const [date, setDate] = useState(today)
  const [multiOpen, setMultiOpen] = useState(false)
  const [runModal, setRunModal] = useState<RunModalState>({ open: false, editing: null })
  const allChecks = useTripChecks()
  const [importOpen, setImportOpen] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const [tripScope, setTripScope] = useState<'day' | 'month' | 'all'>('month')

  const dayRuns = useMemo(
    () => allocations.filter((a) => a.branch === branch && a.date === date).sort((a, b) => (a.departure_time || '').localeCompare(b.departure_time || '')),
    [allocations, branch, date],
  )
  const dayPlan = useMemo(
    () => dailyPlan.filter((t) => t.branch === branch && t.date === date).sort((a, b) => (a.departure_time || '').localeCompare(b.departure_time || '')),
    [dailyPlan, branch, date],
  )
  // Resolve which plan trip a logged run fulfils: the app_config link first,
  // falling back to a legacy plan_trip_id column if the DB happens to have one.
  const planIds = useMemo(() => new Set(dayPlan.map((t) => t.id)), [dayPlan])
  const actualByPlan = useMemo(() => {
    const m = new Map<string, Allocation>()
    for (const a of dayRuns) { const pid = links[a.id] ?? a.plan_trip_id; if (pid) m.set(pid, a) }
    return m
  }, [dayRuns, links])
  // A logged run is "planned" only if its linked plan trip still exists today.
  const plannedIds = useMemo(
    () => new Set(dayRuns.filter((a) => { const pid = links[a.id] ?? a.plan_trip_id; return !!pid && planIds.has(pid) }).map((a) => a.id)),
    [dayRuns, links, planIds],
  )
  const unplanned = dayRuns.filter((a) => !plannedIds.has(a.id))
  // Geotab's verdicts for the day (written by the trip-check job every 30 min).
  const dayChecks = useMemo(() => allChecks.filter((c) => c.branch === branch && c.date === date), [allChecks, branch, date])
  const planCheck = useMemo(() => new Map(dayChecks.filter((c) => c.kind === 'plan').map((c) => [c.plan_trip_id, c])), [dayChecks])
  const runCheck = useMemo(() => new Map(dayChecks.filter((c) => c.kind === 'logged').map((c) => [c.allocation_id, c])), [dayChecks])
  // Runs Geotab saw that nobody planned or logged — hidden once someone logs that bus at that time.
  const geoRuns = useMemo(() => dayChecks.filter((c) => c.kind === 'geotab' && c.status === 'unplanned_run'
    && !dayRuns.some((a) => canonFleet(a.fleet_no) === canonFleet(c.fleet_no) && a.departure_time === c.planned_time))
    .sort((a, b) => a.planned_time.localeCompare(b.planned_time)), [dayChecks, dayRuns])
  const verifiedCount = dayChecks.filter((c) => c.status === 'confirmed').length
  function logGeotabRun(c: TripCheck) {
    const veh = vehicles.find((v) => canonFleet(v.fleet_no) === canonFleet(c.fleet_no))
    setRunModal({ open: true, editing: null, prefill: {
      branch, date, trip_type: (c.trip_type || 'pickup') as TripType, driver_name: '', fleet_no: veh?.fleet_no ?? c.fleet_no, reg_no: veh?.reg_plate ?? '',
      route_id: '', location: c.route, departure_time: c.planned_time, passengers: veh?.capacity ?? null, planned_km: 0,
      notes: c.detected ? `Seen by Geotab: ${seenLine(c)}` : 'Seen by Geotab',
    } })
  }
  const pendingPlan = dayPlan.filter((t) => !actualByPlan.has(t.id))
  const loggedPlan = dayPlan.filter((t) => actualByPlan.has(t.id))
  const pickups = dayRuns.filter((r) => r.trip_type === 'pickup')
  const knockoffs = dayRuns.filter((r) => r.trip_type === 'knockoff')
  const totalPax = dayRuns.reduce((s, r) => s + (r.passengers ?? 0), 0)
  const loggedCount = loggedPlan.length
  const missingCount = pendingPlan.length

  // Trips per bus — each logged run (allocation entry) is one trip. Scope by the
  // selected day, its month, or all time so a bus's tally is easy to read off.
  const monthOfDate = date.slice(0, 7)
  const tripCounts = useMemo(() => {
    const inScope = allocations.filter((a) => a.branch === branch && (
      tripScope === 'all' ? true : tripScope === 'month' ? a.date.slice(0, 7) === monthOfDate : a.date === date
    ))
    const m = new Map<string, { fleet: string; trips: number; pax: number; pickups: number; knockoffs: number }>()
    for (const a of inScope) {
      const c = m.get(a.fleet_no) ?? { fleet: a.fleet_no, trips: 0, pax: 0, pickups: 0, knockoffs: 0 }
      c.trips++; c.pax += a.passengers ?? 0
      if (a.trip_type === 'pickup') c.pickups++; else c.knockoffs++
      m.set(a.fleet_no, c)
    }
    return [...m.values()].sort((x, y) => y.trips - x.trips || x.fleet.localeCompare(y.fleet, undefined, { numeric: true }))
  }, [allocations, branch, date, tripScope, monthOfDate])
  const scopeLabel = tripScope === 'day' ? date : tripScope === 'month'
    ? new Date(Number(monthOfDate.slice(0, 4)), Number(monthOfDate.slice(5, 7)) - 1, 1).toLocaleDateString('en', { month: 'long', year: 'numeric' })
    : 'all time'

  // ── The board: every trip of the day as one item ─────────────────────────
  const [view, setView] = useState<'board' | 'buses'>('board')
  const [q, setQ] = useState('')
  const [show, setShow] = useState<Show>('all')
  const [typeF, setTypeF] = useState<'' | TripType>('')
  const [tick, setTick] = useState(0) // re-evaluate "late" / "next" every minute
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 60_000); return () => clearInterval(t) }, [])
  const nowMin = useMemo(() => {
    const td = today()
    if (date < td) return Infinity // a past day: anything still unlogged is late
    if (date > td) return -Infinity
    const d = new Date(); return d.getHours() * 60 + d.getMinutes()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, tick])

  const items = useMemo<Item[]>(() => {
    const out: Item[] = []
    const txt = (...xs: (string | undefined | null)[]) => xs.filter(Boolean).join(' ').toLowerCase()
    for (const t of dayPlan) {
      const actual = actualByPlan.get(t.id), check = planCheck.get(t.id)
      const ranWaiting = check?.status === 'pending' && !!check.detected
      const late = !actual && !ranWaiting && !!t.departure_time && nowMin >= toMin(t.departure_time) + LATE_AFTER_MIN
      const attention = actual
        ? actual.source === 'auto' || check?.status === 'logged_not_seen'
        : late || ranWaiting || ['not_run', 'other_bus', 'ran_not_logged'].includes(check?.status ?? '')
      out.push({ kind: 'plan', key: t.id, trip: t, actual, check, time: t.departure_time, type: t.trip_type, late, attention,
        verified: check?.status === 'confirmed', group: actual ? 'logged' : 'tolog',
        text: txt(t.fleet_no, t.driver_name, t.from_location, t.to_location, actual?.fleet_no, actual?.driver_name, actual?.notes) })
    }
    for (const a of unplanned) {
      const check = runCheck.get(a.id)
      out.push({ kind: 'run', key: a.id, run: a, check, time: a.departure_time, type: a.trip_type, late: false,
        attention: a.source === 'auto' || check?.status === 'logged_not_seen', verified: check?.status === 'confirmed', group: 'unplanned',
        text: txt(a.fleet_no, a.driver_name, a.location, a.notes) })
    }
    for (const c of geoRuns) {
      out.push({ kind: 'geo', key: c.id, check: c, time: c.planned_time, type: (c.trip_type || 'pickup') as TripType, late: false,
        attention: true, verified: false, group: 'unplanned', text: txt(c.fleet_no, c.route) })
    }
    return out.sort((a, b) => (a.time || '99').localeCompare(b.time || '99'))
  }, [dayPlan, actualByPlan, planCheck, unplanned, runCheck, geoRuns, nowMin])

  const SHOW: Record<Show, (i: Item) => boolean> = {
    all: () => true, attention: (i) => i.attention, tolog: (i) => i.group === 'tolog', logged: (i) => i.group === 'logged',
    unplanned: (i) => i.group === 'unplanned', verified: (i) => i.verified,
  }
  const ql = q.trim().toLowerCase()
  const base = items.filter((i) => (!typeF || i.type === typeF) && (!ql || i.text.includes(ql)))
  const countOf = (k: Show) => base.filter(SHOW[k]).length
  const shown = base.filter(SHOW[show])
  const attentionItems = show === 'all' ? shown.filter((i) => i.attention) : []
  const boardItems = show === 'all' ? shown.filter((i) => !i.attention) : shown
  const groups = PERIODS.map((p) => ({ ...p, items: boardItems.filter((i) => periodOf(i.time) === p.key) })).filter((g) => g.items.length)
  // The next planned run due (today only), highlighted so it's easy to find.
  const nextKey = Number.isFinite(nowMin)
    ? items.find((i) => i.kind === 'plan' && !i.actual && !i.late && !!i.time && toMin(i.time) >= nowMin - LATE_AFTER_MIN)?.key
    : undefined
  const filtering = show !== 'all' || !!typeF || !!ql
  const clearFilters = () => { setShow('all'); setTypeF(''); setQ('') }

  // Progress of the day's plan.
  const autoPlan = loggedPlan.filter((t) => isAuto(actualByPlan.get(t.id))).length
  const verifiedPlan = loggedPlan.filter((t) => planCheck.get(t.id)?.status === 'confirmed' && !isAuto(actualByPlan.get(t.id))).length
  const otherLogged = loggedCount - autoPlan - verifiedPlan
  const lateCount = items.filter((i) => i.late).length
  const pct = (n: number) => `${dayPlan.length ? (n / dayPlan.length) * 100 : 0}%`

  const renderItem = (i: Item) =>
    i.kind === 'plan' ? <PlanCard key={i.key} trip={i.trip} actual={i.actual} check={i.check} late={i.late} next={i.key === nextKey} canPlan={canPlan} isAdmin={isAdmin} branch={branch} date={date} vehicles={vehicles} drivers={drivers} />
      : i.kind === 'run' ? <ActualCard key={i.key} run={i.run} check={i.check} canPlan={canPlan} onEdit={() => setRunModal({ open: true, editing: i.run })} />
        : <GeotabRunCard key={i.key} check={i.check} canPlan={canPlan} onLog={() => logGeotabRun(i.check)} />
  const grid = 'grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-3'

  const stat = (label: string, value: number | string, tone: 'neutral' | 'good' | 'warning', target?: Show) => {
    const active = target && show === target && target !== 'all'
    const cls = `rounded-xl border px-3 py-2 text-left transition ${tone === 'warning' ? 'border-status-warning/40 bg-status-warning/10' : tone === 'good' ? 'border-status-good/30 bg-status-good/5' : 'border-black/10 bg-white'} ${active ? 'ring-2 ring-navy' : ''} ${target ? 'hover:border-navy/40' : ''}`
    const body = <>
      <div className={`text-lg font-bold leading-none ${tone === 'warning' ? 'text-[#8a6d10]' : tone === 'good' ? 'text-status-good' : 'text-navy'}`}>{value}</div>
      <div className="mt-0.5 text-[11px] text-status-neutral">{label}</div>
    </>
    return target
      ? <button key={label} onClick={() => { setView('board'); setShow(show === target ? 'all' : target) }} className={cls} title={`Show ${SHOW_LABEL[target].toLowerCase()}`}>{body}</button>
      : <div key={label} className={cls}>{body}</div>
  }

  return (
    <div className="page space-y-4">
      <p className="max-w-2xl text-sm text-status-neutral">
        Log each run <span className="font-medium text-navy">as it happens</span> — tap a planned trip and enter the passenger count.
        Geotab checks every run, so anything that needs a look rises to the top.
      </p>

      {/* Day + view */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-stretch overflow-hidden rounded-lg border border-black/15 bg-white">
          <button onClick={() => setDate((d) => shiftDate(d, -1))} className="px-2 text-navy hover:bg-canvas" title="Previous day"><ChevronLeft size={16} /></button>
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="border-x border-black/10 px-2 py-2 text-sm text-navy outline-none" />
          <button onClick={() => setDate((d) => shiftDate(d, 1))} className="px-2 text-navy hover:bg-canvas" title="Next day"><ChevronRight size={16} /></button>
        </div>
        {date === today()
          ? <span className="rounded-full bg-status-good/10 px-2 py-0.5 text-xs font-medium text-status-good">Today</span>
          : <button onClick={() => setDate(today())} className="rounded-full border border-black/15 px-2.5 py-0.5 text-xs font-medium text-navy hover:bg-canvas">Back to today</button>}
        <div className="ml-auto inline-flex overflow-hidden rounded-lg border border-black/15 text-xs">
          {([['board', 'Runs'], ['buses', 'Trips by bus']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setView(k)} className={`px-3 py-1.5 font-semibold ${view === k ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas'}`}>{l}</button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {stat('Planned', dayPlan.length, 'neutral', 'all')}
        {stat('Logged', loggedCount, loggedCount > 0 ? 'good' : 'neutral', 'logged')}
        {stat('Not yet run', missingCount, missingCount > 0 ? 'warning' : 'neutral', 'tolog')}
        {stat('Verified', verifiedCount, verifiedCount > 0 ? 'good' : 'neutral', 'verified')}
        {stat('Unplanned', unplanned.length + geoRuns.length, unplanned.length + geoRuns.length > 0 ? 'warning' : 'neutral', 'unplanned')}
        {stat('Passengers', totalPax, 'good')}
      </div>

      {/* Progress of the plan */}
      {dayPlan.length > 0 && (
        <div>
          <div className="flex h-2 overflow-hidden rounded-full bg-black/[0.06]">
            <div className="bg-status-good" style={{ width: pct(verifiedPlan) }} title={`${verifiedPlan} verified by Geotab`} />
            <div className="bg-status-good/45" style={{ width: pct(otherLogged) }} title={`${otherLogged} logged, not verified (yet)`} />
            <div className="bg-brand/60" style={{ width: pct(autoPlan) }} title={`${autoPlan} auto-logged`} />
            <div className="bg-status-warning" style={{ width: pct(lateCount) }} title={`${lateCount} late`} />
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-status-neutral">
            <span><b className="text-navy">{loggedCount} of {dayPlan.length}</b> planned logged</span>
            <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-status-good" /> {verifiedPlan} verified</span>
            {otherLogged > 0 && <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-status-good/45" /> {otherLogged} not verified</span>}
            {autoPlan > 0 && <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-brand/60" /> {autoPlan} auto-logged</span>}
            {lateCount > 0 && <span className="inline-flex items-center gap-1 font-medium text-[#8a6d10]"><i className="h-2 w-2 rounded-full bg-status-warning" /> {lateCount} late</span>}
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap gap-2">
        {canPlan && <Button onClick={() => setRunModal({ open: true, editing: null })}><Plus size={15} /> Add run</Button>}
        {canPlan && <Button variant="secondary" onClick={() => setMultiOpen(true)}><Plus size={15} /> Add many</Button>}
        {canPlan && <Button variant="secondary" onClick={() => setImportOpen(true)}><Upload size={15} /> Upload</Button>}
        <div className="sm:ml-auto">
          <ExportMenu items={[
            { label: 'Excel', icon: <Download size={14} />, onClick: () => exportAllocations(dayRuns, branchLabel) },
            { label: 'PDF', icon: <FileText size={14} />, onClick: () => downloadTablePdf(allocPdf(date, branchLabel, pickups, knockoffs, plannedIds)) },
            { label: 'Word', icon: <FileType size={14} />, onClick: () => exportReportWord(allocReport(date, branchLabel, pickups, knockoffs, plannedIds)) },
            { label: 'Email', icon: <Mail size={14} />, onClick: () => setEmailOpen(true) },
          ]} />
        </div>
      </div>

      {view === 'board' && (dayPlan.length === 0 && dayRuns.length === 0 && geoRuns.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 py-12 text-center text-sm text-status-neutral">
          <Bus size={26} className="text-status-neutral/60" />
          No plan for {date}. Set the day's intended trips in <span className="font-medium text-navy">Operations → Daily Plan</span>, then log them here as buses move
          {canPlan && ' — or just "Add run" for ad-hoc trips'}.
        </div>
      ) : (
        <div className="space-y-5">
          {/* Search + filters */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
                <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-status-neutral" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search bus, driver, place…" className="w-full rounded-lg border border-black/15 bg-white py-2 pl-8 pr-8 text-sm text-navy outline-none focus:border-brand" />
                {q && <button onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-status-neutral hover:text-navy" title="Clear search"><X size={14} /></button>}
              </div>
              <div className="inline-flex overflow-hidden rounded-lg border border-black/15 text-xs">
                {([['', 'All types'], ['pickup', 'Pickups'], ['knockoff', 'Knock-offs']] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setTypeF(k)} className={`px-2.5 py-2 font-medium ${typeF === k ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas'}`}>{l}</button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(Object.keys(SHOW_LABEL) as Show[]).map((k) => {
                const n = countOf(k), on = show === k
                return (
                  <button key={k} onClick={() => setShow(k)} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${on ? 'bg-navy text-white'
                    : k === 'attention' && n > 0 ? 'border border-status-warning/50 bg-status-warning/10 text-[#8a6d10]' : 'border border-black/15 bg-white text-navy hover:bg-canvas'}`}>
                    {k === 'attention' && <AlertTriangle size={11} />}{SHOW_LABEL[k]} · {n}
                  </button>
                )
              })}
              {filtering && <button onClick={clearFilters} className="ml-1 text-xs font-medium text-brand hover:underline">Clear · {shown.length} of {items.length}</button>}
            </div>
          </div>

          {attentionItems.length > 0 && (
            <div className="rounded-xl border border-status-warning/40 bg-status-warning/[0.06] p-3">
              <h3 className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm font-semibold text-[#8a6d10]">
                <span className="inline-flex items-center gap-1.5 self-center whitespace-nowrap"><AlertTriangle size={15} /> Needs attention · {attentionItems.length}</span>
                <span className="text-xs font-normal">late, not logged, auto-logged without a real count, or not seen by Geotab</span>
              </h3>
              <div className={grid}>{attentionItems.map(renderItem)}</div>
            </div>
          )}

          {groups.map((g) => (
            <Section key={g.key} title={<span className="inline-flex items-center gap-1.5"><g.icon size={15} className="text-status-neutral" /> {g.label}</span>} hint={`${g.hint ? g.hint + ' · ' : ''}${g.items.length} trip${g.items.length === 1 ? '' : 's'}`}>
              <div className={grid}>{g.items.map(renderItem)}</div>
            </Section>
          ))}

          {shown.length === 0 && (
            <div className="card px-4 py-10 text-center text-sm text-status-neutral">
              No trips match. <button onClick={clearFilters} className="font-medium text-brand hover:underline">Clear filters</button>
            </div>
          )}
          {show === 'all' && !filtering && attentionItems.length === 0 && boardItems.length > 0 && boardItems.every((i) => i.group !== 'tolog') && (
            <p className="text-sm text-status-good">Every planned run is logged and nothing needs attention.</p>
          )}
        </div>
      ))}

      {/* Trips by bus — each logged run counts as one trip */}
      {view === 'buses' && <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-black/5 px-5 py-3">
          <Bus size={16} className="text-brand" />
          <h3 className="font-display text-sm font-bold text-navy">Trips by bus</h3>
          <span className="text-xs text-status-neutral">each run = one trip · {scopeLabel}</span>
          <div className="ml-auto inline-flex overflow-hidden rounded-lg border border-black/15 text-xs">
            {(['day', 'month', 'all'] as const).map((k) => (
              <button key={k} onClick={() => setTripScope(k)}
                className={`px-2.5 py-1.5 font-medium ${tripScope === k ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas'}`}>
                {k === 'day' ? 'This day' : k === 'month' ? 'This month' : 'All time'}
              </button>
            ))}
          </div>
        </div>
        {tripCounts.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-status-neutral">No trips logged for {scopeLabel}.</p>
        ) : (
          <div className="max-h-[32rem] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 bg-canvas text-status-neutral">
                <tr>
                  <th className="px-5 py-2 font-medium">Bus</th>
                  <th className="px-4 py-2 text-right font-medium">Trips</th>
                  <th className="px-4 py-2 text-right font-medium">Pickups</th>
                  <th className="px-4 py-2 text-right font-medium">Knock-offs</th>
                  <th className="px-4 py-2 text-right font-medium">Passengers</th>
                </tr>
              </thead>
              <tbody>
                {tripCounts.map((r) => (
                  <tr key={r.fleet} className="border-t border-black/5">
                    <td className="px-5 py-2 font-medium text-navy">{r.fleet}</td>
                    <td className="px-4 py-2 text-right font-bold text-navy">{r.trips}</td>
                    <td className="px-4 py-2 text-right text-status-neutral">{r.pickups}</td>
                    <td className="px-4 py-2 text-right text-status-neutral">{r.knockoffs}</td>
                    <td className="px-4 py-2 text-right text-status-neutral">{r.pax}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-navy/15 bg-canvas font-semibold text-navy">
                  <td className="px-5 py-2">Total ({tripCounts.length} bus{tripCounts.length === 1 ? '' : 'es'})</td>
                  <td className="px-4 py-2 text-right">{tripCounts.reduce((s, r) => s + r.trips, 0)}</td>
                  <td className="px-4 py-2 text-right">{tripCounts.reduce((s, r) => s + r.pickups, 0)}</td>
                  <td className="px-4 py-2 text-right">{tripCounts.reduce((s, r) => s + r.knockoffs, 0)}</td>
                  <td className="px-4 py-2 text-right">{tripCounts.reduce((s, r) => s + r.pax, 0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>}

      <MultiRunModal open={multiOpen} onClose={() => setMultiOpen(false)} branch={branch} date={date} vehicles={vehicles} drivers={drivers} locations={locations} />
      <RunModal state={runModal} onClose={() => setRunModal({ open: false, editing: null })} branch={branch} date={date} vehicles={vehicles} drivers={drivers} locations={locations} />
      <AllocImportModal open={importOpen} onClose={() => setImportOpen(false)} branch={branch} />
      <AllocEmailModal open={emailOpen} onClose={() => setEmailOpen(false)} date={date} branchLabel={branchLabel} pickups={pickups} knockoffs={knockoffs} plannedIds={plannedIds} />

      {!ROLES[role].canToggleBranch && <p className="text-xs text-status-neutral">Showing {branchLabel} only.</p>}
    </div>
  )
}

function Section({ title, hint, children }: { title: ReactNode; hint?: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-navy">{title}{hint && <span className="text-xs font-normal text-status-neutral">· {hint}</span>}</h3>
      {children}
    </div>
  )
}

function TypePill({ type }: { type: TripType }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${type === 'pickup' ? 'bg-brand-tint text-brand' : 'bg-status-warning/15 text-[#8a6d10]'}`}>{TRIP_LABEL[type]}</span>
}

// A planned trip with inline passenger logging — the core mobile action.
// Once logged a run is FINAL (locked); only an administrator can re-open it.
/** Under an auto-logged run: why it's there, and whether the passenger count is real yet. */
function AutoNote({ run }: { run: Allocation }) {
  if (run.source === 'auto') return (
    <span className="inline-flex items-center gap-1 text-[11px] text-brand" title="Logged by the system from Geotab. Passengers = the bus's seats until someone enters the real count.">
      <Bot size={12} className="shrink-0" /> Seat count, not counted
    </span>
  )
  if (run.source === 'auto_corrected') return (
    <span className="inline-flex min-w-0 items-center gap-1 truncate text-[11px] text-status-neutral"><Check size={12} className="shrink-0 text-status-good" /> Count by <span className="truncate font-medium text-navy">{run.updated_by}</span></span>
  )
  return null
}

function PlanCard({ trip, actual, check, late, next, canPlan, isAdmin, branch, date, vehicles, drivers }: { trip: DailyPlanTrip; actual?: Allocation; check?: TripCheck; late?: boolean; next?: boolean; canPlan: boolean; isAdmin: boolean; branch: BranchCode; date: string; vehicles: any[]; drivers: any[] }) {
  // `check` = Geotab's verdict on this planned trip (from the trip-check job), if any.
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState(false)
  // An auto-logged run carries the bus's capacity as passengers until someone enters the real count.
  const needsCount = actual?.source === 'auto'
  const [pax, setPax] = useState('')
  const [time, setTime] = useState('')
  const [fleet, setFleet] = useState('')
  const [driver, setDriver] = useState('')
  const [reason, setReason] = useState('')
  const [showChange, setShowChange] = useState(false)

  const busChanged = actual && actual.fleet_no && actual.fleet_no !== trip.fleet_no
  const driverChanged = actual && actual.driver_name && trip.driver_name && actual.driver_name !== trip.driver_name

  function begin() {
    setPax(actual?.passengers != null ? String(actual.passengers) : '')
    setTime(actual?.departure_time || nowHM())
    setFleet(actual?.fleet_no || trip.fleet_no)
    setDriver(actual?.driver_name || trip.driver_name)
    setReason(actual?.notes || '')
    setShowChange(!!(busChanged || driverChanged))
    setOpen(true)
  }
  function save() {
    const veh = vehicles.find((v) => v.fleet_no === fleet.trim())
    const payload = {
      branch, date, trip_type: trip.trip_type, driver_name: driver.trim(), fleet_no: fleet.trim(), reg_no: veh ? veh.reg_plate : trip.reg_no,
      route_id: '', location: joinRoute(trip.from_location, trip.to_location), planned_km: 0,
      departure_time: time, passengers: pax === '' ? null : Number(pax), notes: reason.trim(),
    }
    // Link the run to its plan via app_config (not a table column) so it persists
    // even if the live DB lacks the optional plan_trip_id column.
    if (actual) allocationsStore.update(actual.id, needsCount ? { ...payload, source: 'auto_corrected' as const } : payload)
    else { const created = allocationsStore.add(payload); allocPlanLinks.set(created.id, trip.id) }
    setOpen(false)
  }

  return (
    <div className={`rounded-xl border p-3 ${actual ? 'border-status-good/40 bg-status-good/[0.04]'
      : late ? 'border-status-warning/60 bg-white' : next ? 'border-brand bg-white ring-2 ring-brand/25' : 'border-black/10 bg-white'}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <TypePill type={trip.trip_type} />
        <span className="inline-flex items-center gap-1 text-xs text-status-neutral"><Clock size={12} /> {trip.departure_time || '—'}</span>
        <span className="ml-auto shrink-0">
          {actual ? (
            isAuto(actual) ? <StatusPill status="auto_logged" />
              : check && check.status !== 'pending' ? <StatusPill status={check.status} />
                : <span className="inline-flex items-center gap-1 text-xs font-medium text-status-good"><CheckCircle2 size={13} /> Logged</span>
          ) : check?.status === 'pending' && check.detected ? <StatusPill status="pending" label={`Ran · log by ${addHours(trip.departure_time, 3)}`} />
            : check && check.status !== 'pending' ? <StatusPill status={check.status} />
              : late ? <span className="inline-flex items-center gap-1 rounded-full bg-status-warning/20 px-2 py-0.5 text-[11px] font-semibold text-[#8a6d10]"><AlarmClock size={11} /> Late</span>
                : next ? <span className="rounded-full bg-brand px-2 py-0.5 text-[11px] font-semibold text-white">Next</span> : null}
        </span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-navy"><Bus size={14} className="text-status-neutral" /> {trip.fleet_no || '—'}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-status-neutral">{trip.driver_name || 'No driver'}</span>
        <GeotabTime check={check} open={detail} onToggle={() => setDetail((d) => !d)} />
      </div>
      <div className="mt-0.5 text-xs text-status-neutral">{trip.from_location || '—'} → {trip.to_location || '—'}</div>
      {detail && <GeotabDetail check={check} />}

      {actual && !open && (
        <div className="mt-2 space-y-1.5 border-t border-black/5 pt-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="inline-flex items-center gap-1 font-semibold text-navy"><Users size={14} className="text-status-neutral" /> {actual.passengers ?? '—'} pax</span>
            <span className="inline-flex items-center gap-1 text-status-neutral"><Clock size={12} /> {actual.departure_time || '—'}</span>
            {busChanged && <span className="inline-flex items-center gap-1 rounded bg-status-warning/15 px-1.5 py-0.5 text-[11px] text-[#8a6d10]"><ArrowRightLeft size={11} /> bus {actual.fleet_no} (planned {trip.fleet_no})</span>}
            {driverChanged && <span className="rounded bg-status-warning/15 px-1.5 py-0.5 text-[11px] text-[#8a6d10]">driver {actual.driver_name}</span>}
          </div>
          {actual.notes && !isAuto(actual) && <div className="text-xs text-status-neutral">Reason: <span className="font-medium text-navy">{actual.notes}</span></div>}
          {/* Logged runs are final; only the admin can correct one (or anyone who can plan, for an auto-logged count). */}
          {(needsCount && canPlan) || isAdmin ? (
            <div className="flex items-center gap-2">
              <AutoNote run={actual} />
              {needsCount && canPlan
                ? <button onClick={begin} className="ml-auto shrink-0 rounded-md bg-brand px-2 py-1 text-xs font-semibold text-white hover:bg-brand/90">Enter real count</button>
                : <button onClick={begin} className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand hover:underline"><Lock size={11} /> Correct (admin)</button>}
            </div>
          ) : <AutoNote run={actual} />}
        </div>
      )}

      {!actual && !open && canPlan && (
        <button onClick={begin} className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-navy py-2.5 text-sm font-semibold text-white hover:bg-navy-secondary">
          <Users size={15} /> Log run
        </button>
      )}

      {open && (
        <div className="mt-2.5 space-y-2 border-t border-black/5 pt-2.5">
          <div>
            <span className="mb-1 block text-xs font-medium text-navy">Passengers</span>
            <div className="flex items-stretch gap-2">
              <button onClick={() => setPax((p) => String(Math.max(0, (Number(p) || 0) - 1)))} className="flex h-11 w-11 items-center justify-center rounded-lg border border-black/15 text-navy hover:bg-canvas"><Minus size={18} /></button>
              <input type="number" inputMode="numeric" value={pax} onChange={(e) => setPax(e.target.value)} placeholder="0" className="h-11 flex-1 rounded-lg border border-black/15 bg-white text-center text-lg font-bold text-navy outline-none focus:border-brand" autoFocus />
              <button onClick={() => setPax((p) => String((Number(p) || 0) + 1))} className="flex h-11 w-11 items-center justify-center rounded-lg border border-black/15 text-navy hover:bg-canvas"><Plus size={18} /></button>
            </div>
          </div>
          <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Departure time</span><input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={inputCls} /></label>
          {!showChange ? (
            <button onClick={() => setShowChange(true)} className="text-xs font-medium text-brand hover:underline">Different bus or driver?</button>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Bus</span><select value={fleet} onChange={(e) => setFleet(e.target.value)} className={inputCls}>{withCurrent(fleet, vehicles.map((v) => v.fleet_no)).map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
              <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Driver</span><select value={driver} onChange={(e) => setDriver(e.target.value)} className={inputCls}><option value="">—</option>{withCurrent(driver, drivers.map((d) => d.full_name)).map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
            </div>
          )}
          <div>
            <span className="mb-1 block text-xs font-medium text-navy">Reason / note <span className="font-normal text-status-neutral">(optional)</span></span>
            <div className="mb-1.5 flex flex-wrap gap-1">
              {RUN_REASONS.map((r) => (
                <button key={r} type="button" onClick={() => setReason((cur) => (cur === r ? '' : r))}
                  className={`rounded-full border px-2 py-0.5 text-[11px] ${reason === r ? 'border-brand bg-brand-tint text-brand' : 'border-black/15 text-status-neutral hover:border-brand'}`}>{r}</button>
              ))}
            </div>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. breakdown, puncture, delay…" className={inputCls} />
          </div>
          <div className="flex gap-2 pt-0.5">
            <Button variant="secondary" className="flex-1" onClick={() => setOpen(false)}>Cancel</Button>
            <Button className="flex-1" onClick={save}><Check size={15} /> Save &amp; finalise</Button>
          </div>
          <p className="text-[11px] text-status-neutral">Once saved, this run is final{isAdmin ? ' — you can still correct it as admin' : ''}.</p>
        </div>
      )}
    </div>
  )
}

// An unplanned (ad-hoc) actual run.
function ActualCard({ run, check, canPlan, onEdit }: { run: Allocation; check?: TripCheck; canPlan: boolean; onEdit: () => void }) {
  const [detail, setDetail] = useState(false)
  // (The section heading already says "Unplanned"; the card shows the verdict.)
  return (
    <div className="rounded-xl border border-status-warning/30 bg-status-warning/[0.04] p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <TypePill type={run.trip_type} />
        <span className="inline-flex items-center gap-1 text-xs text-status-neutral"><Clock size={12} /> {run.departure_time || '—'}</span>
        <span className="text-[11px] font-semibold text-[#8a6d10]">Unplanned</span>
        <span className="ml-auto shrink-0">
          {isAuto(run) ? <StatusPill status="auto_logged" /> : check && check.status !== 'pending' ? <StatusPill status={check.status} /> : null}
        </span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-navy"><Bus size={14} className="text-status-neutral" /> {run.fleet_no || '—'}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-status-neutral">{run.driver_name || 'No driver'}</span>
        <GeotabTime check={check} open={detail} onToggle={() => setDetail((d) => !d)} />
      </div>
      <div className="mt-0.5 text-xs text-status-neutral">{run.location || '—'}</div>
      {detail && <GeotabDetail check={check} />}
      <div className="mt-2 space-y-1.5 border-t border-black/5 pt-2">
        {run.notes && !isAuto(run) && <div className="text-xs text-status-neutral">Note: <span className="font-medium text-navy">{run.notes}</span></div>}
        <div className="flex items-center gap-3 text-sm">
          <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-navy"><Users size={14} className="text-status-neutral" /> {run.passengers ?? '—'} pax</span>
          <AutoNote run={run} />
        </div>
        <div className="flex items-center gap-3">
          {canPlan && (run.source === 'auto'
            ? <button onClick={onEdit} className="rounded-md bg-brand px-2 py-1 text-xs font-semibold text-white hover:bg-brand/90">Enter real count</button>
            : <button onClick={onEdit} className="text-xs font-medium text-brand hover:underline"><Pencil size={12} className="mr-1 inline" />Edit</button>)}
          {canPlan && <button onClick={() => confirm(isAuto(run) ? 'Remove this auto-logged run? The system will not add it again.' : 'Remove this run?') && allocationsStore.remove(run.id)} className="ml-auto text-xs font-medium text-status-critical hover:underline"><Trash2 size={12} className="mr-1 inline" />Remove</button>}
        </div>
      </div>
    </div>
  )
}

// A run Geotab saw that nobody planned or logged — log it, or mark it "not a trip".
function GeotabRunCard({ check, canPlan, onLog }: { check: TripCheck; canPlan: boolean; onLog: () => void }) {
  return (
    <div className="rounded-xl border border-dashed border-brand/50 bg-brand-tint/20 p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {check.trip_type && <TypePill type={check.trip_type as TripType} />}
        <span className="inline-flex items-center gap-1 text-xs text-status-neutral"><Satellite size={12} /> {check.planned_time}</span>
        <span className="ml-auto shrink-0"><StatusPill status="unplanned_run" label={`Not logged · auto-logs ${addHours(check.planned_time, 3)}`} /></span>
      </div>
      <div className="mt-2 flex items-center gap-2"><span className="inline-flex items-center gap-1 font-semibold text-navy"><Bus size={14} className="text-status-neutral" /> {check.fleet_no}</span></div>
      <div className="mt-0.5 text-xs text-status-neutral">{check.route}</div>
      {check.detected && <div className="mt-1.5 text-[11px] text-status-neutral">Geotab: <span className="text-navy">{seenLine(check)}</span></div>}
      {canPlan && (
        <div className="mt-2 flex items-center gap-3 border-t border-black/5 pt-2">
          <button onClick={onLog} className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"><Plus size={12} /> Log it</button>
          <button onClick={() => confirm('Mark this as not a passenger trip (e.g. positioning or fuel run)?') && dismissCheck(check.id)} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-status-neutral hover:underline"><EyeOff size={12} /> Not a trip</button>
        </div>
      )}
    </div>
  )
}

const addHours = (hm: string, h: number) => {
  const [a, b] = (hm || '00:00').split(':').map(Number)
  const m = (a * 60 + b + h * 60) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

// ── Power-user bulk entry — same fields as "Add run", as a sheet for PC ───────
interface DraftRow { trip_type: TripType; fleet_no: string; reg_no: string; driver_name: string; gate: string; other: string; departure_time: string; passengers: string; notes: string }
const emptyRow = (): DraftRow => ({ trip_type: 'pickup', fleet_no: '', reg_no: '', driver_name: '', gate: DEFAULT_TO_LOCATION, other: '', departure_time: '', passengers: '', notes: '' })
const rowCls = 'w-full rounded-lg border border-black/15 bg-white px-2 py-1.5 text-sm text-navy outline-none focus:border-brand'

function MultiRunModal({ open, onClose, branch, date, vehicles, drivers, locations }: { open: boolean; onClose: () => void; branch: BranchCode; date: string; vehicles: any[]; drivers: any[]; locations: string[] }) {
  const otherOptions = useMemo(() => locations.filter((l) => !GATES.includes(l)).map((l) => ({ value: l, label: l })), [locations])
  const [d, setD] = useState(date)
  const [rows, setRows] = useState<DraftRow[]>([emptyRow(), emptyRow(), emptyRow()])
  const [wasOpen, setWasOpen] = useState(false)
  if (open && !wasOpen) { setWasOpen(true); setD(date); setRows([emptyRow(), emptyRow(), emptyRow()]) }
  if (!open && wasOpen) setWasOpen(false)

  function setRow(i: number, patch: Partial<DraftRow>) { setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r))) }
  function onFleet(i: number, v: string) { const veh = vehicles.find((x) => x.fleet_no === v); setRow(i, { fleet_no: v, reg_no: veh ? veh.reg_plate : '' }) }
  const readyCount = rows.filter((r) => r.fleet_no.trim() && r.other.trim()).length

  function save() {
    const valid = rows.filter((r) => r.fleet_no.trim() && r.other.trim()).map((r) => {
      const from = r.trip_type === 'pickup' ? r.other : r.gate
      const to = r.trip_type === 'pickup' ? r.gate : r.other
      return {
        branch, date: d, trip_type: r.trip_type, driver_name: r.driver_name.trim(), fleet_no: r.fleet_no.trim(),
        reg_no: r.reg_no.trim(), route_id: '', location: joinRoute(from, to), planned_km: 0,
        departure_time: r.departure_time, passengers: r.passengers ? Number(r.passengers) : null, notes: r.notes.trim(),
      }
    })
    if (valid.length) allocationsStore.bulkAdd(valid)
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} size="xl" title="Add many runs" subtitle="Same as Add run, as a sheet for the office — searchable bus & driver, From/To and a reason per row. Save once."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={readyCount === 0}>Save {readyCount} run{readyCount === 1 ? '' : 's'}</Button></>}>
      <div className="mb-3 flex items-center gap-2">
        <span className="text-xs font-medium text-navy">Date</span>
        <input type="date" value={d} onChange={(e) => setD(e.target.value)} className="rounded-lg border border-black/15 bg-white px-2.5 py-1.5 text-sm text-navy outline-none focus:border-brand" />
      </div>
      <div className="space-y-2">
        {rows.map((r, i) => {
          const isPickup = r.trip_type === 'pickup'
          const gateSel = <select className={rowCls} value={r.gate} onChange={(e) => setRow(i, { gate: e.target.value })}>{GATES.map((g) => <option key={g} value={g}>{g}</option>)}</select>
          const placeSel = <SearchableSelect className={rowCls} value={r.other} onChange={(v) => setRow(i, { other: v })} placeholder="Search place…" options={otherOptions} emptyText="No places — add them in Daily Plan" />
          return (
            <div key={i} className="rounded-lg border border-black/10 p-2.5">
              <div className="grid grid-cols-2 gap-2 xl:grid-cols-12 xl:items-end">
                <label className="block xl:col-span-2"><span className="mb-1 block text-[11px] font-medium text-navy">Type</span>
                  <select className={rowCls} value={r.trip_type} onChange={(e) => setRow(i, { trip_type: e.target.value as TripType })}><option value="pickup">Pickup</option><option value="knockoff">Knock-off</option></select></label>
                <label className="block xl:col-span-2"><span className="mb-1 block text-[11px] font-medium text-navy">Bus{r.reg_no ? <span className="font-normal text-status-neutral"> · {r.reg_no}</span> : ''}</span>
                  <SearchableSelect className={rowCls} value={r.fleet_no} onChange={(v) => onFleet(i, v)} placeholder="Search bus…" advanceOnSelect options={vehicles.map((v) => ({ value: v.fleet_no, label: v.fleet_no, sub: v.reg_plate }))} /></label>
                <label className="block xl:col-span-2"><span className="mb-1 block text-[11px] font-medium text-navy">Driver</span>
                  <SearchableSelect className={rowCls} value={r.driver_name} onChange={(v) => setRow(i, { driver_name: v })} placeholder="Search driver…" options={drivers.map((dr) => ({ value: dr.full_name, label: dr.full_name, sub: dr.section }))} /></label>
                <label className="block xl:col-span-2"><span className="mb-1 block text-[11px] font-medium text-navy">From{isPickup ? '' : ' (gate)'}</span>{isPickup ? placeSel : gateSel}</label>
                <label className="block xl:col-span-2"><span className="mb-1 block text-[11px] font-medium text-navy">To{isPickup ? ' (gate)' : ''}</span>{isPickup ? gateSel : placeSel}</label>
                <label className="block xl:col-span-1"><span className="mb-1 block text-[11px] font-medium text-navy">Time</span><input type="time" className={rowCls} value={r.departure_time} onChange={(e) => setRow(i, { departure_time: e.target.value })} /></label>
                <label className="block xl:col-span-1"><span className="mb-1 block text-[11px] font-medium text-navy">Pax</span><input type="number" className={rowCls} value={r.passengers} onChange={(e) => setRow(i, { passengers: e.target.value })} /></label>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <input value={r.notes} onChange={(e) => setRow(i, { notes: e.target.value })} placeholder="Reason / note (optional)" className={`${rowCls} flex-1`} />
                <button onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))} className="rounded-md p-1.5 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical" title="Remove row"><Trash2 size={15} /></button>
              </div>
            </div>
          )
        })}
      </div>
      <button onClick={() => setRows((rs) => [...rs, emptyRow()])} className="mt-2 inline-flex items-center gap-1 rounded-lg border border-dashed border-navy/25 px-3 py-1.5 text-xs font-medium text-brand hover:border-brand">
        <Plus size={14} /> Add row
      </button>
    </Modal>
  )
}

function RunModal({ state, onClose, branch, date, vehicles, drivers, locations }: { state: RunModalState; onClose: () => void; branch: BranchCode; date: string; vehicles: any[]; drivers: any[]; locations: string[] }) {
  const e = state.editing
  const otherOptions = useMemo(() => locations.filter((l) => !GATES.includes(l)).map((l) => ({ value: l, label: l })), [locations])
  const [f, setF] = useState<AllocationInput>(blank(branch, date))
  const [gate, setGate] = useState(DEFAULT_TO_LOCATION) // the mine-gate end (Main Mine Gate / TWE)
  const [other, setOther] = useState('') // the searchable end (where workers are collected / dropped)
  const [key, setKey] = useState('')
  const src: AllocationInput | null = e ?? state.prefill ?? null // editing, or logging a run Geotab saw
  const k = (e?.id ?? (state.prefill ? `geo|${state.prefill.fleet_no}|${state.prefill.departure_time}` : 'new')) + String(state.open)
  if (state.open && k !== key) {
    setKey(k)
    if (src) {
      setF({ ...src })
      // Recover From/To from the stored "From → To" route (older rows store one place).
      const parts = (src.location || '').split('→').map((s) => s.trim()).filter(Boolean)
      const from = parts.length === 2 ? parts[0] : (src.trip_type === 'pickup' ? (src.location || '') : DEFAULT_TO_LOCATION)
      const to = parts.length === 2 ? parts[1] : (src.trip_type === 'pickup' ? DEFAULT_TO_LOCATION : (src.location || ''))
      const g = src.trip_type === 'pickup' ? to : from
      setGate(GATES.includes(g) ? g : DEFAULT_TO_LOCATION)
      setOther(src.trip_type === 'pickup' ? from : to)
    } else { setF(blank(branch, date)); setGate(DEFAULT_TO_LOCATION); setOther('') }
  }
  function set<K extends keyof AllocationInput>(kk: K, v: AllocationInput[K]) { setF((p) => ({ ...p, [kk]: v })) }
  function onVehicle(v: string) { const veh = vehicles.find((x) => x.fleet_no === v); setF((p) => ({ ...p, fleet_no: v, reg_no: veh ? veh.reg_plate : '' })) }

  const isPickup = f.trip_type === 'pickup'
  function save() {
    if (!f.fleet_no.trim()) return
    const from = isPickup ? other : gate
    const to = isPickup ? gate : other
    const payload: AllocationInput = { ...f, location: joinRoute(from, to) }
    if (e) allocationsStore.update(e.id, e.source === 'auto' ? { ...payload, source: 'auto_corrected' as const } : payload); else allocationsStore.add(payload)
    onClose()
  }

  const gateSelect = (
    <select className={inputCls} value={gate} onChange={(ev) => setGate(ev.target.value)}>
      {GATES.map((g) => <option key={g} value={g}>{g}</option>)}
    </select>
  )
  const otherSelect = (
    <SearchableSelect className={inputCls} value={other} onChange={setOther} placeholder="Search place…" options={otherOptions} emptyText="No places — add them in Daily Plan" />
  )

  return (
    <Modal open={state.open} onClose={onClose} title={e ? 'Edit run' : state.prefill ? 'Log run seen by Geotab' : 'Add run'} subtitle="An ad-hoc run (or a correction). Search the bus & driver; the mine-gate end defaults in." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!f.fleet_no.trim()}>Save run</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Trip type</span>
          <select className={inputCls} value={f.trip_type} onChange={(ev) => set('trip_type', ev.target.value as TripType)}>
            <option value="pickup">Pickup (to the mine)</option><option value="knockoff">Knock-off (from the mine)</option>
          </select></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Departure time</span><input type="time" className={inputCls} value={f.departure_time} onChange={(ev) => set('departure_time', ev.target.value)} /></label>

        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Bus</span>
          <SearchableSelect className={inputCls} value={f.fleet_no} onChange={onVehicle} placeholder="Search bus…" advanceOnSelect
            options={vehicles.map((v) => ({ value: v.fleet_no, label: v.fleet_no, sub: v.reg_plate }))} /></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Reg No</span><div className="flex h-[38px] items-center rounded-lg border border-black/10 bg-canvas px-3 text-sm text-navy">{f.reg_no || '—'}</div></label>

        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Driver</span>
          <SearchableSelect className={inputCls} value={f.driver_name} onChange={(v) => set('driver_name', v)} placeholder="Search driver…"
            options={drivers.map((d) => ({ value: d.full_name, label: d.full_name, sub: d.section }))} /></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Passengers</span><input type="number" className={inputCls} value={f.passengers ?? ''} onChange={(ev) => set('passengers', ev.target.value ? Number(ev.target.value) : null)} /></label>

        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">From{isPickup ? '' : ' (mine gate)'}</span>{isPickup ? otherSelect : gateSelect}</label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">To{isPickup ? ' (mine gate)' : ''}</span>{isPickup ? gateSelect : otherSelect}</label>

        <div className="sm:col-span-2">
          <span className="mb-1 block text-xs font-medium text-navy">Reason / note <span className="font-normal text-status-neutral">(optional)</span></span>
          <div className="mb-1.5 flex flex-wrap gap-1">
            {RUN_REASONS.map((r) => (
              <button key={r} type="button" onClick={() => set('notes', f.notes === r ? '' : r)}
                className={`rounded-full border px-2 py-0.5 text-[11px] ${f.notes === r ? 'border-brand bg-brand-tint text-brand' : 'border-black/15 text-status-neutral hover:border-brand'}`}>{r}</button>
            ))}
          </div>
          <input value={f.notes} onChange={(ev) => set('notes', ev.target.value)} placeholder="e.g. extra trip, breakdown cover…" className={inputCls} />
        </div>
      </div>
      <p className="mt-2 text-[11px] text-status-neutral">{isPickup
        ? 'Pickup: workers travel to the mine — search where you collect them; the destination defaults to Main Mine Gate (switchable to TWE).'
        : 'Knock-off: workers leave the mine — origin defaults to Main Mine Gate (switchable to TWE); search where you drop them.'}</p>
    </Modal>
  )
}

function blank(branch: BranchCode, date: string): AllocationInput {
  return { branch, date, trip_type: 'pickup', driver_name: '', fleet_no: '', reg_no: '', route_id: '', location: '', departure_time: '', passengers: null, planned_km: 0, notes: '' }
}

function AllocEmailModal({ open, onClose, date, branchLabel, pickups, knockoffs, plannedIds }: { open: boolean; onClose: () => void; date: string; branchLabel: string; pickups: Allocation[]; knockoffs: Allocation[]; plannedIds: Set<string> }) {
  const recipients = useRecipients()
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [name, setName] = useState(''); const [email, setEmail] = useState('')
  const [wasOpen, setWasOpen] = useState(false)
  if (open && !wasOpen) { setWasOpen(true); setSel(new Set(recipients.map((r) => r.id))) }
  if (!open && wasOpen) setWasOpen(false)

  function toggle(id: string) { setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n }) }
  function add() {
    if (!isValidEmail(email)) return
    const r = recipientsStore.add(name || email, email)
    setSel((s) => new Set(s).add(r.id)); setName(''); setEmail('')
  }
  function send() {
    const chosen = recipients.filter((r) => sel.has(r.id))
    if (!chosen.length) return
    downloadTablePdf(allocPdf(date, branchLabel, pickups, knockoffs, plannedIds))
    const to = chosen.map((r) => r.email).join(',')
    const subject = `Bus Allocation — ${branchLabel} — ${date}`
    const body = `Good day,\n\nPlease find attached the bus allocation for ${date} (${branchLabel}).\n\nKind regards,`
    const a = document.createElement('a')
    a.href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    a.click()
    onClose()
  }
  const selCount = recipients.filter((r) => sel.has(r.id)).length

  return (
    <Modal open={open} onClose={onClose} title="Email allocation" subtitle={`${branchLabel} · ${date} · ${pickups.length + knockoffs.length} runs`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={send} disabled={selCount === 0}><Mail size={15} /> Download PDF &amp; open email ({selCount})</Button></>}>
      <div className="space-y-3">
        <div className="rounded-lg border border-black/10">
          {recipients.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-status-neutral">No saved recipients yet — add one below.</p>
          ) : (
            <div className="divide-y divide-black/5">
              {recipients.map((r) => (
                <label key={r.id} className="flex cursor-pointer items-center gap-3 px-4 py-2 text-sm hover:bg-canvas">
                  <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} className="accent-brand" />
                  <span className="flex-1"><span className="font-medium text-navy">{r.name || r.email}</span>{r.name && <span className="ml-1 text-status-neutral">{r.email}</span>}</span>
                  <button onClick={(e) => { e.preventDefault(); recipientsStore.remove(r.id) }} className="rounded p-1 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical"><Trash2 size={13} /></button>
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block flex-1"><span className="mb-1 block text-xs font-medium text-navy">Name (optional)</span><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="block flex-1"><span className="mb-1 block text-xs font-medium text-navy">Email</span><input type="email" className={inputCls} placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /></label>
          <Button variant="secondary" onClick={add} disabled={!isValidEmail(email)}><Plus size={15} /> Add</Button>
        </div>
        <p className="rounded-lg bg-canvas px-3 py-2 text-[11px] text-status-neutral">This downloads the allocation <b>PDF</b> and opens your email app with the recipients and a summary prefilled — then attach the downloaded PDF.</p>
      </div>
    </Modal>
  )
}

function AllocImportModal({ open, onClose, branch }: { open: boolean; onClose: () => void; branch: BranchCode }) {
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState<AllocImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<number | null>(null)

  function close() { setFileName(''); setParsed(null); setBusy(false); setDone(null); onClose() }
  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return
    setFileName(file.name); setBusy(true); setDone(null)
    try { setParsed(await parseAllocations(file, branch)) } catch { setParsed({ valid: [], errors: [{ row: 0, reason: 'Could not read file. Use the template.' }] }) } finally { setBusy(false) }
    e.target.value = ''
  }
  function commit() { if (!parsed) return; allocationsStore.bulkAdd(parsed.valid); setDone(parsed.valid.length); setParsed(null) }

  return (
    <Modal open={open} onClose={close} title="Bulk upload daily allocation" subtitle="Upload the day sheet — Date, Driver, Fleet No, Reg No, Location, Time, Passengers."
      footer={done !== null ? <Button onClick={close}>Done</Button> : <><Button variant="secondary" onClick={close}>Cancel</Button><Button onClick={commit} disabled={!parsed || parsed.valid.length === 0}>Import {parsed?.valid.length ?? 0} run(s)</Button></>}>
      <div className="mb-4 flex items-center justify-between rounded-lg bg-canvas px-4 py-3">
        <div className="text-sm text-navy"><div className="font-medium">Match your daily format</div><div className="text-xs text-status-neutral">Section/header rows and blanks are skipped automatically.</div></div>
        <Button variant="secondary" onClick={downloadAllocTemplate}><Download size={15} /> Template</Button>
      </div>
      {done === null && (
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-navy/20 bg-white px-6 py-8 text-center hover:border-brand">
          <UploadCloud size={26} className="text-brand" />
          <span className="text-sm font-medium text-navy">Click to choose an .xlsx file</span>
          <span className="text-xs text-status-neutral">{fileName || 'No file selected'}</span>
          <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={onFile} />
        </label>
      )}
      {busy && <p className="mt-4 text-sm text-status-neutral">Reading file…</p>}
      {parsed && !busy && (
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-2 rounded-lg border border-status-good/30 bg-status-good/5 px-3 py-2 text-sm text-status-good"><CheckCircle2 size={16} /> {parsed.valid.length} run(s) ready to import</div>
          {parsed.errors.length > 0 && (
            <div className="rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">
              <div className="mb-1 flex items-center gap-2 font-medium"><AlertTriangle size={16} /> {parsed.errors.length} row(s) skipped</div>
              <ul className="ml-6 list-disc space-y-0.5 text-xs">{parsed.errors.slice(0, 6).map((e, i) => <li key={i}>Row {e.row}: {e.reason}</li>)}</ul>
            </div>
          )}
        </div>
      )}
      {done !== null && <div className="mt-4 flex flex-col items-center gap-2 rounded-xl bg-canvas px-6 py-8 text-center"><CheckCircle2 size={26} className="text-status-good" /><div className="font-display text-base font-semibold text-navy">Imported {done} run(s)</div></div>}
    </Modal>
  )
}
