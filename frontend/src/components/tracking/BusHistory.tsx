import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, Gauge, MapPinOff, Pause, Play, SignalZero, Timer, ClipboardX, EyeOff, User, X } from 'lucide-react'
import clsx from 'clsx'
import Button from '@/components/ui/Button'
import SearchableSelect from '@/components/ui/SearchableSelect'
import TrackingMap, { type MapDot, type MapLine } from './TrackingMap'
import type { BranchCode } from '@/lib/roles'
import { useAllocations, useDailyPlan, useWeeklyAssign } from '@/lib/operations/store'
import { useMasterPlan, weekdayOf } from '@/lib/operations/masterPlan'
import { weeklyDriverFor } from '@/lib/operations/planSync'
import { useSpeedEvents } from '@/lib/speed/store'
import { effectiveLimit } from '@/lib/speed/types'
import { fetchDays, sampleRecords } from '@/lib/tracking/source'
import { DAY_MS, clock, dayStart, legsOf, opDate, positionAt, type TrackPlace } from '@/lib/tracking/replay'
import { SPEED_LIMIT, infoFor, issuesOf, tripsOf, type IssueKind, type TrackDay, type Trip, type TripInfo, type TripRecord } from '@/lib/tracking/trips'
import { usePlayback } from '@/lib/tracking/usePlayback'

export const PAID = '#2E7D4F', UNPAID = '#B7791F', SPEEDING = '#C81E1E'
const MAX_DAYS = 14
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const mins = (ms: number) => { const m = Math.round(ms / 60_000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` }
const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : 's'}`
const canon = (f: string) => f.toUpperCase().replace(/\s/g, '').replace(/^INZ0*/, 'INZ')
const inputCls = 'rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-navy outline-none focus:border-brand'
const ISSUE: Record<IssueKind, { icon: typeof Gauge; label: string }> = {
  speeding: { icon: Gauge, label: 'Speeding' }, unseen: { icon: EyeOff, label: 'Not seen on GPS' }, unrecorded: { icon: ClipboardX, label: 'Not logged or planned' },
  lost: { icon: SignalZero, label: 'Signal lost' }, stop: { icon: Timer, label: 'Long stop' }, unnamed: { icon: MapPinOff, label: 'Unnamed place' },
}
type Show = 'all' | 'paid' | 'unpaid' | 'speeding'

export interface HistoryQuery { bus: string; from: string; to: string; off: string[] }

/** One bus over a day, a week or chosen days: paid and unpaid trips, speeding, drivers, and what looks odd. */
export default function BusHistory({ branch, fleets, zones, query, onChange }: { branch: BranchCode; fleets: string[]; zones: TrackPlace[]; query: HistoryQuery; onChange: (q: HistoryQuery) => void }) {
  const { bus, from, to } = query
  const today = opDate(Date.now())
  const dates = useMemo(() => { const out: string[] = []; for (let d = from; d <= to && out.length < MAX_DAYS; d = addDays(d, 1)) out.push(d); return out }, [from, to])
  const off = query.off.filter((d) => dates.includes(d))
  const [data, setData] = useState<{ key: string; days: TrackDay[]; sample: Record<string, { logs: TripRecord[]; plans: TripRecord[] }>; now: number } | null>(null)
  const [error, setError] = useState('')
  const [sel, setSel] = useState('')
  const [show, setShow] = useState<Show>('all')
  const [allIssues, setAllIssues] = useState(false)
  const key = `${bus}|${dates.join(',')}`

  useEffect(() => {
    let on = true
    setSel(''); setError(''); setAllIssues(false)
    if (!bus) { setData(null); return }
    fetchDays(branch, bus, dates).then(async (days) => {
      const s = await Promise.all(days.map((d) => sampleRecords(bus, d)))
      if (on) setData({ key, days, now: Date.now(), sample: Object.fromEntries(days.flatMap((d, i) => (s[i] ? [[d.date, s[i]!]] : []))) })
    }).catch((e) => { if (on) { setData(null); setError(e instanceof Error ? e.message : 'Could not load this bus') } })
    return () => { on = false }
    // dates is part of key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branch, bus, key])
  const loading = !!bus && !error && data?.key !== key

  const allocs = useAllocations(), plan = useDailyPlan(), master = useMasterPlan(), weekly = useWeeklyAssign(), events = useSpeedEvents()
  const days = useMemo(() => {
    if (!data || data.key !== key) return []
    const f = canon(bus)
    return data.days.map((day) => {
      const { trips, standing } = tripsOf(day, zones)
      const s = data.sample[day.date]
      const mine = <T extends { branch: BranchCode; fleet_no: string }>(x: T) => x.branch === branch && canon(x.fleet_no) === f
      const logs: TripRecord[] = s?.logs ?? allocs.filter((a) => mine(a) && a.date === day.date).map((a) => ({ id: a.id, type: a.trip_type, time: a.moved_time || a.departure_time, driver: a.driver_name, route: a.location, passengers: a.passengers, auto: a.source === 'auto' }))
      const plans: TripRecord[] = s?.plans ?? plan.filter((p) => mine(p) && p.date === day.date).map((p) => ({ id: p.id, type: p.trip_type, time: p.departure_time, driver: p.driver_name, route: `${p.from_location} → ${p.to_location}` }))
      const masters: TripRecord[] = master.filter((m) => mine(m) && (m.days ?? []).includes(weekdayOf(day.date))).map((m) => ({ id: m.id, type: m.trip_type, time: m.departure_time, driver: m.driver_name, route: '' }))
      const { info, unseen } = infoFor(trips, { logs, plans, masters, weekly: (hm) => weeklyDriverFor(branch, bus, day.date, hm)?.name ?? '' })
      return { day, trips, info, issues: issuesOf(day, trips, standing, info, unseen, data.now) }
    })
    // weekly is read inside weeklyDriverFor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, key, zones, allocs, plan, master, weekly, branch, bus])

  const on = days.filter((d) => !off.includes(d.day.date))
  const trips = on.flatMap((d) => d.trips)
  const issues = on.flatMap((d) => d.issues).sort((a, b) => Object.keys(ISSUE).indexOf(a.kind) - Object.keys(ISSUE).indexOf(b.kind) || a.at - b.at)
  const info = new Map(on.flatMap((d) => [...d.info]))
  const paid = trips.filter((t) => t.paid), unpaid = trips.filter((t) => !t.paid)
  const km = (l: Trip[]) => l.reduce((s, t) => s + t.km, 0)
  const fast = trips.filter((t) => t.speeding.length), spans = fast.flatMap((t) => t.speeding)
  const top = spans.reduce((m, s) => Math.max(m, s.peak), 0)
  const drivers = new Map<string, { paid: number; speeding: number; sure: boolean }>()
  for (const t of paid) { const d = info.get(t.id)?.driver; const n = d?.name ?? 'Driver not recorded'; const x = drivers.get(n) ?? { paid: 0, speeding: 0, sure: true }; x.paid++; x.speeding += t.speeding.length; x.sure &&= d?.sure ?? true; drivers.set(n, x) }
  const chosen = trips.find((t) => t.id === sel)
  const listed = trips.filter((t) => show === 'all' || (show === 'paid' ? t.paid : show === 'unpaid' ? !t.paid : t.speeding.length > 0))
  const set = (p: Partial<HistoryQuery>) => onChange({ ...query, off: [], ...p })
  const range = (n: number, end = today) => set({ from: addDays(end, 1 - n), to: end })
  const presets: [string, string, string][] = [['Today', today, today], ['Yesterday', addDays(today, -1), addDays(today, -1)], ['Last 7 days', addDays(today, -6), today]]
  // Chosen higher up the page (a block or a warning): bring the map to them.
  const detail = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)
  const jumpTo = (id: string) => { setSel(id); setShow('all'); detail.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  // From the list: on a phone the map is above it, so go up to it.
  const pick = (id: string) => { if (id !== sel && window.innerWidth < 1024) detail.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); setSel(id === sel ? '' : id) }
  useEffect(() => {
    const row = sel && list.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (row && list.current) { const r = row.getBoundingClientRect(), l = list.current.getBoundingClientRect(); if (r.top < l.top + 24 || r.bottom > l.bottom) list.current.scrollTop += r.top - l.top - 60 }
  }, [sel, show])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchableSelect className={clsx(inputCls, 'w-44')} value={bus} allowClear={false} onChange={(f) => f && onChange({ ...query, bus: f })} placeholder="Choose a bus" options={fleets.map((f) => ({ value: f, label: f }))} />
        <div className="inline-flex overflow-hidden rounded-lg border border-black/15" role="group" aria-label="Period">
          {presets.map(([label, a, b], i) => <button key={label} onClick={() => range(i === 2 ? 7 : 1, b)} aria-pressed={from === a && to === b} className={clsx('px-3 py-2 text-sm font-semibold', from === a && to === b ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas')}>{label}</button>)}
        </div>
        <div className="flex items-center gap-1.5 text-sm text-status-neutral">
          <input type="date" aria-label="From" value={from} max={today} onChange={(e) => { const v = e.target.value; if (v) set({ from: v, to: to < v ? v : to > addDays(v, MAX_DAYS - 1) ? addDays(v, MAX_DAYS - 1) : to }) }} className={inputCls} /> to
          <input type="date" aria-label="To" value={to} max={today} onChange={(e) => { const v = e.target.value; if (v) set({ to: v, from: from > v ? v : from < addDays(v, 1 - MAX_DAYS) ? addDays(v, 1 - MAX_DAYS) : from }) }} className={inputCls} />
        </div>
      </div>
      {error && <div className="rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{error}</div>}
      {!bus && <div className="card px-6 py-14 text-center text-sm text-status-neutral">Choose a bus to see where it went, who drove, and anything worth checking.</div>}
      {loading && <div className="card px-6 py-14 text-center text-sm text-status-neutral">Loading {plural(dates.length, 'day')} for {bus}…</div>}

      {!loading && bus && !error && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-[1fr_1fr_1fr_1.7fr]">
            <Tile color={PAID} label="Paid trips" value={String(paid.length)} sub={`${Math.round(km(paid))} km`} on={show === 'paid'} onClick={() => setShow(show === 'paid' ? 'all' : 'paid')} />
            <Tile color={UNPAID} label="Unpaid driving" value={`${Math.round(km(unpaid))} km`} sub={plural(unpaid.length, 'trip')} on={show === 'unpaid'} onClick={() => setShow(show === 'unpaid' ? 'all' : 'unpaid')} />
            <Tile color={spans.length ? SPEEDING : '#6B7280'} label={`Over ${SPEED_LIMIT} km/h`} value={spans.length ? plural(spans.length, 'time') : 'None'} sub={spans.length ? `on ${plural(fast.length, 'trip')}, fastest ${Math.round(top)} km/h` : 'No speeding seen'} on={show === 'speeding'} onClick={() => setShow(show === 'speeding' ? 'all' : 'speeding')} />
            <div className="card col-span-2 px-4 py-3 md:col-span-1">
              <div className="text-xs font-medium text-status-neutral">Drivers on paid trips</div>
              <ul className="mt-1 max-h-16 space-y-0.5 overflow-y-auto text-sm text-navy">
                {!drivers.size && <li className="text-status-neutral">None</li>}
                {[...drivers].sort((a, b) => b[1].paid - a[1].paid).map(([n, d]) => <li key={n} className="flex justify-between gap-2"><span className="truncate font-semibold">{n}</span><span className="shrink-0 text-xs leading-5 text-status-neutral">{plural(d.paid, 'trip')}{d.speeding > 0 && <b style={{ color: SPEEDING }}> · {d.speeding}× speeding</b>}</span></li>)}
              </ul>
              {[...drivers.values()].some((d) => !d.sure) && <div className="mt-1 text-[11px] text-status-neutral">Trips nobody logged use the name on the plan.</div>}
            </div>
          </div>

          <div className="card p-3">
            <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-status-neutral">
              <span className="text-sm font-semibold text-navy">Each day at a glance</span>
              <Key color={PAID}>Paid</Key><Key color={UNPAID}>Unpaid</Key><Key color={SPEEDING}>Speeding</Key>
              <span className="ml-auto">{dates.length > 1 ? 'Untick a day to leave it out. ' : ''}Tap a block to see the trip.</span>
            </div>
            <div className="overflow-x-auto"><div className="min-w-[560px]">
              <div className="ml-28 mr-14 flex justify-between text-[10px] text-status-neutral" aria-hidden>{['03:00', '09:00', '15:00', '21:00', '03:00'].map((h, i) => <span key={i}>{h}</span>)}</div>
              {days.map((d) => <DayRow key={d.day.date} day={d.day} trips={d.trips} info={d.info} tick={dates.length > 1} out={off.includes(d.day.date)} show={show} sel={sel} onPick={jumpTo}
                onToggle={() => { const next = off.includes(d.day.date) ? off.filter((x) => x !== d.day.date) : [...off, d.day.date]; if (next.length < dates.length) onChange({ ...query, off: next }) }} />)}
            </div></div>
          </div>

          {issues.length > 0 && (
            <div className="card overflow-hidden">
              <div className="flex items-center gap-2 border-b border-black/10 px-4 py-2 text-sm font-semibold text-navy"><AlertTriangle size={15} className="text-status-warning" /> Worth checking · {issues.length}</div>
              <ul className="divide-y divide-black/5">
                {(allIssues ? issues : issues.slice(0, 5)).map((i) => {
                  const I = ISSUE[i.kind], red = i.kind === 'speeding', who = i.tripId ? info.get(i.tripId)?.driver : null
                  const body = <><I.icon size={16} className="shrink-0" style={{ color: red ? SPEEDING : '#6B7280' }} aria-hidden />
                    <span className="min-w-0 flex-1 text-sm text-navy"><b style={red ? { color: SPEEDING } : undefined}>{I.label}:</b> {i.text}{red && who && <span className="text-status-neutral"> · {who.name}{who.sure ? '' : ' (probably)'}</span>}</span>
                    <span className="shrink-0 text-xs tabular-nums text-status-neutral">{dayLabel(i.date)} {clock(i.at)}</span></>
                  return <li key={i.key}>{i.tripId ? <button onClick={() => jumpTo(i.tripId!)} className={clsx('flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-canvas', sel === i.tripId && 'bg-brand-tint')}>{body}</button> : <div className="flex items-center gap-3 px-4 py-2">{body}</div>}</li>
                })}
              </ul>
              {issues.length > 5 && <button onClick={() => setAllIssues(!allIssues)} className="w-full border-t border-black/10 px-4 py-2 text-sm font-medium text-brand hover:bg-canvas">{allIssues ? 'Show fewer' : `Show all ${issues.length}`}</button>}
            </div>
          )}

          <div ref={detail} className="grid scroll-mt-3 gap-3 lg:grid-cols-[340px_1fr]">
            <div className="card order-2 flex max-h-[70vh] flex-col overflow-hidden lg:order-1">
              <div className="flex gap-1 border-b border-black/10 p-2" role="group" aria-label="Show trips">
                {([['all', 'All'], ['paid', 'Paid'], ['unpaid', 'Unpaid'], ['speeding', 'Speeding']] as [Show, string][]).map(([k, l]) => <button key={k} onClick={() => setShow(k)} aria-pressed={show === k} className={clsx('rounded-full px-2.5 py-1 text-xs font-semibold', show === k ? 'bg-navy text-white' : 'text-navy hover:bg-canvas')}>{l}</button>)}
              </div>
              <div ref={list} className="flex-1 overflow-y-auto">
                {!listed.length && <p className="px-4 py-8 text-center text-sm text-status-neutral">{on.some((d) => d.day.points.length) ? 'No trips to show here.' : 'The GPS has nothing for this bus in this period.'}</p>}
                {on.filter((d) => listed.some((t) => t.date === d.day.date)).map((d) => (
                  <section key={d.day.date}>
                    <h3 className="sticky top-0 z-[1] bg-canvas px-3 py-1 text-xs font-semibold text-navy">{dayLabel(d.day.date)}</h3>
                    <ul className="divide-y divide-black/5">{listed.filter((t) => t.date === d.day.date).map((t) => <TripRow key={t.id} t={t} info={info.get(t.id)} on={t.id === sel} onClick={() => pick(t.id)} />)}</ul>
                  </section>
                ))}
              </div>
            </div>
            <div className="order-1 lg:order-2">
              <TripMap key={key} bus={bus} branch={branch} zones={zones} days={on.map((d) => d.day)} trips={listed} chosen={chosen} info={chosen && info.get(chosen.id)} onPick={setSel}
                events={events} />
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function Tile({ color, label, value, sub, on, onClick }: { color: string; label: string; value: string; sub: string; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-pressed={on} className={clsx('card overflow-hidden border-l-4 px-4 py-3 text-left hover:shadow-cardhover', on && 'ring-2 ring-navy')} style={{ borderLeftColor: color }}>
      <div className="text-xs font-medium text-status-neutral">{label}</div>
      <div className="font-display text-xl font-bold text-navy">{value}</div>
      <div className="text-xs text-status-neutral">{sub}</div>
    </button>
  )
}
const Key = ({ color, children }: { color: string; children: React.ReactNode }) => <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />{children}</span>
const matches = (t: Trip, s: Show) => s === 'all' || (s === 'paid' ? t.paid : s === 'unpaid' ? !t.paid : t.speeding.length > 0)

function DayRow({ day, trips, info, tick, out, show, sel, onPick, onToggle }: { day: TrackDay; trips: Trip[]; info: Map<string, TripInfo>; tick: boolean; out: boolean; show: Show; sel: string; onPick: (id: string) => void; onToggle: () => void }) {
  const start = dayStart(day.date), x = (t: number) => `${((t - start) / DAY_MS) * 100}%`
  const km = trips.reduce((s, t) => s + t.km, 0)
  return (
    <div className="flex items-center gap-2 py-1">
      <label className={clsx('flex w-[6.5rem] shrink-0 items-center gap-1.5 text-xs font-medium', out ? 'text-status-neutral' : 'text-navy')}>{tick && <input type="checkbox" checked={!out} onChange={onToggle} />}{dayLabel(day.date)}</label>
      <div className={clsx('relative h-7 flex-1 rounded bg-black/5', out && 'opacity-30')}>
        {[6, 12, 18].map((h) => <span key={h} className="absolute inset-y-0 w-px bg-black/10" style={{ left: `${(h / 24) * 100}%` }} aria-hidden />)}
        {!day.points.length && <span className="absolute inset-0 flex items-center px-2 text-xs text-status-neutral">No GPS</span>}
        {trips.map((t) => {
          const who = info.get(t.id)?.driver
          const label = `${clock(t.from)} to ${clock(t.to)}, ${t.paid ? 'paid' : 'unpaid'}, ${t.fromName} to ${t.toName}${who ? `, ${who.name}` : ''}${t.speeding.length ? ', speeding' : ''}`
          return (
            <button key={t.id} disabled={out} onClick={() => onPick(t.id)} title={label} aria-label={label} aria-pressed={sel === t.id}
              className={clsx('absolute inset-y-1 min-w-[5px] rounded-sm', sel === t.id && 'z-[1] ring-2 ring-navy ring-offset-1', !matches(t, show) && 'opacity-25')}
              style={{ left: x(t.from), width: `${((t.to - t.from) / DAY_MS) * 100}%`, background: t.paid ? PAID : UNPAID }}>
              {t.speeding.length > 0 && <span className="absolute -top-1 left-1/2 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-white" style={{ background: SPEEDING }} />}
            </button>
          )
        })}
      </div>
      <span className="w-12 shrink-0 text-right text-xs tabular-nums text-status-neutral">{Math.round(km)} km</span>
    </div>
  )
}

const DriverLine = ({ info }: { info?: TripInfo }) => (
  <span className="flex items-center gap-1 text-xs text-status-neutral"><User size={11} aria-hidden />{info?.driver ? <span><span className="font-medium text-navy">{info.driver.name}</span> · {info.driver.sure ? 'from ' : 'probably, from '}{info.driver.source}</span> : 'Driver not recorded'}</span>
)

function TripRow({ t, info, on, onClick }: { t: Trip; info?: TripInfo; on: boolean; onClick: () => void }) {
  return (
    <li><button onClick={onClick} aria-pressed={on} className={clsx('w-full border-l-4 px-3 py-2 text-left hover:bg-canvas', on && 'bg-brand-tint')} style={{ borderLeftColor: t.paid ? PAID : UNPAID }}>
      <span className="flex items-center justify-between gap-2 text-xs"><b className="tabular-nums text-navy">{clock(t.from)}–{clock(t.to)}</b>
        <span className="flex items-center gap-1.5">{t.speeding.length > 0 && <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-semibold text-white" style={{ background: SPEEDING }}><Gauge size={11} aria-hidden /> {Math.round(Math.max(...t.speeding.map((s) => s.peak)))} km/h</span>}
          <span className="font-semibold" style={{ color: t.paid ? PAID : UNPAID }}>{t.paid ? 'Paid' : 'Unpaid'}</span></span></span>
      <span className="mt-0.5 block text-sm font-medium text-navy">{t.fromName} <ArrowRight size={12} className="inline" aria-label="to" /> {t.toName}</span>
      <span className="block text-xs text-status-neutral">{t.what} · {t.km.toFixed(1)} km{info?.log?.passengers != null ? ` · ${info.log.passengers} passengers` : ''}</span>
      <DriverLine info={info} />
    </button></li>
  )
}

function TripMap({ bus, branch, zones, days, trips, chosen, info, onPick, events }: { bus: string; branch: BranchCode; zones: TrackPlace[]; days: TrackDay[]; trips: Trip[]; chosen?: Trip; info?: TripInfo; onPick: (id: string) => void; events: ReturnType<typeof useSpeedEvents> }) {
  const [speed, setSpeed] = useState(30)
  const pts = useMemo(() => { const d = chosen && days.find((x) => x.date === chosen.date); return d ? d.points.filter((p) => p.t >= chosen!.from && p.t <= chosen!.to) : [] },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chosen?.id, days.length])
  const legs = useMemo(() => [legsOf(pts)], [pts])
  const end = chosen?.to ?? 0
  const { t, seek, playing, setPlaying } = usePlayback({ legs, end, speed, skip: false })
  useEffect(() => { setPlaying(false); if (chosen) seek(chosen.from) }, [chosen?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const tripKey = trips.map((x) => x.id).join(',')
  const shown = chosen ? [chosen] : trips
  const lines = useMemo<MapLine[]>(() => {
    const out: MapLine[] = [], fast: MapLine[] = []
    // Unpaid first, so paid sits on top where they share the road, and speeding on top of both.
    for (const x of [...shown].sort((a, b) => Number(a.paid) - Number(b.paid))) {
      const all = days.find((d) => d.date === x.date)?.points.filter((p) => p.t >= x.from && p.t <= x.to) ?? []
      let seg: [number, number][] = []
      const push = (n: number) => { if (seg.length > 1) out.push({ key: `${x.id}|${n}|${chosen ? 1 : 0}`, points: seg, color: x.paid ? PAID : UNPAID, weight: chosen ? 6 : 4, opacity: chosen ? 0.9 : 0.55 }); seg = [] }
      all.forEach((p, i) => { if (x.lost.some((l) => l.to === p.t)) push(i); seg.push([p.lat, p.lng]) })
      push(all.length)
      for (const s of x.speeding) fast.push({ key: `${x.id}|fast${s.from}|${chosen ? 1 : 0}`, points: all.filter((p) => p.t >= s.from - 10_000 && p.t <= s.to + 10_000).map((p) => [p.lat, p.lng]), color: SPEEDING, weight: chosen ? 8 : 6, opacity: 1 })
    }
    return [...out, ...fast]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen?.id, tripKey, days.length])
  const dots = useMemo<MapDot[]>(() => shown.flatMap((x) => [
    ...x.speeding.map((s) => ({ key: x.id, lat: s.lat, lng: s.lng, color: SPEEDING, label: `${Math.round(s.peak)} km/h at ${clock(s.from)}, ${dayLabel(x.date)}` })),
    ...(chosen ? x.stops.map((s) => ({ key: x.id, lat: s.lat, lng: s.lng, color: '#3F5F8F', label: `Stopped ${mins(s.to - s.from)}${s.name ? `, ${s.name}` : ''}` })) : []),
  ]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chosen?.id, tripKey])
  // Name only the zones these trips touch; the GPS system has far too many to show them all.
  const names = new Set(shown.flatMap((x) => [x.fromName, x.toName, ...x.stops.map((s) => s.name)]).map((n) => n.replace(/^Near /, '')))
  const nameKey = [...names].sort().join('|')
  const places = useMemo(() => zones.filter((z) => names.has(z.name)), [zones, nameKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const pos = chosen ? positionAt(pts, t) : null
  const over = !!pos && pos.kmh > SPEED_LIMIT + 2

  // Speeding the safety team already has on file for this trip (it also covers the 40 and 60 zones inside the mine).
  const onFile = chosen ? events.filter((e) => { const at = Date.parse(`${e.event_datetime.slice(0, 16)}:00+02:00`); return e.branch === branch && canon(e.vehicle_id) === canon(bus) && e.status !== 'dismissed' && at >= chosen.from - 60_000 && at <= chosen.to + 60_000 }) : []

  return (
    <div className="card overflow-hidden">
      <TrackingMap className="h-[46vh] min-h-[300px] lg:h-[56vh]" places={places} lines={lines} dots={dots} fitKey={`${chosen?.id ?? tripKey}`} onPickDot={onPick}
        fitTo={lines.flatMap((l) => l.points)} vehicles={pos && chosen ? [{ id: bus, label: `${bus} · ${Math.round(pos.kmh)} km/h`, lat: pos.lat, lng: pos.lng, heading: pos.heading, state: pos.state, color: over ? SPEEDING : chosen.paid ? PAID : UNPAID, selected: true }] : []} />
      {!chosen ? <p className="border-t border-black/10 px-4 py-3 text-sm text-status-neutral">{trips.length ? 'All trips in this period. Choose one to see its details and play it back.' : 'Nothing to draw for this period.'}</p> : (
        <div className="space-y-2 border-t border-black/10 p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-navy"><span className="mr-2 rounded px-1.5 py-0.5 text-xs text-white" style={{ background: chosen.paid ? PAID : UNPAID }}>{chosen.paid ? 'Paid' : 'Unpaid'}</span>{chosen.fromName} → {chosen.toName}</div>
              <div className="mt-0.5 text-xs text-status-neutral">{dayLabel(chosen.date)}, {clock(chosen.from)}–{clock(chosen.to)} ({mins(chosen.to - chosen.from)}) · {chosen.km.toFixed(1)} km · top {Math.round(chosen.maxKmh)} km/h{chosen.paid ? ` · ${info?.log ? (info.log.auto ? 'logged by the system' : 'logged') : info?.plan ? 'planned, not logged' : 'not logged or planned'}` : ''}</div>
              <DriverLine info={info} />
            </div>
            <button onClick={() => onPick('')} aria-label="Close trip" className="rounded p-1 text-status-neutral hover:bg-canvas"><X size={16} /></button>
          </div>
          {chosen.speeding.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-xs"><b style={{ color: SPEEDING }}>Speeding:</b>{chosen.speeding.map((s) => <button key={s.from} onClick={() => { seek(Math.max(chosen.from, s.from - 30_000)); setSpeed(10); setPlaying(true) }} className="rounded-full border px-2 py-0.5 font-medium" style={{ borderColor: SPEEDING, color: SPEEDING }} title="Play from just before this">{clock(s.from, true)} · {Math.round(s.peak)} km/h for {Math.max(1, Math.round((s.to - s.from) / 1000))} s{s.near ? `, ${s.near}` : ''}</button>)}</div>}
          {onFile.length > 0 && <div className="text-xs text-navy"><b>In Speed Management:</b> {onFile.map((e) => `${Math.round(e.recorded_speed)} km/h where the limit is ${effectiveLimit(e.speed_limit)}`).join(', ')}</div>}
          <div className="flex items-center gap-2">
            <Button onClick={() => { if (!playing && t >= end) seek(chosen.from); setPlaying(!playing) }} className="w-24">{playing ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Play</>}</Button>
            <div className="relative flex-1">
              <div className="relative h-1.5 rounded bg-black/10" aria-hidden>{chosen.speeding.map((s) => <span key={s.from} className="absolute inset-y-0 rounded" style={{ background: SPEEDING, left: `${((s.from - chosen.from) / (end - chosen.from)) * 100}%`, width: `max(4px, ${((s.to - s.from) / (end - chosen.from)) * 100}%)` }} />)}</div>
              <input type="range" aria-label="Time in the trip" aria-valuetext={clock(t)} min={chosen.from} max={end} step={1000} value={Math.min(end, Math.max(chosen.from, t))} onChange={(e) => seek(Number(e.target.value))} className="block w-full accent-[#D16B21]" />
            </div>
            <span className="w-16 text-right text-sm font-bold tabular-nums text-navy">{clock(t, true)}</span>
            <select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="rounded-lg border border-black/15 bg-white px-1.5 py-1.5 text-xs text-navy">{[5, 10, 30, 60].map((s) => <option key={s} value={s}>{s}×</option>)}</select>
          </div>
        </div>
      )}
    </div>
  )
}
