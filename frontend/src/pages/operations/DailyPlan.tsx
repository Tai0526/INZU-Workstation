import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Pencil, Trash2, Download, FileText, ArrowRight, Bus, Clock, Check, MapPin, X, Search, CalendarRange, Repeat } from 'lucide-react'
import clsx from 'clsx'
import { useAuth } from '@/auth/AuthContext'
import { ROLES, BRANCHES, type BranchCode } from '@/lib/roles'
import { canEdit } from '@/lib/permissions'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'
import { useVehicles } from '@/lib/fleet/store'
import { useDrivers } from '@/lib/drivers/store'
import { useDailyPlan, dailyPlanStore } from '@/lib/operations/store'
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
    setError('')
  }
  // The sheet belongs to one date — a new date starts a fresh sheet.
  const [sheetDate, setSheetDate] = useState(date)
  if (sheetDate !== date) { setSheetDate(date); setRows([blankRow(defaultType), blankRow(defaultType), blankRow(defaultType)]); setSwap(null); setError('') }
  const showReasonCol = rows.some((r) => r.origin)

  // Find a trip: free-text search + Time / Type / Bus / Route / Driver filters.
  const [q, setQ] = useState('')
  const [fTime, setFTime] = useState('')
  const [fType, setFType] = useState<'' | TripType>('')
  const [fBus, setFBus] = useState('')
  const [fRoute, setFRoute] = useState('')
  const [fDriver, setFDriver] = useState('')
  const filtering = !!(q.trim() || fTime || fType || fBus || fRoute || fDriver)
  function clearFilters() { setQ(''); setFTime(''); setFType(''); setFBus(''); setFRoute(''); setFDriver('') }

  const timeOpts = withSelected(uniqSorted(trips.map((t) => t.departure_time).filter(Boolean)), fTime)
  const busOpts = withSelected(uniqSorted(trips.map((t) => t.fleet_no).filter(Boolean)), fBus)
  const routeOpts = withSelected(uniqSorted(trips.map(routeOf)), fRoute)
  const driverOpts = withSelected(uniqSorted(trips.map((t) => t.driver_name).filter(Boolean)), fDriver)
  const hasNoTime = trips.some((t) => !t.departure_time)
  const hasNoDriver = trips.some((t) => !t.driver_name)

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return trips.filter((t) => {
      if (fTime && (fTime === NONE ? !!t.departure_time : t.departure_time !== fTime)) return false
      if (fType && t.trip_type !== fType) return false
      if (fBus && t.fleet_no !== fBus) return false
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

  const stat = (label: string, value: number) => (
    <div className="rounded-xl border border-black/10 bg-white px-3 py-2"><div className="text-lg font-bold leading-none text-navy">{value}</div><div className="mt-0.5 text-[11px] text-status-neutral">{label}</div></div>
  )

  return (
    <div className="page space-y-4">
      <p className="max-w-3xl text-sm text-status-neutral">
        Plan the day's <span className="font-medium text-navy">intended movements</span> — usually for <span className="font-medium text-navy">tomorrow</span>, from the office.
        Set each row's bus, where it goes from → to, the time, and whether it's a pickup or knock-off (the Main Mine Gate end fills in automatically).
        <span className="font-medium text-navy"> Bus Allocation</span> then records what actually ran against this plan.
      </p>

      {/* Date + summary + export */}
      <div className="flex flex-wrap items-center gap-2">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-navy outline-none focus:border-brand" />
        <button onClick={() => setDate(todayISO())} className={clsx('rounded-full px-2.5 py-1 text-xs font-medium', date === todayISO() ? 'bg-navy text-white' : 'border border-black/15 bg-white text-navy hover:bg-canvas')}>Today</button>
        <button onClick={() => setDate(tomorrowISO())} className={clsx('rounded-full px-2.5 py-1 text-xs font-medium', date === tomorrowISO() ? 'bg-navy text-white' : 'border border-black/15 bg-white text-navy hover:bg-canvas')}>Tomorrow</button>
        <span className="text-sm font-medium text-navy">{prettyDate(date)}</span>
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" onClick={() => exportDailyPlan(shown, branchLabel)} disabled={shown.length === 0}><Download size={15} /> Excel</Button>
          <Button variant="secondary" onClick={exportPdf} disabled={shown.length === 0}><FileText size={15} /> PDF</Button>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:max-w-md">
        {stat(filtering ? `Trips (of ${trips.length})` : 'Trips', shown.length)}
        {stat('Pickups', pickups.length)}
        {stat('Knock-offs', knockoffs.length)}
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
            {toLoad.length === masterForDay.length ? 'Load them onto the sheet below, change only what is different today, then save.' : `${toLoad.length} ${toLoad.length === 1 ? 'is' : 'are'} not in this day's plan yet.`}
          </div>
          <Button onClick={loadMaster}><CalendarRange size={15} /> Load {toLoad.length} trip{toLoad.length === 1 ? '' : 's'} onto the sheet</Button>
        </div>
      ))}

      {/* Planner grid — desktop-first, fill a sheet of trips and save once */}
      {canPlan && (
        <div className="card p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h3 className="font-display text-sm font-bold text-navy">Plan trips for {prettyDate(date)}</h3>
            <span className="text-xs text-status-neutral">New rows:</span>
            <div className="inline-flex overflow-hidden rounded-lg border border-black/15">
              {(['pickup', 'knockoff'] as TripType[]).map((t) => (
                <button key={t} onClick={() => chooseDefault(t)} className={clsx('px-3 py-1.5 text-xs font-semibold transition-colors', defaultType === t ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas')}>{TRIP_LABEL[t]}</button>
              ))}
            </div>
            <Button variant="secondary" onClick={() => setPlacesOpen(true)}><MapPin size={14} /> Manage places</Button>
            <span className="ml-auto text-xs text-status-neutral">{readyRows.length} ready</span>
          </div>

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
          <p className="mt-2 text-[11px] text-status-neutral">Tip: choose <b>Pickup</b> or <b>Knock-off</b> for new rows, fill the bus + where it's coming from / going to, then save the whole sheet at once.</p>
        </div>
      )}

      {/* The day's plan — table on desktop, cards on mobile */}
      {trips.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 py-12 text-center text-sm text-status-neutral">
          <Bus size={26} className="text-status-neutral/60" /> No trips planned for {prettyDate(date)}.{canPlan && ' Build the plan above.'}
        </div>
      ) : (
        <>
          {/* Find a trip */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search size={15} className="pointer-events-none absolute left-3 top-2.5 text-status-neutral" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search trips — bus, reg, place, driver, time…"
                className="w-full rounded-lg border border-black/15 bg-white py-2 pl-9 pr-8 text-sm text-navy outline-none focus:border-brand" />
              {q && <button onClick={() => setQ('')} className="absolute right-2 top-2 rounded p-0.5 text-status-neutral hover:text-navy" aria-label="Clear search"><X size={14} /></button>}
            </div>
            <select value={fTime} onChange={(e) => setFTime(e.target.value)} className={filterCls} aria-label="Filter by time">
              <option value="">All times</option>
              {timeOpts.map((v) => <option key={v} value={v}>{v}</option>)}
              {hasNoTime && <option value={NONE}>No time set</option>}
            </select>
            <select value={fType} onChange={(e) => setFType(e.target.value as '' | TripType)} className={filterCls} aria-label="Filter by type">
              <option value="">All types</option>
              {(['pickup', 'knockoff'] as TripType[]).map((v) => <option key={v} value={v}>{TRIP_LABEL[v]}</option>)}
            </select>
            <select value={fBus} onChange={(e) => setFBus(e.target.value)} className={filterCls} aria-label="Filter by bus">
              <option value="">All buses</option>
              {busOpts.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
            <select value={fRoute} onChange={(e) => setFRoute(e.target.value)} className={clsx(filterCls, 'max-w-[240px]')} aria-label="Filter by route">
              <option value="">All routes</option>
              {routeOpts.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
            <select value={fDriver} onChange={(e) => setFDriver(e.target.value)} className={clsx(filterCls, 'max-w-[200px]')} aria-label="Filter by driver">
              <option value="">All drivers</option>
              {driverOpts.map((v) => <option key={v} value={v}>{v}</option>)}
              {hasNoDriver && <option value={NONE}>No driver assigned</option>}
            </select>
            {filtering && (
              <button onClick={clearFilters} className="inline-flex items-center gap-1 rounded-full border border-black/15 bg-white px-2.5 py-1 text-xs font-medium text-navy hover:bg-canvas">
                <X size={12} /> Clear · {shown.length} of {trips.length}
              </button>
            )}
          </div>

          {shown.length === 0 ? (
            <div className="card flex flex-col items-center gap-2 py-10 text-center text-sm text-status-neutral">
              <Search size={22} className="text-status-neutral/60" /> No trips match these filters.
              <button onClick={clearFilters} className="text-xs font-medium text-brand hover:underline">Clear filters</button>
            </div>
          ) : (<>
          {/* Desktop table */}
          <div className="card hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-navy text-white">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Time</th><th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium">Bus</th><th className="px-4 py-2.5 font-medium">Route</th>
                    <th className="px-4 py-2.5 font-medium">Driver</th>{canPlan && <th className="px-4 py-2.5" />}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t, i) => (
                    <tr key={t.id} className={clsx(i % 2 && 'bg-canvas/40', editing?.id === t.id && 'ring-2 ring-inset ring-brand')}>
                      <td className="px-4 py-2.5 font-display font-bold text-navy">{t.departure_time || '—'}</td>
                      <td className="px-4 py-2.5"><TypePill type={t.trip_type} /></td>
                      <td className="px-4 py-2.5 text-navy">{t.fleet_no}{t.reg_no && <span className="text-status-neutral"> · {t.reg_no}</span>}</td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex items-center gap-1.5">
                          <span className={clsx('font-medium', t.from_location === GATE ? 'text-brand' : 'text-navy')}>{t.from_location}</span>
                          <ArrowRight size={13} className="text-status-neutral" />
                          <span className={clsx('font-medium', t.to_location === GATE ? 'text-brand' : 'text-navy')}>{t.to_location}</span>
                        </span>
                        {t.notes && <div className="mt-0.5 flex items-start gap-1 text-[11px] text-[#8a6d10]"><Repeat size={11} className="mt-0.5 shrink-0" /> {t.notes}</div>}
                      </td>
                      <td className="px-4 py-2.5 text-status-neutral">{t.driver_name || '—'}</td>
                      {canPlan && (
                        <td className="px-4 py-2.5"><div className="flex justify-end gap-1">
                          <button onClick={() => setEditing(t)} className="rounded-md p-1.5 text-status-neutral hover:bg-canvas hover:text-navy" title="Edit"><Pencil size={14} /></button>
                          <button onClick={() => confirm('Remove this trip?') && dailyPlanStore.remove(t.id)} className="rounded-md p-1.5 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical"><Trash2 size={14} /></button>
                        </div></td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile cards */}
          <div className="space-y-2 md:hidden">
            {shown.map((t) => (
              <div key={t.id} className="card flex flex-wrap items-center gap-x-3 gap-y-1.5 p-3.5">
                <span className="flex w-14 shrink-0 items-center gap-1 font-display text-base font-bold text-navy"><Clock size={13} className="text-brand" /> {t.departure_time || '—'}</span>
                <TypePill type={t.trip_type} />
                <div className="min-w-[140px] flex-1">
                  <div className="flex items-center gap-1.5 text-sm">
                    <span className={clsx('font-semibold', t.from_location === GATE ? 'text-brand' : 'text-navy')}>{t.from_location}</span>
                    <ArrowRight size={13} className="shrink-0 text-status-neutral" />
                    <span className={clsx('font-semibold', t.to_location === GATE ? 'text-brand' : 'text-navy')}>{t.to_location}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-status-neutral"><Bus size={11} className="mr-1 inline" />{t.fleet_no}{t.driver_name ? ` · ${t.driver_name}` : ''}</div>
                  {t.notes && <div className="mt-0.5 text-[11px] text-[#8a6d10]"><Repeat size={10} className="mr-1 inline" />{t.notes}</div>}
                </div>
                {canPlan && (
                  <div className="ml-auto flex gap-1">
                    <button onClick={() => setEditing(t)} className="rounded-md p-2 text-status-neutral hover:bg-canvas hover:text-navy"><Pencil size={15} /></button>
                    <button onClick={() => confirm('Remove this trip?') && dailyPlanStore.remove(t.id)} className="rounded-md p-2 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical"><Trash2 size={15} /></button>
                  </div>
                )}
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
