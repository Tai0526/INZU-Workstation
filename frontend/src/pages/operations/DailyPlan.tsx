import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Pencil, Trash2, Download, FileText, ArrowRight, Bus, Clock, Check, MapPin, X, Search, CalendarRange, Repeat, ChevronDown, ArrowUp, ArrowDown } from 'lucide-react'
import { AttentionStrip, DayNav, MultiSelect, ExportMenu, FilterChips, IssueTag, PeriodHeading, PeriodRow, SearchBox, Segmented, StatTile, periodOf, type PeriodKey } from '@/components/ops/kit'
import clsx from 'clsx'
import { useAuth } from '@/auth/AuthContext'
import { ROLES, BRANCHES, type BranchCode } from '@/lib/roles'
import { canEdit } from '@/lib/permissions'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'
import { useVehicles } from '@/lib/fleet/store'
import { useDrivers } from '@/lib/drivers/store'
import { useDailyPlan, dailyPlanStore } from '@/lib/operations/store'
import { plannedTwice } from '@/lib/operations/logRuns'
import { useLocations, locationsStore } from '@/lib/operations/locations'
import { DEFAULT_TO_LOCATION, TRIP_LABEL, type DailyPlanInput, type DailyPlanTrip, type TripType } from '@/lib/operations/types'
import { exportDailyPlan } from '@/lib/operations/excel'
import {
  CHANGE_REASONS, DAY_LONG, changeNote, describeChange, linkToMaster, masterPlanStore, masterTripsToLoad, useMasterLinks, useMasterPlan, weekdayOf,
  type TripCore,
} from '@/lib/operations/masterPlan'
import { downloadTablePdf, type PdfTable } from '@/lib/reports/pdfDoc'

const GATE = DEFAULT_TO_LOCATION
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const todayISO = () => iso(new Date())
const tomorrowISO = () => { const d = new Date(); d.setDate(d.getDate() + 1); return iso(d) }
const prettyDate = (s: string) => { const d = new Date(`${s}T00:00:00`); return isNaN(d.getTime()) ? s : d.toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' }) }
const inputCls = 'w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-brand'
const cellCls = 'w-full rounded-md border border-black/15 bg-white px-2 py-1.5 text-sm text-navy outline-none focus:border-brand'
const filterCls = 'rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-navy outline-none focus:border-brand'
const routeOf = (t: DailyPlanTrip) => `${t.from_location} → ${t.to_location}`
const NONE = '__none__' // filter value for "no time" / "no driver"
const uniqSorted = (xs: string[]) => [...new Set(xs)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
// Keep a chosen filter value selectable even on a day that doesn't have it.
const withSelected = (opts: string[], sel: string) => (sel && sel !== NONE && !opts.includes(sel) ? [sel, ...opts] : opts)

// Make a row's two ends consistent with its type (the Main Mine Gate end auto-fills).
function withGate(row: DraftRow, t: TripType): DraftRow {
  return t === 'pickup'
    ? { ...row, trip_type: t, to_location: GATE, from_location: row.from_location === GATE ? '' : row.from_location }
    : { ...row, trip_type: t, from_location: GATE, to_location: row.to_location === GATE ? '' : row.to_location }
}

interface DraftRow {
  trip_type: TripType; fleet_no: string; reg_no: string; from_location: string; to_location: string; departure_time: string; driver_name: string
  // Rows loaded from the Master Plan remember what was planned, so a change on the day asks why.
  masterId?: string; origin?: TripCore; reason?: string; note?: string
}
const blankRow = (t: TripType): DraftRow => withGate({ trip_type: t, fleet_no: '', reg_no: '', from_location: '', to_location: '', departure_time: '', driver_name: '' }, t)
const isBlankRow = (r: DraftRow) => !r.fleet_no.trim() && !r.from_location.replace(GATE, '').trim() && !r.to_location.replace(GATE, '').trim() && !r.departure_time && !r.driver_name
const rowChanges = (r: DraftRow) => (r.origin ? describeChange(r.origin, r) : [])
// A row's current value stays selectable even if it's no longer in the list (bus inactive, place removed, driver left).
const keepVal = (opts: string[], val: string) => (val && !opts.includes(val) ? [val, ...opts] : opts)
const joinNotes = (a: string, b: string) => [a.trim(), b.trim()].filter(Boolean).join(' · ')

// The bus picked to replace another — offered to take over the replaced bus's other trips.
interface SwapAsk { from: string; to: string; reg: string; row: number; others: number[] }

function TypePill({ type }: { type: TripType }) {
  return <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-semibold', type === 'pickup' ? 'bg-brand-tint text-brand' : 'bg-status-warning/15 text-[#8a6d10]')}>{TRIP_LABEL[type]}</span>
}

export default function DailyPlan() {
  const { user } = useAuth()
  const role = user!.role
  const branch = user!.branch
  const branchLabel = BRANCHES.find((b) => b.code === branch)!.short
  const canPlan = canEdit(role, 'operations') || role === 'route_supervisor'

  const vehicles = useVehicles().filter((v) => v.branch === branch && v.status === 'active')
  const drivers = useDrivers().filter((d) => d.branch === branch)
  const plan = useDailyPlan()
  const locationOptions = useLocations(branch)

  // Planning is for the NEXT day by default (done the evening before / in the office).
  const [date, setDate] = useState(tomorrowISO())
  const [defaultType, setDefaultType] = useState<TripType>('pickup')
  const [rows, setRows] = useState<DraftRow[]>([blankRow('pickup'), blankRow('pickup'), blankRow('pickup')])
  const [editing, setEditing] = useState<DailyPlanTrip | null>(null)
  const [placesOpen, setPlacesOpen] = useState(false)
  const [error, setError] = useState('')
  const [swap, setSwap] = useState<SwapAsk | null>(null)
  const [sheetOpen, setSheetOpen] = useState<boolean | null>(null) // null = decide from the day (open when empty)

  const trips = useMemo(
    () => plan.filter((t) => t.branch === branch && t.date === date).sort((a, b) => (a.departure_time || '').localeCompare(b.departure_time || '')),
    [plan, branch, date],
  )

  // Master Plan → prefill this day. Only runs the day doesn't have yet, so loading twice never duplicates.
  // Loads onto the "Plan trips for…" sheet (not straight into the plan) so the day's changes are made before saving.
  useMasterPlan(); useMasterLinks()
  const masterForDay = masterPlanStore.forDate(branch, date)
  const toLoad = masterTripsToLoad(branch, date, trips, rows)
  const masterOnSheet = rows.filter((r) => r.masterId).length
  const weekdayName = DAY_LONG[weekdayOf(date)]
  function loadMaster() {
    if (!toLoad.length) return
    const add: DraftRow[] = toLoad.map((t) => {
      const core: TripCore = { trip_type: t.trip_type, fleet_no: t.fleet_no, from_location: t.from_location, to_location: t.to_location, departure_time: t.departure_time, driver_name: t.driver_name }
      return { ...core, reg_no: t.reg_no, masterId: t.id, origin: core, reason: '', note: '' }
    })
    setRows((rs) => [...rs.filter((r) => !isBlankRow(r)), ...add])
    setSheetOpen(true)
    setError('')
  }
  // The sheet belongs to one date — a new date starts a fresh sheet.
  const [sheetDate, setSheetDate] = useState(date)
  if (sheetDate !== date) { setSheetDate(date); setRows([blankRow(defaultType), blankRow(defaultType), blankRow(defaultType)]); setSwap(null); setError(''); setSheetOpen(null) }
  const showReasonCol = rows.some((r) => r.origin)

  // Find a trip: free-text search + Time / Type / Bus / Route / Driver filters.
  const [q, setQ] = useState('')
  const [fTime, setFTime] = useState('')
  const [fType, setFType] = useState<'' | TripType>('')
  const [fBus, setFBus] = useState<string[]>([]) // several buses at once
  const [fRoute, setFRoute] = useState('')
  const [fDriver, setFDriver] = useState('')
  const filtering = !!(q.trim() || fTime || fType || fBus.length || fRoute || fDriver)
  function clearFilters() { setQ(''); setFTime(''); setFType(''); setFBus([]); setFRoute(''); setFDriver('') }

  const timeOpts = withSelected(uniqSorted(trips.map((t) => t.departure_time).filter(Boolean)), fTime)
  const busOpts = uniqSorted([...trips.map((t) => t.fleet_no).filter(Boolean), ...fBus])
  const routeOpts = withSelected(uniqSorted(trips.map(routeOf)), fRoute)
  const driverOpts = withSelected(uniqSorted(trips.map((t) => t.driver_name).filter(Boolean)), fDriver)
  const hasNoTime = trips.some((t) => !t.departure_time)
  const hasNoDriver = trips.some((t) => !t.driver_name)

  // Problems in the day's plan: the same bus or driver twice at one time, no driver, no time.
  const issues = useMemo(() => {
    const m = new Map<string, string[]>()
    const add = (id: string, msg: string) => m.set(id, [...(m.get(id) ?? []), msg])
    const clash = (key: (t: DailyPlanTrip) => string, what: string) => {
      const g = new Map<string, DailyPlanTrip[]>()
      for (const t of trips) { const k = key(t); if (k) g.set(k, [...(g.get(k) ?? []), t]) }
      for (const list of g.values()) if (list.length > 1) for (const t of list) add(t.id, `${what} twice at ${t.departure_time}`)
    }
    clash((t) => (t.fleet_no && t.departure_time ? `${t.fleet_no}|${t.departure_time}` : ''), 'Bus')
    clash((t) => (t.driver_name && t.departure_time ? `${t.driver_name}|${t.departure_time}` : ''), 'Driver')
    for (const [id, other] of plannedTwice(trips, (t) => t.id)) add(id, `Same trip as ${other}?`)
    for (const t of trips) { if (!t.driver_name) add(t.id, 'No driver'); if (!t.departure_time) add(t.id, 'No time') }
    return m
  }, [trips])
  type Show = 'all' | 'attention' | 'changed'
  const [show, setShow] = useState<Show>('all')
  const [moreFilters, setMoreFilters] = useState(false) // phones: dropdown filters fold behind a button
  const isChanged = (t: DailyPlanTrip) => !!t.notes

  const base = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return trips.filter((t) => {
      if (fTime && (fTime === NONE ? !!t.departure_time : t.departure_time !== fTime)) return false
      if (fType && t.trip_type !== fType) return false
      if (fBus.length && !fBus.includes(t.fleet_no)) return false
      if (fRoute && routeOf(t) !== fRoute) return false
      if (fDriver && (fDriver === NONE ? !!t.driver_name : t.driver_name !== fDriver)) return false
      if (words.length) {
        // Every word must appear somewhere in the trip, so "INZ 12 kisasa" narrows fast.
        const hay = [t.departure_time, TRIP_LABEL[t.trip_type], t.fleet_no, t.reg_no, t.from_location, t.to_location, t.driver_name, t.notes].join(' ').toLowerCase()
        if (!words.every((w) => hay.includes(w))) return false
      }
      return true
    })
  }, [trips, q, fTime, fType, fBus, fRoute, fDriver])
  const shown = show === 'attention' ? base.filter((t) => issues.has(t.id)) : show === 'changed' ? base.filter(isChanged) : base
  const anyFilter = filtering || show !== 'all'
  function clearAll() { clearFilters(); setShow('all') }
  const attentionCount = trips.filter((t) => issues.has(t.id)).length
  const issueSummary = (() => {
    const all = [...issues.values()].flat()
    const n = (pre: string) => new Set(trips.filter((t) => issues.get(t.id)?.some((x) => x.startsWith(pre))).map((t) => t.id)).size
    return [
      n('Bus twice') && `${n('Bus twice')} trips share a bus at the same time`,
      n('Driver twice') && `${n('Driver twice')} trips share a driver at the same time`,
      n('Same trip') && `${n('Same trip')} look like one trip planned twice`,
      n('No driver') && `${n('No driver')} without a driver`,
      n('No time') && `${n('No time')} without a time`,
    ].filter(Boolean).join(' · ') || (all.length ? 'check the highlighted trips' : '')
  })()
  // Group the (time-sorted) list by time of day.
  // Sort by any column. Time (earliest first) keeps the Morning / Afternoon / Evening groups.
  type SortKey = 'time' | 'type' | 'bus' | 'route' | 'driver'
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'time', dir: 1 })
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }))
  const sortVal: Record<SortKey, (t: DailyPlanTrip) => string> = {
    time: (t) => t.departure_time || '99:99', type: (t) => TRIP_LABEL[t.trip_type], bus: (t) => t.fleet_no,
    route: (t) => routeOf(t), driver: (t) => t.driver_name || '\uffff',
  }
  const sorted = [...shown].sort((a, b) => sort.dir * (sortVal[sort.key](a).localeCompare(sortVal[sort.key](b), undefined, { numeric: true }) || (a.departure_time || '99').localeCompare(b.departure_time || '99')))
  const grouped = sort.key === 'time' && sort.dir === 1
  const groups: { key: PeriodKey | 'all'; items: DailyPlanTrip[] }[] = grouped
    ? (['morning', 'afternoon', 'evening', 'none'] as PeriodKey[]).map((k) => ({ key: k, items: sorted.filter((t) => periodOf(t.departure_time) === k) })).filter((g) => g.items.length)
    : [{ key: 'all', items: sorted }]
  const sortTh = (key: SortKey, label: string) => (
    <th className="px-4 py-2.5 font-medium" aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button onClick={() => sortBy(key)} className={clsx('inline-flex items-center gap-1 hover:text-white', sort.key === key ? 'text-white' : 'text-white/75')}>
        {label}{sort.key === key && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </button>
    </th>
  )
  // The planning sheet folds away once the day has trips, so the plan itself is in view.
  const sheetHasWork = rows.some((r) => !isBlankRow(r))
  const sheetShown = sheetOpen ?? (trips.length === 0 || sheetHasWork)

  const pickups = shown.filter((t) => t.trip_type !== 'knockoff')
  const knockoffs = shown.filter((t) => t.trip_type === 'knockoff')

  function setRow(i: number, patch: Partial<DraftRow>) { setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r))); setError('') }
  function setRowType(i: number, t: TripType) { setRows((rs) => rs.map((r, idx) => (idx === i ? withGate(r, t) : r))) }
  function onFleet(i: number, v: string) {
    const veh = vehicles.find((x) => x.fleet_no === v)
    const old = rows[i].fleet_no
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, fleet_no: v, reg_no: veh ? veh.reg_plate : '' } : r)))
    setError('')
    // Swapping one bus for another: offer to hand the replaced bus's other trips over too (optional).
    const others = old && v && v !== old ? rows.flatMap((r, j) => (j !== i && r.fleet_no === old ? [j] : [])) : []
    if (others.length) setSwap({ from: old, to: v, reg: veh ? veh.reg_plate : '', row: i, others })
  }
  function applySwap(moveAll: boolean, reason: string, note: string) {
    if (!swap) return
    const hit = new Set(moveAll ? [swap.row, ...swap.others] : [swap.row])
    setRows((rs) => rs.map((r, j) => {
      if (!hit.has(j)) return r
      const moved = j === swap.row ? r : { ...r, fleet_no: swap.to, reg_no: swap.reg }
      return reason ? { ...moved, reason, note } : moved
    }))
    setSwap(null)
  }
  function addRow() { setRows((rs) => [...rs, blankRow(defaultType)]) }
  function removeRow(i: number) { setRows((rs) => (rs.length > 1 ? rs.filter((_, idx) => idx !== i) : rs)) }
  function chooseDefault(t: TripType) {
    setDefaultType(t)
    // Re-type any still-empty rows so a batch of pickups (or knock-offs) is one click.
    setRows((rs) => rs.map((r) => (!r.fleet_no.trim() && !r.from_location.replace(GATE, '').trim() && !r.to_location.replace(GATE, '').trim() ? withGate(r, t) : r)))
  }

  const isReadyRow = (r: DraftRow) => !!(r.fleet_no.trim() && r.from_location.trim() && r.to_location.trim())
  const readyRows = rows.filter(isReadyRow)
  function saveAll() {
    if (readyRows.length === 0) return setError('Fill in at least one row — bus and both locations.')
    const noReason = readyRows.filter((r) => rowChanges(r).length && !r.reason)
    if (noReason.length) return setError(`${noReason.length} trip${noReason.length === 1 ? ' differs' : 's differ'} from the Master Plan — pick a reason for the change (highlighted) before saving.`)
    const payloads: DailyPlanInput[] = readyRows.map((r) => {
      const changes = rowChanges(r)
      return {
        branch, date, trip_type: r.trip_type, driver_name: r.driver_name.trim(), fleet_no: r.fleet_no.trim(), reg_no: r.reg_no.trim(),
        from_location: r.from_location.trim(), to_location: r.to_location.trim(), departure_time: r.departure_time,
        notes: changes.length ? changeNote(r.reason!, r.note ?? '', changes) : '',
      }
    })
    const created = dailyPlanStore.bulkAdd(payloads)
    linkToMaster(branch, readyRows.flatMap((r, idx) => (r.masterId ? [{ tripId: created[idx].id, masterId: r.masterId, date }] : [])))
    // Half-filled rows stay on the sheet rather than vanishing.
    const left = rows.filter((r) => !isReadyRow(r) && !isBlankRow(r))
    setRows(left.length ? left : [blankRow(defaultType), blankRow(defaultType), blankRow(defaultType)])
    setError('')
  }

  function exportPdf() {
    const head = ['Time', 'Driver', 'Bus', 'Reg No', 'From', 'To']
    const rowsOf = (list: DailyPlanTrip[]) => list.map((t) => [t.departure_time || '-', t.driver_name || '-', t.fleet_no, t.reg_no || '-', t.from_location, t.to_location])
    const tables: PdfTable[] = [
      { heading: `Pickups (${pickups.length})`, head, rows: rowsOf(pickups) },
      { heading: `Knock-offs (${knockoffs.length})`, head, rows: rowsOf(knockoffs) },
    ]
    downloadTablePdf({ title: `Daily Movement Plan — ${branchLabel}`, subtitle: `${date} · ${shown.length} trips${filtering ? ' (filtered)' : ''}`, tables, landscape: true, filename: `Daily Plan - ${branchLabel} - ${date}.pdf` })
  }

  const actions = (t: DailyPlanTrip, big = false) => canPlan && (
    <div className="flex justify-end gap-1">
      <button onClick={() => setEditing(t)} className={clsx('rounded-md text-status-neutral hover:bg-canvas hover:text-navy', big ? 'p-2' : 'p-1.5')} title="Edit"><Pencil size={big ? 15 : 14} /></button>
      <button onClick={() => confirm('Remove this trip?') && dailyPlanStore.remove(t.id)} className={clsx('rounded-md text-status-neutral hover:bg-status-critical/10 hover:text-status-critical', big ? 'p-2' : 'p-1.5')} title="Remove"><Trash2 size={big ? 15 : 14} /></button>
    </div>
  )
  const issueTags = (t: DailyPlanTrip) => issues.get(t.id)?.map((x) => <IssueTag key={x}>{x}</IssueTag>)

  return (
    <div className="page space-y-4">
      <p className="max-w-3xl text-sm text-status-neutral">
        Plan the day's <span className="font-medium text-navy">intended movements</span> — usually for <span className="font-medium text-navy">tomorrow</span>.
        Load the <Link to="/operations/master-plan" className="font-medium text-brand hover:underline">Master Plan</Link>, change only what's different, and save.
        <span className="font-medium text-navy"> Bus Allocation</span> then records what actually ran.
      </p>

      {/* Day + export */}
      <div className="flex flex-wrap items-center gap-2">
        <DayNav date={date} onChange={setDate} shortcuts={[{ label: 'Today', date: todayISO() }, { label: 'Tomorrow', date: tomorrowISO() }]} />
        <span className="text-sm font-medium text-navy">{prettyDate(date)}</span>
        <div className="sm:ml-auto">
          <ExportMenu disabled={shown.length === 0} items={[
            { label: 'Excel', icon: <Download size={14} />, onClick: () => exportDailyPlan(shown, branchLabel) },
            { label: 'PDF', icon: <FileText size={14} />, onClick: exportPdf },
          ]} />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        <StatTile label="Trips" value={trips.length} onClick={clearAll} active={false} />
        <StatTile label="Pickups" value={trips.filter((t) => t.trip_type !== 'knockoff').length} onClick={() => setFType(fType === 'pickup' ? '' : 'pickup')} active={fType === 'pickup'} />
        <StatTile label="Knock-offs" value={trips.filter((t) => t.trip_type === 'knockoff').length} onClick={() => setFType(fType === 'knockoff' ? '' : 'knockoff')} active={fType === 'knockoff'} />
        <StatTile label="Changed from Master" value={trips.filter(isChanged).length} onClick={() => setShow(show === 'changed' ? 'all' : 'changed')} active={show === 'changed'} />
        <StatTile label="Needs attention" value={attentionCount} tone={attentionCount ? 'warning' : 'neutral'} onClick={() => setShow(show === 'attention' ? 'all' : 'attention')} active={show === 'attention'} />
      </div>

      {/* Master Plan prefill */}
      {canPlan && (masterForDay.length === 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-status-neutral">
          <CalendarRange size={13} /> No Master Plan trips run on {weekdayName}s.
          <Link to="/operations/master-plan" className="font-medium text-brand hover:underline">Set up the Master Plan</Link> to prefill days like this.
        </p>
      ) : toLoad.length === 0 ? (
        masterOnSheet > 0
          ? <p className="flex items-center gap-1.5 text-xs text-navy"><CalendarRange size={13} className="text-brand" /> {masterOnSheet} Master Plan trip{masterOnSheet === 1 ? ' is' : 's are'} on the sheet below — make today's changes, then save.</p>
          : <p className="flex items-center gap-1.5 text-xs text-status-good"><Check size={13} /> All {masterForDay.length} Master Plan trips for {weekdayName} are in this day's plan.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-brand/30 bg-brand-tint px-4 py-3">
          <CalendarRange size={18} className="shrink-0 text-brand" />
          <div className="min-w-[200px] flex-1 text-sm text-navy">
            <b>Master Plan has {masterForDay.length} trip{masterForDay.length === 1 ? '' : 's'} for {weekdayName}.</b>{' '}
            {toLoad.length === masterForDay.length ? 'Load them, change only what is different today, then save.' : `${toLoad.length} ${toLoad.length === 1 ? 'is' : 'are'} not in this day's plan yet.`}
          </div>
          <Button onClick={loadMaster}><CalendarRange size={15} /> Load {toLoad.length} trip{toLoad.length === 1 ? '' : 's'}</Button>
        </div>
      ))}

      {/* Planning sheet — folds away once the day has trips */}
      {canPlan && (
        <div className="card p-4">
          <div className={clsx('flex flex-wrap items-center gap-2', sheetShown && 'mb-3')}>
            <button onClick={() => setSheetOpen(!sheetShown)} className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-navy">
              <ChevronDown size={16} className={clsx('transition', !sheetShown && '-rotate-90')} /> Plan trips for {prettyDate(date)}
            </button>
            {!sheetShown && <span className="text-xs text-status-neutral">{trips.length} planned{sheetHasWork ? ` · ${readyRows.length} on the sheet` : ''}</span>}
            {sheetShown ? <>
              <span className="text-xs text-status-neutral">New rows:</span>
              <Segmented size="xs" options={[['pickup', TRIP_LABEL.pickup], ['knockoff', TRIP_LABEL.knockoff]] as const} value={defaultType} onChange={chooseDefault} />
              <Button variant="secondary" onClick={() => setPlacesOpen(true)}><MapPin size={14} /> Places</Button>
              <span className="ml-auto text-xs text-status-neutral">{readyRows.length} ready</span>
            </> : <Button className="ml-auto" onClick={() => setSheetOpen(true)}><Plus size={15} /> Add trips</Button>}
          </div>

          {sheetShown && <>
          {error && <div className="mb-3 rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{error}</div>}

          <div className="overflow-x-auto rounded-lg border border-black/10">
            <table className={clsx('w-full text-left', showReasonCol ? 'min-w-[1120px]' : 'min-w-[820px]')}>
              <thead className="bg-canvas text-[10px] uppercase tracking-wide text-status-neutral">
                <tr>
                  <th className="px-2 py-2 font-medium">Type</th>
                  <th className="px-2 py-2 font-medium">Bus</th>
                  <th className="px-2 py-2 font-medium">Reg</th>
                  <th className="px-2 py-2 font-medium">From</th>
                  <th className="px-2 py-2 font-medium">To</th>
                  <th className="px-2 py-2 font-medium">Time</th>
                  <th className="px-2 py-2 font-medium">Driver</th>
                  {showReasonCol && <th className="px-2 py-2 font-medium">Change from Master Plan</th>}
                  <th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => { const changes = rowChanges(r); return (
                  <tr key={i} className={clsx('border-t border-black/5', changes.length > 0 && 'bg-status-warning/5')}>
                    <td className="px-1.5 py-1 w-28"><select className={cellCls} value={r.trip_type} onChange={(e) => setRowType(i, e.target.value as TripType)}><option value="pickup">Pickup</option><option value="knockoff">Knock-off</option></select></td>
                    <td className="px-1.5 py-1 w-28"><select className={cellCls} value={r.fleet_no} onChange={(e) => onFleet(i, e.target.value)}><option value="">Bus…</option>{keepVal(vehicles.map((v) => v.fleet_no), r.fleet_no).map((n) => <option key={n} value={n}>{n}</option>)}</select></td>
                    <td className="whitespace-nowrap px-2 py-1 text-sm text-status-neutral">{r.reg_no || '—'}</td>
                    <td className="px-1.5 py-1"><select className={clsx(cellCls, r.from_location === GATE && 'font-medium text-brand')} value={r.from_location} onChange={(e) => setRow(i, { from_location: e.target.value })}><option value="">From…</option>{keepVal(locationOptions, r.from_location).map((n) => <option key={n} value={n}>{n}</option>)}</select></td>
                    <td className="px-1.5 py-1"><select className={clsx(cellCls, r.to_location === GATE && 'font-medium text-brand')} value={r.to_location} onChange={(e) => setRow(i, { to_location: e.target.value })}><option value="">To…</option>{keepVal(locationOptions, r.to_location).map((n) => <option key={n} value={n}>{n}</option>)}</select></td>
                    <td className="px-1.5 py-1 w-28"><input type="time" className={cellCls} value={r.departure_time} onChange={(e) => setRow(i, { departure_time: e.target.value })} /></td>
                    <td className="px-1.5 py-1 w-40"><select className={cellCls} value={r.driver_name} onChange={(e) => setRow(i, { driver_name: e.target.value })}><option value="">Driver…</option>{keepVal(drivers.map((dr) => dr.full_name), r.driver_name).map((n) => <option key={n} value={n}>{n}</option>)}</select></td>
                    {showReasonCol && (
                      <td className="w-64 px-1.5 py-1">
                        {!r.origin ? null : changes.length === 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-canvas px-2 py-0.5 text-[11px] font-medium text-status-neutral"><CalendarRange size={11} /> As planned</span>
                        ) : (
                          <div className="flex gap-1" title={changes.join('\n')}>
                            <select className={clsx(cellCls, 'w-32 shrink-0', !r.reason && 'border-status-critical/60 bg-status-critical/5')} value={r.reason ?? ''} onChange={(e) => setRow(i, { reason: e.target.value })}>
                              <option value="">Reason…</option>{CHANGE_REASONS.map((x) => <option key={x} value={x}>{x}</option>)}
                            </select>
                            <input className={cellCls} placeholder="Note (optional)" value={r.note ?? ''} onChange={(e) => setRow(i, { note: e.target.value })} />
                          </div>
                        )}
                      </td>
                    )}
                    <td className="px-1.5 py-1"><button onClick={() => removeRow(i)} className="rounded p-1 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical"><Trash2 size={14} /></button></td>
                  </tr>
                ) })}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button onClick={addRow} className="inline-flex items-center gap-1 rounded-lg border border-dashed border-navy/25 px-3 py-1.5 text-xs font-medium text-brand hover:border-brand"><Plus size={14} /> Add row</button>
            <Button className="ml-auto" onClick={saveAll} disabled={readyRows.length === 0}><Check size={15} /> Save {readyRows.length} trip{readyRows.length === 1 ? '' : 's'}</Button>
          </div>
          </>}
        </div>
      )}

      {/* The day's plan */}
      {trips.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 py-12 text-center text-sm text-status-neutral">
          <Bus size={26} className="text-status-neutral/60" /> No trips planned for {prettyDate(date)}.{canPlan && ' Load the Master Plan or add trips above.'}
        </div>
      ) : (
        <>
          {attentionCount > 0 && show !== 'attention' && (
            <AttentionStrip count={attentionCount} hint={issueSummary}
              action={<button onClick={() => setShow('attention')} className="text-xs font-semibold text-brand hover:underline">Show them</button>} />
          )}

          {/* Find a trip */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <SearchBox value={q} onChange={setQ} placeholder="Search bus, reg, place, driver, time…" className="sm:max-w-xs" />
              <Segmented options={[['', 'All types'], ['pickup', 'Pickups'], ['knockoff', 'Knock-offs']] as const} value={fType} onChange={setFType} />
              <button onClick={() => setMoreFilters((m) => !m)} className={clsx('rounded-lg border px-3 py-2 text-xs font-semibold md:hidden', moreFilters || fTime || fBus.length || fRoute || fDriver ? 'border-navy bg-navy text-white' : 'border-black/15 bg-white text-navy')}>
                Filters{[fTime, fBus.length, fRoute, fDriver].filter(Boolean).length ? ` · ${[fTime, fBus.length, fRoute, fDriver].filter(Boolean).length}` : ''}
              </button>
              <select value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [k, d] = e.target.value.split(':'); setSort({ key: k as SortKey, dir: Number(d) as 1 | -1 }) }} className={clsx(filterCls, 'md:hidden')} aria-label="Sort trips">
                <option value="time:1">Sort: time (earliest)</option><option value="time:-1">Sort: time (latest)</option>
                <option value="bus:1">Sort: bus</option><option value="route:1">Sort: route</option>
                <option value="driver:1">Sort: driver</option><option value="type:1">Sort: type</option>
              </select>
              <div className={clsx(moreFilters ? 'grid w-full grid-cols-2 gap-2 md:contents' : 'hidden md:contents')}>
              <select value={fTime} onChange={(e) => setFTime(e.target.value)} className={filterCls} aria-label="Filter by time">
                <option value="">All times</option>
                {timeOpts.map((v) => <option key={v} value={v}>{v}</option>)}
                {hasNoTime && <option value={NONE}>No time set</option>}
              </select>
              <MultiSelect options={busOpts} value={fBus} onChange={setFBus} allLabel="All buses" noun={['bus', 'buses']} className="min-w-[140px] max-w-[220px]" />
              <select value={fRoute} onChange={(e) => setFRoute(e.target.value)} className={clsx(filterCls, 'max-w-[220px]')} aria-label="Filter by route">
                <option value="">All routes</option>
                {routeOpts.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
              <select value={fDriver} onChange={(e) => setFDriver(e.target.value)} className={clsx(filterCls, 'max-w-[190px]')} aria-label="Filter by driver">
                <option value="">All drivers</option>
                {driverOpts.map((v) => <option key={v} value={v}>{v}</option>)}
                {hasNoDriver && <option value={NONE}>No driver assigned</option>}
              </select>
              </div>
            </div>
            <FilterChips<Show> value={show} onChange={setShow} chips={[
              { key: 'all', label: 'All', count: base.length },
              { key: 'attention', label: 'Needs attention', count: base.filter((t) => issues.has(t.id)).length, attention: true },
              { key: 'changed', label: 'Changed from Master', count: base.filter(isChanged).length },
            ]} clear={anyFilter ? { label: `Clear · ${shown.length} of ${trips.length}`, onClick: clearAll } : null} />
          </div>

          {shown.length === 0 ? (
            <div className="card flex flex-col items-center gap-2 py-10 text-center text-sm text-status-neutral">
              <Search size={22} className="text-status-neutral/60" /> No trips match.
              <button onClick={clearAll} className="text-xs font-medium text-brand hover:underline">Clear filters</button>
            </div>
          ) : (<>
          {/* Desktop table, grouped by time of day */}
          <div className="card hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-navy text-white">
                  <tr>
                    {sortTh('time', 'Time')}{sortTh('type', 'Type')}{sortTh('bus', 'Bus')}{sortTh('route', 'Route')}{sortTh('driver', 'Driver')}
                    {canPlan && <th className="px-4 py-2.5" />}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => [
                    g.key !== 'all' && <PeriodRow key={g.key} period={g.key} count={g.items.length} colSpan={canPlan ? 6 : 5} />,
                    ...g.items.map((t) => (
                      <tr key={t.id} className={clsx('border-t border-black/5', issues.has(t.id) && 'bg-status-warning/[0.06]', editing?.id === t.id && 'ring-2 ring-inset ring-brand')}>
                        <td className={clsx('px-4 py-2.5 font-display font-bold text-navy', issues.has(t.id) && 'border-l-2 border-status-warning')}>{t.departure_time || '—'}</td>
                        <td className="px-4 py-2.5"><TypePill type={t.trip_type} /></td>
                        <td className="px-4 py-2.5 text-navy">{t.fleet_no}{t.reg_no && <span className="text-status-neutral"> · {t.reg_no}</span>}</td>
                        <td className="px-4 py-2.5">
                          <span className="inline-flex items-center gap-1.5">
                            <span className={clsx('font-medium', t.from_location === GATE ? 'text-brand' : 'text-navy')}>{t.from_location}</span>
                            <ArrowRight size={13} className="text-status-neutral" />
                            <span className={clsx('font-medium', t.to_location === GATE ? 'text-brand' : 'text-navy')}>{t.to_location}</span>
                          </span>
                          {t.notes && <div className="mt-0.5 flex items-start gap-1 text-[11px] text-[#8a6d10]"><Repeat size={11} className="mt-0.5 shrink-0" /> {t.notes}</div>}
                          {issues.has(t.id) && <div className="mt-1 flex flex-wrap gap-1">{issueTags(t)}</div>}
                        </td>
                        <td className="px-4 py-2.5 text-status-neutral">{t.driver_name || '—'}</td>
                        {canPlan && <td className="px-4 py-2.5">{actions(t)}</td>}
                      </tr>
                    )),
                  ])}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile cards, grouped by time of day */}
          <div className="space-y-4 md:hidden">
            {groups.map((g) => (
              <div key={g.key}>
                {g.key !== 'all' && <PeriodHeading period={g.key} count={g.items.length} />}
                <div className="space-y-2">
                  {g.items.map((t) => (
                    <div key={t.id} className={clsx('card p-3.5', issues.has(t.id) && 'border-l-4 border-l-status-warning')}>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="inline-flex items-center gap-1 font-display text-base font-bold text-navy"><Clock size={13} className="text-brand" /> {t.departure_time || '—'}</span>
                        <TypePill type={t.trip_type} />
                        <span className="ml-auto">{actions(t, true)}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm">
                        <span className={clsx('font-semibold', t.from_location === GATE ? 'text-brand' : 'text-navy')}>{t.from_location}</span>
                        <ArrowRight size={13} className="shrink-0 text-status-neutral" />
                        <span className={clsx('font-semibold', t.to_location === GATE ? 'text-brand' : 'text-navy')}>{t.to_location}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-status-neutral"><Bus size={11} className="mr-1 inline" />{t.fleet_no}{t.driver_name ? ` · ${t.driver_name}` : ''}</div>
                      {t.notes && <div className="mt-0.5 text-[11px] text-[#8a6d10]"><Repeat size={10} className="mr-1 inline" />{t.notes}</div>}
                      {issues.has(t.id) && <div className="mt-1.5 flex flex-wrap gap-1">{issueTags(t)}</div>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          </>)}
        </>
      )}

      <EditTripModal trip={editing} onClose={() => setEditing(null)} vehicles={vehicles} drivers={drivers} locations={locationOptions} dayTrips={trips} />
      <SwapModal ask={swap} rows={rows} onApply={applySwap} />
      <PlacesModal open={placesOpen} onClose={() => setPlacesOpen(false)} branch={branch} />

      {!ROLES[role].canToggleBranch && <p className="text-xs text-status-neutral">Showing {branchLabel} only.</p>}
      {!canPlan && <p className="text-xs text-status-neutral">View only — Bus Controllers, Route Supervisors and Operations can edit the plan.</p>}
    </div>
  )
}

// Edit a saved trip. Any change on the day records why (kept in the trip's notes), and
// swapping the bus can optionally hand the replaced bus's other trips that day over too.
function EditTripModal({ trip, onClose, vehicles, drivers, locations, dayTrips }: { trip: DailyPlanTrip | null; onClose: () => void; vehicles: any[]; drivers: any[]; locations: string[]; dayTrips: DailyPlanTrip[] }) {
  const [f, setF] = useState<DraftRow | null>(null)
  const [key, setKey] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [moveOthers, setMoveOthers] = useState(false)
  const [err, setErr] = useState('')
  const k = trip?.id ?? ''
  if (k !== key) {
    setKey(k); setReason(''); setNote(''); setMoveOthers(false); setErr('')
    setF(trip ? { trip_type: trip.trip_type, fleet_no: trip.fleet_no, reg_no: trip.reg_no, from_location: trip.from_location, to_location: trip.to_location, departure_time: trip.departure_time, driver_name: trip.driver_name } : null)
  }
  if (!trip || !f) return null

  const set = (patch: Partial<DraftRow>) => { setF((p) => (p ? { ...p, ...patch } : p)); setErr('') }
  const optsFor = (val: string) => (val && !locations.includes(val) ? [val, ...locations] : locations)
  const fleetOpts = f.fleet_no && !vehicles.some((v) => v.fleet_no === f.fleet_no) ? [f.fleet_no, ...vehicles.map((v) => v.fleet_no)] : vehicles.map((v) => v.fleet_no)
  const driverOpts = f.driver_name && !drivers.some((d) => d.full_name === f.driver_name) ? [f.driver_name, ...drivers.map((d) => d.full_name)] : drivers.map((d) => d.full_name)
  function onFleet(v: string) { const veh = vehicles.find((x) => x.fleet_no === v); set({ fleet_no: v, reg_no: veh ? veh.reg_plate : '' }) }

  const changes = describeChange(trip, f)
  const busSwapped = !!f.fleet_no.trim() && f.fleet_no.trim() !== trip.fleet_no.trim()
  const others = busSwapped ? dayTrips.filter((x) => x.id !== trip.id && x.fleet_no === trip.fleet_no) : []

  function save() {
    if (!f!.fleet_no.trim() || !f!.from_location.trim() || !f!.to_location.trim()) return setErr('A trip needs a bus and both places.')
    if (changes.length && !reason) return setErr('Pick a reason for the change.')
    dailyPlanStore.update(trip!.id, {
      trip_type: f!.trip_type, fleet_no: f!.fleet_no.trim(), reg_no: f!.reg_no.trim(), driver_name: f!.driver_name.trim(),
      from_location: f!.from_location.trim(), to_location: f!.to_location.trim(), departure_time: f!.departure_time,
      notes: changes.length ? joinNotes(trip!.notes, changeNote(reason, note, changes)) : trip!.notes,
    })
    if (moveOthers) {
      const swapNote = changeNote(reason, note, [`Bus ${trip!.fleet_no} → ${f!.fleet_no.trim()}`])
      for (const o of others) dailyPlanStore.update(o.id, { fleet_no: f!.fleet_no.trim(), reg_no: f!.reg_no.trim(), notes: joinNotes(o.notes, swapNote) })
    }
    onClose()
  }
  return (
    <Modal open={!!trip} onClose={onClose} title="Edit trip" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Type</span><select className={inputCls} value={f.trip_type} onChange={(e) => set(withGate(f, e.target.value as TripType))}><option value="pickup">Pickup</option><option value="knockoff">Knock-off</option></select></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Departure time</span><input type="time" className={inputCls} value={f.departure_time} onChange={(e) => set({ departure_time: e.target.value })} /></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Bus (fleet no)</span><select className={inputCls} value={f.fleet_no} onChange={(e) => onFleet(e.target.value)}><option value="">Select bus…</option>{fleetOpts.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Reg No</span><div className="flex h-[42px] items-center rounded-lg border border-black/10 bg-canvas px-3 text-sm text-navy">{f.reg_no || '—'}</div></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">From</span><select className={inputCls} value={f.from_location} onChange={(e) => set({ from_location: e.target.value })}><option value="">Select…</option>{optsFor(f.from_location).map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">To</span><select className={inputCls} value={f.to_location} onChange={(e) => set({ to_location: e.target.value })}><option value="">Select…</option>{optsFor(f.to_location).map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <label className="col-span-2 block"><span className="mb-1 block text-xs font-medium text-navy">Driver</span><select className={inputCls} value={f.driver_name} onChange={(e) => set({ driver_name: e.target.value })}><option value="">Select driver…</option>{driverOpts.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
      </div>

      {others.length > 0 && (
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-brand/30 bg-brand-tint px-3 py-2.5 text-sm text-navy">
          <input type="checkbox" className="mt-0.5 accent-[#D16B21]" checked={moveOthers} onChange={(e) => setMoveOthers(e.target.checked)} />
          <span>
            <b>Also move {trip.fleet_no}'s other {others.length} trip{others.length === 1 ? '' : 's'} today to {f.fleet_no}</b>
            <span className="mt-1 block text-xs text-status-neutral">{others.map((o) => `${o.departure_time || '—'} ${o.from_location} → ${o.to_location}`).join(' · ')}</span>
          </span>
        </label>
      )}

      {changes.length > 0 && (
        <div className="mt-4 space-y-2 rounded-lg border border-black/10 bg-canvas/60 p-3">
          <div className="text-xs font-medium text-navy">Why is this trip changing?</div>
          <ul className="list-inside list-disc text-xs text-status-neutral">{changes.map((c) => <li key={c}>{c}</li>)}</ul>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr]">
            <select className={clsx(inputCls, !reason && 'border-status-critical/60')} value={reason} onChange={(e) => { setReason(e.target.value); setErr('') }}>
              <option value="">Reason…</option>{CHANGE_REASONS.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <input className={inputCls} placeholder="Note (optional) — e.g. engine fault at Kisasa" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
      )}
      {err && <div className="mt-3 rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{err}</div>}
    </Modal>
  )
}

// Asked when a bus on the sheet is replaced: should the new bus take over the
// replaced bus's other trips too? Optional — "Only this trip" changes just the one.
function SwapModal({ ask, rows, onApply }: { ask: SwapAsk | null; rows: DraftRow[]; onApply: (moveAll: boolean, reason: string, note: string) => void }) {
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [askKey, setAskKey] = useState<SwapAsk | null>(null)
  if (askKey !== ask) { setAskKey(ask); setReason(''); setNote('') }
  if (!ask) return null
  const others = ask.others.map((j) => rows[j]).filter(Boolean)
  const done = (all: boolean) => onApply(all, reason, note)
  return (
    <Modal open onClose={() => done(false)} title={`${ask.to} replaces ${ask.from}`}
      subtitle={`${ask.from} has ${others.length} more trip${others.length === 1 ? '' : 's'} on this sheet. Should ${ask.to} take ${others.length === 1 ? 'it' : 'them'} over too?`}
      footer={<><Button variant="secondary" onClick={() => done(false)}>Only this trip</Button><Button onClick={() => done(true)}><Repeat size={14} /> Move all {others.length + 1} to {ask.to}</Button></>}>
      <div className="space-y-4">
        <div className="divide-y divide-black/5 rounded-lg border border-black/10">
          {others.map((r, idx) => (
            <div key={idx} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="w-12 font-display font-bold text-navy">{r.departure_time || '—'}</span>
              <TypePill type={r.trip_type} />
              <span className="text-navy">{r.from_location}</span><ArrowRight size={13} className="text-status-neutral" /><span className="text-navy">{r.to_location}</span>
              <span className="ml-auto text-xs text-status-neutral">{r.driver_name}</span>
            </div>
          ))}
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-navy">Reason for the swap <span className="font-normal text-status-neutral">(applied to every trip that changes)</span></div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr]">
            <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Choose later…</option>{CHANGE_REASONS.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <input className={inputCls} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
      </div>
    </Modal>
  )
}

// Manage the pick-up / drop-off places that fill the From / To dropdowns.
function PlacesModal({ open, onClose, branch }: { open: boolean; onClose: () => void; branch: BranchCode }) {
  const places = useLocations(branch)
  const [name, setName] = useState('')
  function add() { const n = name.trim(); if (!n) return; locationsStore.add(branch, n); setName('') }
  return (
    <Modal open={open} onClose={onClose} title="Places" subtitle="Pick-up & drop-off points used in the From / To dropdowns."
      footer={<Button onClick={onClose}>Done</Button>}>
      <div className="space-y-3">
        <div className="flex gap-2">
          <input className={inputCls} placeholder="Add a place (e.g. Kisasa)" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} autoFocus />
          <Button onClick={add} disabled={!name.trim()}><Plus size={15} /> Add</Button>
        </div>
        <div className="divide-y divide-black/5 rounded-lg border border-black/10">
          {places.map((p) => (
            <div key={p} className="flex items-center gap-2 px-3 py-2 text-sm">
              <MapPin size={14} className="text-status-neutral" />
              <span className="flex-1 text-navy">{p}</span>
              {p === GATE
                ? <span className="text-[11px] text-status-neutral">always available</span>
                : <button onClick={() => locationsStore.remove(branch, p)} className="rounded p-1 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical" title="Remove"><X size={14} /></button>}
            </div>
          ))}
        </div>
        <p className="text-[11px] text-status-neutral">Places are shared with everyone on this branch and appear in the From / To dropdowns immediately.</p>
      </div>
    </Modal>
  )
}
