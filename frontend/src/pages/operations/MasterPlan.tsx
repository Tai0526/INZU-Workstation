import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Trash2, Check, Copy, Undo2, Search, X, ArrowRight, CalendarRange, History, RotateCcw, ChevronDown } from 'lucide-react'
import clsx from 'clsx'
import { useAuth } from '@/auth/AuthContext'
import { BRANCHES } from '@/lib/roles'
import { canEdit } from '@/lib/permissions'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'
import { AttentionStrip, FilterChips, IssueTag, PeriodRow, SearchBox, Segmented, StatTile, periodOf } from '@/components/ops/kit'
import { useVehicles } from '@/lib/fleet/store'
import { useDrivers } from '@/lib/drivers/store'
import { useDailyPlan, useWeeklyAssign } from '@/lib/operations/store'
import SearchableSelect from '@/components/ui/SearchableSelect'
import { currentWeek } from '@/lib/operations/planSync'
import { plannedTwice } from '@/lib/operations/logRuns'
import { useLocations } from '@/lib/operations/locations'
import { DEFAULT_TO_LOCATION, TRIP_LABEL, type TripType } from '@/lib/operations/types'
import {
  ALL_DAYS, DAY_SHORT, DAY_LONG, daysLabel, masterPlanStore, tripKey, useMasterPlan, weekdayOf, withGate, type MasterTripDraft,
  useMasterPlanVersions, versionsFor, type MasterPlanVersion,
} from '@/lib/operations/masterPlan'

const GATE = DEFAULT_TO_LOCATION
const cellCls = 'w-full rounded-md border border-black/15 bg-white px-2 py-1.5 text-sm text-navy outline-none focus:border-brand'
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// A row being edited; `k` is a stable React key (new rows have no id yet).
type Row = MasterTripDraft & { k: string }
let seq = 0
const nextKey = () => `r${++seq}`
const blankRow = (t: TripType): Row => withGate({ k: nextKey(), trip_type: t, fleet_no: '', reg_no: '', from_location: '', to_location: '', departure_time: '', driver_name: '', days: [...ALL_DAYS] }, t)
const isBlank = (r: Row) => !r.fleet_no && !r.from_location.replace(GATE, '') && !r.to_location.replace(GATE, '') && !r.departure_time && !r.driver_name
const isReady = (r: Row) => !!(r.fleet_no.trim() && r.from_location.trim() && r.to_location.trim() && r.days.length)
const strip = (rows: Row[]) => JSON.stringify(rows.filter((r) => !isBlank(r)).map(({ k: _k, ...rest }) => rest))

export default function MasterPlan() {
  const { user } = useAuth()
  const role = user!.role
  const branch = user!.branch
  const branchLabel = BRANCHES.find((b) => b.code === branch)!.short
  const canPlan = canEdit(role, 'operations') || role === 'route_supervisor'

  const vehicles = useVehicles().filter((v) => v.branch === branch && v.status === 'active')
  const drivers = useDrivers().filter((d) => d.branch === branch)
  const locationOptions = useLocations(branch)
  useMasterPlan() // re-render when the saved plan changes (another user, another tab)
  const weekly = useWeeklyAssign()
  const week = currentWeek()
  // Who is on which bus this week (Weekly Plan), shown beside each driver and bus in the pickers.
  const busOfDriver = useMemo(() => {
    const m = new Map<string, string>()
    for (const a of weekly) if (a.branch === branch && !a.overtime && a.week_start <= week.end && a.week_end >= week.start) m.set(a.driver_name.replace(/\s*\(demo\)$/, ''), a.fleet_no)
    return m
  }, [weekly, branch, week.start, week.end])
  const saved = masterPlanStore.forBranch(branch)
  const savedRows: Row[] = useMemo(() => saved.map((t) => ({ ...t, k: t.id })).sort((a, b) => (a.departure_time || '99').localeCompare(b.departure_time || '99')), [JSON.stringify(saved)]) // eslint-disable-line react-hooks/exhaustive-deps

  // Edit a draft and save once — the master plan is shared, so changes land together.
  const [rows, setRows] = useState<Row[] | null>(null) // null = not editing, show saved
  const [rowsBranch, setRowsBranch] = useState(branch)
  if (rowsBranch !== branch) { setRowsBranch(branch); setRows(null) }
  const draft = rows ?? savedRows
  const dirty = rows !== null && strip(rows) !== strip(savedRows)
  const [error, setError] = useState('')
  const [copyOpen, setCopyOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [note, setNote] = useState('')
  useMasterPlanVersions()
  const history = versionsFor(branch)
  const [day, setDay] = useState<number | null>(null)
  const [q, setQ] = useState('')
  const [typeF, setTypeF] = useState<'' | TripType>('')
  type Show = 'all' | 'attention'
  const [show, setShow] = useState<Show>('all')

  function edit(fn: (rs: Row[]) => Row[]) { setRows((rs) => fn(rs ?? savedRows)); setError('') }
  const setRow = (k: string, patch: Partial<Row>) => edit((rs) => rs.map((r) => (r.k === k ? { ...r, ...patch } : r)))
  const setType = (k: string, t: TripType) => edit((rs) => rs.map((r) => (r.k === k ? withGate(r, t) : r)))
  function onFleet(k: string, v: string) { const veh = vehicles.find((x) => x.fleet_no === v); setRow(k, { fleet_no: v, reg_no: veh ? veh.reg_plate : '' }) }
  function toggleDay(k: string, d: number) { edit((rs) => rs.map((r) => (r.k === k ? { ...r, days: r.days.includes(d) ? r.days.filter((x) => x !== d) : [...r.days, d] } : r))) }
  const addRow = (t: TripType) => edit((rs) => [...rs, { ...blankRow(t), days: day === null ? [...ALL_DAYS] : [day] }])
  const removeRow = (k: string) => edit((rs) => rs.filter((r) => r.k !== k))

  function save() {
    const kept = draft.filter((r) => !isBlank(r))
    const bad = kept.filter((r) => !isReady(r))
    if (bad.length) return setError(`${bad.length} row${bad.length === 1 ? ' is' : 's are'} missing a bus, a place or its days — fill ${bad.length === 1 ? 'it' : 'them'} in or remove ${bad.length === 1 ? 'it' : 'them'}.`)
    masterPlanStore.saveBranch(branch, kept.map(({ k: _k, ...r }) => r), note)
    setRows(null)
    setNote('')
    setError('')
  }
  function discard() { setRows(null); setNote(''); setError('') }

  const perDay = (d: number) => draft.filter((r) => !isBlank(r) && r.days.includes(d)).length
  // Problems: a row missing something, or the same bus booked twice at one time on a shared day.
  const issues = useMemo(() => {
    const m = new Map<string, string[]>()
    const add = (k: string, msg: string) => { const l = m.get(k) ?? []; if (!l.includes(msg)) m.set(k, [...l, msg]) }
    const real = draft.filter((r) => !isBlank(r))
    for (const r of real) if (!isReady(r)) add(r.k, !r.days.length ? 'No days' : !r.fleet_no ? 'No bus' : 'Missing a place')
    for (let i = 0; i < real.length; i++) for (let j = i + 1; j < real.length; j++) {
      const a = real[i], b = real[j]
      if (a.fleet_no && a.fleet_no === b.fleet_no && a.departure_time && a.departure_time === b.departure_time && a.days.some((d) => b.days.includes(d))) {
        add(a.k, `Bus twice at ${a.departure_time}`); add(b.k, `Bus twice at ${b.departure_time}`)
      }
    }
    for (const [k, other] of plannedTwice(real, (r) => r.k, (a, b) => a.days.some((d) => b.days.includes(d)))) add(k, `Same trip as ${other}?`)
    return m
  }, [draft])
  const visible = draft.filter((r) => {
    if (isBlank(r)) return true // keep new rows on screen while typing
    if (day !== null && !r.days.includes(day)) return false
    if (typeF && r.trip_type !== typeF) return false
    if (show === 'attention' && !issues.has(r.k)) return false
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return true
    const hay = [r.departure_time, TRIP_LABEL[r.trip_type], r.fleet_no, r.reg_no, r.from_location, r.to_location, r.driver_name].join(' ').toLowerCase()
    return words.every((w) => hay.includes(w))
  })
  const real = draft.filter((r) => !isBlank(r))
  const total = real.length
  const attentionCount = real.filter((r) => issues.has(r.k)).length
  const filtering = day !== null || !!typeF || !!q.trim() || show !== 'all'
  const clearAll = () => { setDay(null); setTypeF(''); setQ(''); setShow('all') }
  // Time-of-day divider rows, drawn where the period changes (rows aren't re-sorted while typing).
  const withDividers = (list: Row[], colSpan: number, render: (r: Row) => JSX.Element) => {
    const out: JSX.Element[] = []
    let last = ''
    for (const r of list) {
      const p = isBlank(r) ? '' : periodOf(r.departure_time)
      if (p && p !== last) { out.push(<PeriodRow key={`p-${r.k}`} period={p} count={list.filter((x) => !isBlank(x) && periodOf(x.departure_time) === p).length} colSpan={colSpan} />); last = p }
      out.push(render(r))
    }
    return out
  }

  // Type-to-search options. Each shows what helps pick: a bus's reg and seats, a driver's bus this week.
  const withValue = (opts: { value: string; label: string; sub?: string }[], val: string) => (val && !opts.some((o) => o.value === val) ? [{ value: val, label: val }, ...opts] : opts)
  const busOpts = vehicles.map((v) => ({ value: v.fleet_no, label: v.fleet_no, sub: [v.reg_plate, v.capacity ? `${v.capacity} seats` : ''].filter(Boolean).join(' · ') }))
  const driverOpts = drivers.map((d) => ({ value: d.full_name, label: d.full_name, sub: busOfDriver.get(d.full_name) ? `on ${busOfDriver.get(d.full_name)} this week` : 'not on a bus this week' }))
  const placeOpts = locationOptions.map((n) => ({ value: n, label: n }))

  return (
    <div className="page space-y-4">
      <p className="max-w-3xl text-sm text-status-neutral">
        The <span className="font-medium text-navy">standing set of trips</span> {branchLabel} runs — the buses, routes, times and usual drivers that repeat.
        Set the days each trip runs once here; the <Link to="/operations/daily-plan" className="font-medium text-brand hover:underline">Daily Plan</Link> then
        loads them in one click, so each day only needs its small changes. Drivers stay in step with the Weekly Plan.
      </p>

      {/* Summary — tiles filter the list */}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        <StatTile label="Standing trips" value={total} onClick={clearAll} />
        <StatTile label="Pickups" value={real.filter((r) => r.trip_type === 'pickup').length} onClick={() => setTypeF(typeF === 'pickup' ? '' : 'pickup')} active={typeF === 'pickup'} />
        <StatTile label="Knock-offs" value={real.filter((r) => r.trip_type === 'knockoff').length} onClick={() => setTypeF(typeF === 'knockoff' ? '' : 'knockoff')} active={typeF === 'knockoff'} />
        <StatTile label="Buses used" value={new Set(real.map((r) => r.fleet_no).filter(Boolean)).size} />
        <StatTile label="Needs attention" value={attentionCount} tone={attentionCount ? 'warning' : 'neutral'} onClick={() => setShow(show === 'attention' ? 'all' : 'attention')} active={show === 'attention'} />
      </div>
      {attentionCount > 0 && show !== 'attention' && (
        <AttentionStrip count={attentionCount} hint="rows missing a bus, place or days, a bus booked twice at the same time, or one trip entered twice"
          action={<button onClick={() => setShow('attention')} className="text-xs font-semibold text-brand hover:underline">Show them</button>} />
      )}

      {/* Day view + search */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-lg border border-black/15">
          <button onClick={() => setDay(null)} className={clsx('px-3 py-1.5 text-xs font-semibold', day === null ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas')}>All · {total}</button>
          {ALL_DAYS.map((d) => (
            <button key={d} onClick={() => setDay(d)} title={`Trips that run on ${DAY_LONG[d]}`}
              className={clsx('border-l border-black/10 px-2.5 py-1.5 text-xs font-semibold', day === d ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas')}>
              {DAY_SHORT[d]} <span className={day === d ? 'text-white/70' : 'text-status-neutral'}>{perDay(d)}</span>
            </button>
          ))}
        </div>
        <SearchBox value={q} onChange={setQ} placeholder="Search bus, place, driver, time…" />
        <Segmented options={[['', 'All types'], ['pickup', 'Pickups'], ['knockoff', 'Knock-offs']] as const} value={typeF} onChange={setTypeF} />
        {canPlan && <Button variant="secondary" onClick={() => setCopyOpen(true)}><Copy size={14} /> Copy from a day</Button>}
        <Button variant="secondary" onClick={() => setHistoryOpen(true)}><History size={14} /> History{history.length ? ` · v${history[0].version}` : ''}</Button>
      </div>
      <FilterChips<Show> value={show} onChange={setShow} chips={[
        { key: 'all', label: 'All', count: total },
        { key: 'attention', label: 'Needs attention', count: attentionCount, attention: true },
      ]} clear={filtering ? { label: `Clear · ${visible.filter((r) => !isBlank(r)).length} of ${total}`, onClick: clearAll } : null} />

      {error && <div className="rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{error}</div>}

      {total === 0 && !canPlan ? (
        <div className="card flex flex-col items-center gap-2 py-12 text-center text-sm text-status-neutral">
          <CalendarRange size={26} className="text-status-neutral/60" /> No Master Plan set up for {branchLabel} yet.
        </div>
      ) : canPlan ? (
        <div className="card p-4">
          <div className="overflow-x-auto rounded-lg border border-black/10">
            <table className="w-full min-w-[1040px] text-left">
              <thead className="bg-canvas text-[10px] uppercase tracking-wide text-status-neutral">
                <tr>
                  <th className="px-2 py-2 font-medium">Time</th><th className="px-2 py-2 font-medium">Type</th>
                  <th className="px-2 py-2 font-medium">Bus</th><th className="px-2 py-2 font-medium">Reg</th>
                  <th className="px-2 py-2 font-medium">From</th><th className="px-2 py-2 font-medium">To</th>
                  <th className="px-2 py-2 font-medium">Driver</th><th className="px-2 py-2 font-medium">Runs on</th><th />
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 && (
                  <tr><td colSpan={9} className="px-3 py-8 text-center text-sm text-status-neutral">
                    {total === 0 ? 'No trips yet — add rows below, or copy a day you have already planned.' : 'No trips match.'}
                  </td></tr>
                )}
                {withDividers(visible, 9, (r) => (
                  <tr key={r.k} className={clsx('border-t border-black/5', issues.has(r.k) && 'bg-status-warning/[0.07]')}>
                    <td className="w-28 px-1.5 py-1"><input type="time" className={cellCls} value={r.departure_time} onChange={(e) => setRow(r.k, { departure_time: e.target.value })} /></td>
                    <td className="w-28 px-1.5 py-1"><select className={cellCls} value={r.trip_type} onChange={(e) => setType(r.k, e.target.value as TripType)}><option value="pickup">Pickup</option><option value="knockoff">Knock-off</option></select></td>
                    <td className="w-32 px-1.5 py-1"><SearchableSelect floating className={cellCls} value={r.fleet_no} onChange={(v) => onFleet(r.k, v)} placeholder="Bus…" options={withValue(busOpts, r.fleet_no)} emptyText="No bus matches" /></td>
                    <td className="whitespace-nowrap px-2 py-1 text-sm text-status-neutral">{r.reg_no || '—'}</td>
                    <td className="px-1.5 py-1"><SearchableSelect floating className={clsx(cellCls, r.from_location === GATE && 'font-medium text-brand')} value={r.from_location} onChange={(v) => setRow(r.k, { from_location: v })} placeholder="From…" options={withValue(placeOpts, r.from_location)} allowClear={false} /></td>
                    <td className="px-1.5 py-1"><SearchableSelect floating className={clsx(cellCls, r.to_location === GATE && 'font-medium text-brand')} value={r.to_location} onChange={(v) => setRow(r.k, { to_location: v })} placeholder="To…" options={withValue(placeOpts, r.to_location)} allowClear={false} /></td>
                    <td className="w-48 px-1.5 py-1"><SearchableSelect floating className={cellCls} value={r.driver_name} onChange={(v) => setRow(r.k, { driver_name: v })} placeholder="Any driver" options={withValue(driverOpts, r.driver_name)} emptyText="No driver matches" /></td>
                    <td className="px-1.5 py-1">
                      <div className="flex gap-0.5" title={daysLabel(r.days)}>
                        {ALL_DAYS.map((d) => (
                          <button key={d} onClick={() => toggleDay(r.k, d)} aria-pressed={r.days.includes(d)} aria-label={`${DAY_LONG[d]}`}
                            className={clsx('h-7 w-7 rounded-md text-[11px] font-semibold', r.days.includes(d) ? 'bg-navy text-white' : 'border border-black/15 bg-white text-status-neutral hover:bg-canvas')}>
                            {DAY_SHORT[d][0]}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="px-1.5 py-1">
                      <div className="flex items-center justify-end gap-1">
                        {issues.get(r.k)?.map((x) => <IssueTag key={x}>{x}</IssueTag>)}
                        <button onClick={() => removeRow(r.k)} className="rounded p-1 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical" title="Remove"><Trash2 size={14} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button onClick={() => addRow('pickup')} className="inline-flex items-center gap-1 rounded-lg border border-dashed border-navy/25 px-3 py-1.5 text-xs font-medium text-brand hover:border-brand"><Plus size={14} /> Pickup</button>
            <button onClick={() => addRow('knockoff')} className="inline-flex items-center gap-1 rounded-lg border border-dashed border-navy/25 px-3 py-1.5 text-xs font-medium text-brand hover:border-brand"><Plus size={14} /> Knock-off</button>
            <div className="ml-auto flex items-center gap-2">
              {dirty && <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why the change? (kept in History)" className="w-60 rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-navy outline-none focus:border-brand" />}
              {dirty && <span className="text-xs font-medium text-[#8a6d10]">Unsaved changes</span>}
              {dirty && <Button variant="secondary" onClick={discard}><Undo2 size={14} /> Discard</Button>}
              <Button onClick={save} disabled={!dirty}><Check size={15} /> Save Master Plan</Button>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-status-neutral">Tap the day letters to choose which days a trip runs. Type in the bus, place or driver boxes to search. Drivers follow the <Link to="/operations/weekly-plan" className="font-medium text-brand hover:underline">Weekly Plan</Link>: when a bus's crew changes there, its trips here take the new driver. A driver you set here stays until that bus changes in the Weekly Plan again.</p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-navy text-white"><tr>
              <th className="px-4 py-2.5 font-medium">Time</th><th className="px-4 py-2.5 font-medium">Type</th><th className="px-4 py-2.5 font-medium">Bus</th>
              <th className="px-4 py-2.5 font-medium">Route</th><th className="px-4 py-2.5 font-medium">Driver</th><th className="px-4 py-2.5 font-medium">Runs on</th>
            </tr></thead>
            <tbody>
              {withDividers(visible, 6, (r) => (
                <tr key={r.k} className="border-t border-black/5">
                  <td className="px-4 py-2.5 font-display font-bold text-navy">{r.departure_time || '—'}</td>
                  <td className="px-4 py-2.5">{TRIP_LABEL[r.trip_type]}</td>
                  <td className="px-4 py-2.5 text-navy">{r.fleet_no}{r.reg_no && <span className="text-status-neutral"> · {r.reg_no}</span>}</td>
                  <td className="px-4 py-2.5"><span className="inline-flex items-center gap-1.5">{r.from_location}<ArrowRight size={13} className="text-status-neutral" />{r.to_location}</span></td>
                  <td className="px-4 py-2.5 text-status-neutral">{r.driver_name || 'Any'}</td>
                  <td className="px-4 py-2.5 text-status-neutral">{daysLabel(r.days)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-4 py-2 text-xs text-status-neutral">View only — Operations and Route Supervisors can edit the Master Plan.</p>
        </div>
      )}

      {history.length > 0 && (
        <p className="text-xs text-status-neutral">
          Last changed by <b className="text-navy">{history[0].created_by || 'someone'}</b> on {fmtWhen(history[0].created_at)} — {history[0].summary}.{' '}
          <button onClick={() => setHistoryOpen(true)} className="font-medium text-brand hover:underline">See all {history.length} versions</button>
        </p>
      )}
      <HistoryModal open={historyOpen} onClose={() => setHistoryOpen(false)} versions={history} canRestore={canPlan && !dirty}
        onRestore={(v) => { if (confirm(`Put version ${v.version} back as the Master Plan? The current plan stays in History.`)) { masterPlanStore.restore(v); setHistoryOpen(false) } }} />

      <CopyDayModal open={copyOpen} onClose={() => setCopyOpen(false)} branch={branch}
        existing={draft.filter((r) => !isBlank(r))}
        onCopy={(newRows) => { edit((rs) => [...rs.filter((r) => !isBlank(r)), ...newRows]); setCopyOpen(false) }} />
    </div>
  )
}

// Start (or top up) the Master Plan from a day that has already been planned.
function CopyDayModal({ open, onClose, branch, existing, onCopy }: {
  open: boolean; onClose: () => void; branch: string; existing: Row[]; onCopy: (rows: Row[]) => void
}) {
  const plan = useDailyPlan()
  const [date, setDate] = useState(iso(new Date()))
  const [mode, setMode] = useState<'every' | 'weekdays' | 'same'>('every')
  const dayTrips = plan.filter((t) => t.branch === branch && t.date === date)
  const have = new Set(existing.map(tripKey))
  const fresh = dayTrips.filter((t) => !have.has(tripKey(t)))
  const wd = weekdayOf(date)
  const days = mode === 'every' ? [...ALL_DAYS] : mode === 'weekdays' ? [1, 2, 3, 4, 5] : [wd]
  function copy() {
    onCopy(fresh.map((t) => ({
      k: nextKey(), trip_type: t.trip_type, fleet_no: t.fleet_no, reg_no: t.reg_no, from_location: t.from_location,
      to_location: t.to_location, departure_time: t.departure_time, driver_name: t.driver_name, days,
    })))
  }
  const chip = (v: typeof mode, label: string) => (
    <button onClick={() => setMode(v)} className={clsx('rounded-full px-3 py-1 text-xs font-medium', mode === v ? 'bg-navy text-white' : 'border border-black/15 bg-white text-navy hover:bg-canvas')}>{label}</button>
  )
  return (
    <Modal open={open} onClose={onClose} title="Copy from a day" subtitle="Bring a day you've already planned into the Master Plan."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={copy} disabled={fresh.length === 0}><Copy size={14} /> Copy {fresh.length} trip{fresh.length === 1 ? '' : 's'}</Button></>}>
      <div className="space-y-4">
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Daily Plan date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-brand" />
        </label>
        <div>
          <span className="mb-1.5 block text-xs font-medium text-navy">The copied trips run on</span>
          <div className="flex flex-wrap gap-1.5">{chip('every', 'Every day')}{chip('weekdays', 'Mon–Fri')}{chip('same', `${DAY_LONG[wd]}s only`)}</div>
        </div>
        <p className="text-sm text-status-neutral">
          {dayTrips.length === 0 ? 'No trips planned on that day.'
            : fresh.length === 0 ? `All ${dayTrips.length} trips from that day are already in the Master Plan.`
            : `${fresh.length} of ${dayTrips.length} trips will be added${fresh.length < dayTrips.length ? ' (the rest are already in)' : ''}. You can adjust them before saving.`}
        </p>
      </div>
    </Modal>
  )
}

const fmtWhen = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? (iso || '—') : d.toLocaleString('en', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) }

// Every saved version of the Master Plan: who, when, why, what changed — and the plan as it was.
function HistoryModal({ open, onClose, versions, canRestore, onRestore }: {
  open: boolean; onClose: () => void; versions: MasterPlanVersion[]; canRestore: boolean; onRestore: (v: MasterPlanVersion) => void
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [tab, setTab] = useState<'changes' | 'plan'>('changes')
  return (
    <Modal open={open} onClose={onClose} size="lg" title="Master Plan history" subtitle="Every save is kept — who made it, when, why, and the whole plan as it was.">
      {versions.length === 0 ? (
        <p className="py-8 text-center text-sm text-status-neutral">No versions yet. The next save starts the history.</p>
      ) : (
        <ol className="relative space-y-2 border-l-2 border-black/10 pl-4">
          {versions.map((v, i) => {
            const isOpen = openId === v.id
            return (
              <li key={v.id} className="relative">
                <span className={clsx('absolute -left-[23px] top-3 h-3 w-3 rounded-full border-2 border-white', i === 0 ? 'bg-brand' : 'bg-navy/30')} />
                <div className={clsx('rounded-lg border', isOpen ? 'border-brand/40 bg-brand-tint/20' : 'border-black/10 bg-white')}>
                  <button onClick={() => { setOpenId(isOpen ? null : v.id); setTab('changes') }} className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-left">
                    <span className="font-display text-sm font-bold text-navy">v{v.version}</span>
                    {i === 0 && <span className="rounded-full bg-status-good/15 px-2 py-0.5 text-[10px] font-semibold text-status-good">Current</span>}
                    <span className="text-xs text-status-neutral">{fmtWhen(v.created_at)} · <b className="text-navy">{v.created_by || 'Unknown'}</b></span>
                    <span className="ml-auto text-xs text-status-neutral">{v.summary} · {v.trip_count} trips</span>
                    <ChevronDown size={14} className={clsx('text-status-neutral transition', isOpen && 'rotate-180')} />
                    {v.note && <span className="w-full text-xs italic text-navy">“{v.note}”</span>}
                  </button>
                  {isOpen && (
                    <div className="border-t border-black/5 px-3 py-2">
                      <div className="mb-2 flex items-center gap-2">
                        <Segmented size="xs" options={[['changes', 'What changed'], ['plan', 'Plan at this version']] as const} value={tab} onChange={setTab} />
                        {i > 0 && canRestore && <Button variant="secondary" className="ml-auto" onClick={() => onRestore(v)}><RotateCcw size={13} /> Restore this version</Button>}
                      </div>
                      {tab === 'changes' ? (
                        v.changes.length ? (
                          <ul className="max-h-60 space-y-1 overflow-y-auto text-xs text-navy">
                            {v.changes.map((c, j) => <li key={j} className={clsx('rounded px-2 py-1', c.startsWith('Added') ? 'bg-status-good/10' : c.startsWith('Removed') ? 'bg-status-critical/10' : 'bg-canvas')}>{c}</li>)}
                          </ul>
                        ) : <p className="text-xs text-status-neutral">No trip-by-trip changes recorded for this version.</p>
                      ) : (
                        <div className="max-h-72 overflow-auto rounded border border-black/5">
                          <table className="w-full text-left text-xs">
                            <thead className="sticky top-0 bg-canvas text-status-neutral"><tr><th className="px-2 py-1.5 font-medium">Time</th><th className="px-2 py-1.5 font-medium">Type</th><th className="px-2 py-1.5 font-medium">Bus</th><th className="px-2 py-1.5 font-medium">Route</th><th className="px-2 py-1.5 font-medium">Driver</th><th className="px-2 py-1.5 font-medium">Days</th></tr></thead>
                            <tbody>
                              {v.trips.map((t) => (
                                <tr key={t.id} className="border-t border-black/5">
                                  <td className="px-2 py-1 font-semibold text-navy">{t.departure_time || '—'}</td>
                                  <td className="px-2 py-1">{TRIP_LABEL[t.trip_type]}</td>
                                  <td className="px-2 py-1 text-navy">{t.fleet_no}</td>
                                  <td className="px-2 py-1">{t.from_location} → {t.to_location}</td>
                                  <td className="px-2 py-1 text-status-neutral">{t.driver_name || 'Any'}</td>
                                  <td className="px-2 py-1 text-status-neutral">{daysLabel(t.days ?? [])}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {!canRestore && versions.length > 1 && <p className="mt-3 text-[11px] text-status-neutral">Save or discard your unsaved changes to restore an older version.</p>}
    </Modal>
  )
}
