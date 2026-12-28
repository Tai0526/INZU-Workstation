import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Info, Pause, Play, Search, X, SkipBack, Crosshair } from 'lucide-react'
import clsx from 'clsx'
import { useAuth } from '@/auth/AuthContext'
import Button from '@/components/ui/Button'
import SearchableSelect from '@/components/ui/SearchableSelect'
import TrackingMap, { type MapDot, type MapLine } from '@/components/tracking/TrackingMap'
import BusHistory from '@/components/tracking/BusHistory'
import { useAllVehicles } from '@/lib/fleet/store'
import { LIVE_EVERY_MS, fetchLive, fetchPlaces, fetchDays, isSimulated, type LiveVehicle } from '@/lib/tracking/source'
import { clock, indexAt, legsOf, opDate, placeAt, positionAt, type Leg, type TrackPlace, type TrackPoint, type VehicleState } from '@/lib/tracking/replay'
import { usePlayback } from '@/lib/tracking/usePlayback'

const STATE: Record<VehicleState, { label: string; color: string }> = {
  moving: { label: 'Moving', color: '#2E7D4F' }, stopped: { label: 'Stopped', color: '#3F5F8F' }, lost: { label: 'No signal', color: '#B3261E' }, none: { label: 'No newer data', color: '#6B7280' },
}
const BANDS = [
  { upTo: 40, label: 'up to 40', color: '#7FA8D9' }, { upTo: 60, label: '40–60', color: '#2F6FC0' },
  { upTo: 80, label: '60–80', color: '#C9A227' }, { upTo: Infinity, label: 'over 80 km/h', color: '#B3261E' },
]
const bandOf = (kmh: number) => BANDS.findIndex((b) => kmh <= b.upTo)
const BUS_COLORS = ['#D16B21', '#2F6FC0', '#2E7D4F', '#7B3FA0']
const MAX_BUSES = 4
const SPEEDS = [10, 30, 60, 120]
const mins = (ms: number) => { const m = Math.round(ms / 60_000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` }
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Could not load positions')
const inputCls = 'rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-navy outline-none focus:border-brand'

type View = 'live' | 'history' | 'compare'

/** Where the buses are now, one bus over a period, and several buses side by side. */
export default function Tracking() {
  const { user } = useAuth()
  const branch = user!.branch
  const [params, setParams] = useSearchParams()
  const all = useAllVehicles()
  const fleets = useMemo(() => all.filter((v) => v.branch === branch && v.type === 'bus').map((v) => v.fleet_no).sort(), [all, branch])
  const [places, setPlaces] = useState<TrackPlace[]>([])
  useEffect(() => { let on = true; fetchPlaces(branch).then((p) => on && setPlaces(p)).catch(() => { /* the map still works without names */ }); return () => { on = false } }, [branch])

  const known = useMemo(() => places.filter((p) => p.kind), [places]) // only INZU's own places are named on the open map
  const today = opDate(Date.now())
  const day = (k: string, or: string) => { const v = params.get(k) ?? ''; return /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) && v <= today ? v : or }
  const picked = (params.get('bus') ?? '').split(',').filter((f) => fleets.includes(f))
  const buses = picked.slice(0, MAX_BUSES)
  const asked = params.get('view')
  const view: View = asked === 'history' || asked === 'compare' ? asked : 'live'
  const to = day('to', today), week = opDate(Date.parse(`${to}T12:00:00Z`) - 6 * 86_400_000)
  const earliest = opDate(Date.parse(`${to}T12:00:00Z`) - 13 * 86_400_000), asFrom = day('from', week)
  const query = { bus: picked[0] ?? '', from: asFrom > to ? to : asFrom < earliest ? earliest : asFrom, to, off: (params.get('off') ?? '').split(',').filter(Boolean) }
  const history = (q: typeof query) => setParams({ view: 'history', ...(q.bus && { bus: q.bus }), from: q.from, to: q.to, ...(q.off.length && { off: q.off.join(',') }) }, { replace: true })
  const compare = (b: string[], d: string) => setParams({ view: 'compare', bus: b.join(','), date: d }, { replace: true })
  const open = (v: View) => (v === 'live' ? setParams(picked.length ? { bus: picked.join(',') } : {}, { replace: true }) : v === 'history' ? history({ ...query, bus: picked[0] ?? '' }) : compare(buses, day('date', today)))

  return (
    <div className="page space-y-3">
      {isSimulated && (
        <div className="flex items-start gap-2 rounded-lg border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm text-navy">
          <Info size={16} className="mt-0.5 shrink-0" /><span><b>Sample movements, not real buses.</b> This copy isn't connected to Geotab. The roads are real; the times, speeds and stops are made up{view === 'history' ? ', and so are the driver names and what was logged' : ''}.</span>
        </div>
      )}
      <div className="inline-flex overflow-hidden rounded-lg border border-black/15">
        {([['live', 'Live'], ['history', 'Bus history'], ['compare', 'Compare buses']] as [View, string][]).map(([k, label]) => (
          <button key={k} onClick={() => open(k)} aria-pressed={view === k} className={clsx('px-4 py-2 text-sm font-semibold', view === k ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas')}>{label}</button>
        ))}
      </div>
      {view === 'live' && <Live key={branch} fleets={fleets} zones={places} places={known} onHistory={(f) => history({ bus: f, from: today, to: today, off: [] })} />}
      {view === 'history' && <BusHistory key={branch} branch={branch} fleets={fleets} zones={places} query={query} onChange={history} />}
      {view === 'compare' && <Replay key={branch} fleets={fleets} buses={buses} date={day('date', today)} zones={places} places={known} onChange={compare} />}
    </div>
  )
}

// ── Live ───────────────────────────────────────────────────────────────────
function Live({ fleets, zones, places, onHistory }: { fleets: string[]; zones: TrackPlace[]; places: TrackPlace[]; onHistory: (f: string) => void }) {
  const { user } = useAuth()
  const branch = user!.branch
  const [rows, setRows] = useState<LiveVehicle[] | null>(null)
  const [error, setError] = useState('')
  const [at, setAt] = useState(0)
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<VehicleState | ''>('')
  const [picked, setPicked] = useState('')

  useEffect(() => {
    let on = true, timer = 0
    const load = async () => {
      // A hidden tab doesn't keep asking Geotab.
      if (!document.hidden) {
        try { const r = await fetchLive(branch, fleets); if (on) { setRows(r); setAt(Date.now()); setError('') } } catch (e) { if (on) setError(errorText(e)) }
      }
      if (on) timer = window.setTimeout(load, LIVE_EVERY_MS)
    }
    load()
    return () => { on = false; clearTimeout(timer) }
  }, [branch, fleets])

  const list = rows ?? []
  const count = (s: VehicleState) => list.filter((v) => v.state === s).length
  const shown = list.filter((v) => (!only || v.state === only) && v.fleet_no.toLowerCase().replace(/\s/g, '').includes(q.toLowerCase().replace(/\s/g, '')))
    .sort((a, b) => Number(b.state === 'moving') - Number(a.state === 'moving') || a.fleet_no.localeCompare(b.fleet_no))
  const quiet = rows ? fleets.filter((f) => !list.some((v) => v.fleet_no === f)) : []
  const sel = list.find((v) => v.fleet_no === picked)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {(['moving', 'stopped', 'lost', 'none'] as VehicleState[]).filter((s) => count(s) || s === 'moving' || s === 'stopped').map((s) => (
          <button key={s} onClick={() => setOnly(only === s ? '' : s)} aria-pressed={only === s} className={clsx('inline-flex items-center gap-1.5 rounded-full border bg-white px-3 py-1 text-xs font-semibold text-navy', only === s ? 'border-navy ring-1 ring-navy' : 'border-black/15')}>
            <span className="h-2 w-2 rounded-full" style={{ background: STATE[s].color }} />{STATE[s].label} · {count(s)}
          </button>
        ))}
        {at > 0 && <span className="ml-auto text-xs text-status-neutral">Updated {clock(at, true)}</span>}
      </div>
      {error && <div className="rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{error}{rows ? ' Showing the last positions received.' : ''}</div>}
      <div className="grid gap-3 lg:grid-cols-[1fr_300px]">
        <TrackingMap className="h-[55vh] min-h-[320px] overflow-hidden rounded-xl border border-black/10 lg:h-[68vh]" places={places}
          vehicles={shown.map((v) => ({ id: v.fleet_no, label: v.fleet_no, lat: v.lat, lng: v.lng, heading: v.heading, state: v.state, color: STATE[v.state].color, selected: v.fleet_no === picked }))}
          fitTo={sel ? [[sel.lat, sel.lng]] : [...list, ...places.flatMap((p) => p.points)].map((v) => [v.lat, v.lng])} fitKey={`${!!rows}|${places.length}|${picked}`} follow={picked} onPick={setPicked} />
        <div className="card flex max-h-[68vh] flex-col overflow-hidden">
          <label className="flex items-center gap-2 border-b border-black/10 px-3 py-2"><Search size={14} className="text-status-neutral" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a bus" aria-label="Find a bus" className="w-full bg-transparent text-sm text-navy outline-none" /></label>
          <ul className="flex-1 divide-y divide-black/5 overflow-y-auto">
            {!rows && !error && <li className="px-3 py-6 text-center text-sm text-status-neutral">Loading positions…</li>}
            {rows && !shown.length && <li className="px-3 py-6 text-center text-sm text-status-neutral">No buses match.</li>}
            {shown.map((v) => {
              const place = placeAt(zones, v)
              return (
                <li key={v.fleet_no} className={clsx(picked === v.fleet_no && 'bg-brand-tint')}>
                  <button onClick={() => setPicked(picked === v.fleet_no ? '' : v.fleet_no)} className="flex w-full items-center gap-2 px-3 py-2 text-left">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: STATE[v.state].color }} />
                    <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-navy">{v.fleet_no}</span>
                      <span className="block truncate text-xs text-status-neutral">{place ? `At ${place}` : 'On the road'}{Date.now() - v.t > 10 * 60_000 ? ` · last heard ${clock(v.t)}` : ''}</span></span>
                    <span className="text-xs font-medium text-navy">{v.state === 'moving' ? `${Math.round(v.kmh)} km/h` : STATE[v.state].label}</span>
                  </button>
                  {picked === v.fleet_no && <div className="px-3 pb-2"><Button variant="secondary" onClick={() => onHistory(v.fleet_no)}>See today’s trips</Button></div>}
                </li>
              )
            })}
          </ul>
          {quiet.length > 0 && <div className="border-t border-black/10 px-3 py-2 text-xs text-status-neutral">No GPS: {quiet.join(', ')}</div>}
        </div>
      </div>
    </div>
  )
}

// ── Replay ─────────────────────────────────────────────────────────────────
function Replay({ fleets, buses, date, zones, places, onChange }: { fleets: string[]; buses: string[]; date: string; zones: TrackPlace[]; places: TrackPlace[]; onChange: (buses: string[], date: string) => void }) {
  const { user } = useAuth()
  const branch = user!.branch
  const [tracks, setTracks] = useState<Record<string, TrackPoint[]>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [speed, setSpeed] = useState(60)
  const [skip, setSkip] = useState(true)
  const [follow, setFollow] = useState(false)
  const [focus, setFocus] = useState('')
  const busKey = buses.join(',')
  const legs = useMemo(() => Object.fromEntries(Object.entries(tracks).map(([f, p]) => [f, legsOf(p)])) as Record<string, Leg[]>, [tracks])
  const [start, end] = useMemo(() => {
    const p = Object.values(tracks).filter((x) => x.length)
    return p.length ? [Math.min(...p.map((x) => x[0].t)), Math.max(...p.map((x) => x[x.length - 1].t))] : [0, 0]
  }, [tracks])
  const allLegs = useMemo(() => Object.values(legs), [legs])
  const { t, seek, playing, setPlaying } = usePlayback({ legs: allLegs, end, speed, skip })

  useEffect(() => {
    let on = true
    setPlaying(false); setError('')
    if (!busKey) { setTracks({}); return }
    setLoading(true)
    const list = busKey.split(',')
    Promise.all(list.map((f) => fetchDays(branch, f, [date]).then((d) => d[0].points))).then((got) => {
      if (!on) return
      setTracks(Object.fromEntries(list.map((f, i) => [f, got[i]])))
      const starts = got.filter((p) => p.length).map((p) => (legsOf(p).find((l) => l.kind === 'drive')?.from ?? p[0].t))
      seek(starts.length ? Math.min(...starts) : 0)
    }).catch((e) => { if (on) { setTracks({}); setError(errorText(e)) } }).finally(() => { if (on) setLoading(false) })
    return () => { on = false }
  }, [branch, busKey, date, seek, setPlaying])

  const ready = buses.filter((f) => tracks[f]?.length)
  const readyKey = ready.join(',')
  const main = ready.includes(focus) ? focus : ready[0] ?? ''

  // One bus: its path coloured by speed. Several: one colour each.
  const lines = useMemo<MapLine[]>(() => {
    const names = readyKey ? readyKey.split(',') : []
    if (names.length !== 1) return names.map((f) => ({ key: f, points: tracks[f].map((p) => [p.lat, p.lng]), color: BUS_COLORS[buses.indexOf(f)], weight: 4, opacity: 0.6 }))
    const pts = tracks[names[0]], out: MapLine[] = []
    const gaps = legs[names[0]].filter((l) => l.kind === 'lost')
    let cur: MapLine | null = null, band = -1
    for (let i = 1; i < pts.length; i++) {
      if (gaps.some((g) => g.from === pts[i - 1].t)) { cur = null; band = -1; continue }
      if (pts[i].kmh < 1 && pts[i - 1].kmh < 1) continue
      const b = bandOf(pts[i].kmh)
      if (b !== band || !cur) { band = b; cur = { key: `${names[0]}-${date}-${i}`, points: [[pts[i - 1].lat, pts[i - 1].lng]], color: BANDS[b].color, weight: b === 3 ? 6 : 4 }; out.push(cur) }
      cur.points.push([pts[i].lat, pts[i].lng])
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracks, legs, readyKey, date])
  const dots = useMemo<MapDot[]>(() => (legs[main] ?? []).filter((l) => l.kind !== 'drive').map((l) => ({
    key: String(l.from), lat: l.lat, lng: l.lng, color: STATE[l.kind === 'lost' ? 'lost' : 'stopped'].color,
    label: `${l.kind === 'lost' ? 'Signal lost' : 'Stopped'} ${clock(l.from)}–${clock(l.to)} (${mins(l.to - l.from)})`,
  })), [legs, main])

  const pos = ready.map((f) => ({ f, p: positionAt(tracks[f], t) }))
  const vehicles = pos.filter((x) => x.p).map(({ f, p }) => ({ id: f, label: f, lat: p!.lat, lng: p!.lng, heading: p!.heading, state: p!.state, color: BUS_COLORS[buses.indexOf(f)], selected: ready.length > 1 && f === main }))
  const totals = useMemo(() => {
    const l = legs[main] ?? [], d = l.filter((x) => x.kind === 'drive')
    return { km: d.reduce((s, x) => s + x.km, 0), drive: d.reduce((s, x) => s + x.to - x.from, 0), max: d.reduce((m, x) => Math.max(m, x.maxKmh), 0), drives: d.length, lost: l.some((x) => x.kind === 'lost') }
  }, [legs, main])
  const empty = buses.filter((f) => tracks[f] && !tracks[f].length)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input type="date" aria-label="Day" value={date} max={opDate(Date.now())} onChange={(e) => e.target.value && onChange(buses, e.target.value)} className={inputCls} />
        {buses.map((f, i) => (
          <span key={f} className={clsx('inline-flex items-center gap-1.5 rounded-full border bg-white py-1 pl-3 pr-1.5 text-sm font-semibold text-navy', f === main && ready.length > 1 ? 'border-navy' : 'border-black/15')}>
            <button onClick={() => setFocus(f)} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: BUS_COLORS[i] }} />{f}</button>
            <button onClick={() => onChange(buses.filter((b) => b !== f), date)} aria-label={`Remove ${f}`} className="rounded-full p-1 text-status-neutral hover:bg-canvas"><X size={13} /></button>
          </span>
        ))}
        {buses.length < MAX_BUSES && <SearchableSelect className={clsx(inputCls, "w-48")} value="" onChange={(f) => f && onChange([...buses, f], date)} placeholder={buses.length ? 'Add another bus' : 'Choose a bus'} options={fleets.filter((f) => !buses.includes(f)).map((f) => ({ value: f, label: f }))} />}
        <span className="text-xs text-status-neutral">Day runs 03:00 to 03:00</span>
      </div>
      {error && <div className="rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{error}</div>}
      {!loading && empty.length > 0 && <div className="rounded-lg border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm text-navy">No GPS for {empty.join(', ')} on this day.</div>}

      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <div className="card overflow-hidden">
          <div className="relative">
            <TrackingMap className="h-[42vh] min-h-[280px] lg:h-[48vh]" places={places} vehicles={vehicles} lines={lines} dots={dots} follow={follow ? main : ''} onPick={setFocus}
              fitTo={ready.flatMap((f) => tracks[f].map((p) => [p.lat, p.lng] as [number, number]))} fitKey={loading ? 'loading' : `${readyKey}|${date}`} />
            {(loading || !ready.length) && <div className="absolute inset-0 flex items-center justify-center bg-surface/70 text-sm font-medium text-navy">{loading ? 'Loading the day…' : buses.length ? 'Nothing to replay' : 'Choose a bus to replay its day'}</div>}
          </div>
          <div className="space-y-2 border-t border-black/10 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => { if (!playing && t >= end) seek(start); setPlaying(!playing) }} disabled={!ready.length} className="w-24">{playing ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Play</>}</Button>
              <Button variant="secondary" onClick={() => seek(start)} disabled={!ready.length} aria-label="Back to the start"><SkipBack size={14} /></Button>
              <span className="w-24 text-center font-display text-lg font-bold tabular-nums text-navy">{ready.length ? clock(t, true) : '--:--:--'}</span>
              <div className="inline-flex overflow-hidden rounded-lg border border-black/15" role="group" aria-label="Playback speed">
                {SPEEDS.map((s) => <button key={s} onClick={() => setSpeed(s)} aria-pressed={speed === s} className={clsx('px-2.5 py-1.5 text-xs font-semibold', speed === s ? 'bg-navy text-white' : 'bg-white text-navy')}>{s}×</button>)}
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-navy"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} /> Skip stops</label>
              <button onClick={() => setFollow(!follow)} aria-pressed={follow} className={clsx('inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold', follow ? 'border-brand bg-brand-tint text-navy' : 'border-black/15 text-navy')}><Crosshair size={13} /> Follow</button>
            </div>
            <DayBar legs={legs[main] ?? []} start={start} end={end} />
            <input type="range" aria-label="Time of day" aria-valuetext={clock(t)} min={start} max={end || 1} step={1000} value={t} disabled={!ready.length} onChange={(e) => seek(Number(e.target.value))} className="block w-full accent-[#D16B21]" />
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-status-neutral">
              <span>{ready.length ? clock(start) : ''}</span>
              {ready.length === 1 && <span className="flex flex-wrap gap-x-3">{BANDS.map((b) => <span key={b.label} className="inline-flex items-center gap-1"><span className="h-1.5 w-4 rounded" style={{ background: b.color }} />{b.label}</span>)}</span>}
              <span>{ready.length ? clock(end) : ''}</span>
            </div>
          </div>
        </div>

        <div className="card flex max-h-[80vh] flex-col overflow-hidden">
          {pos.map(({ f, p }) => (
            <button key={f} onClick={() => setFocus(f)} className={clsx('flex w-full items-center gap-2 border-b border-black/10 px-3 py-2 text-left', f === main && ready.length > 1 && 'bg-brand-tint')}>
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: BUS_COLORS[buses.indexOf(f)] }} />
              <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-navy">{f}</span><span className="block truncate text-xs text-status-neutral">{p ? (placeAt(zones, p) || 'On the road') : 'Not started yet'}</span></span>
              <span className="text-sm font-semibold tabular-nums text-navy">{!p ? '' : p.state === 'moving' ? `${Math.round(p.kmh)} km/h` : STATE[p.state].label}</span>
            </button>
          ))}
          {main && (
            <>
              <div className="grid grid-cols-3 border-b border-black/10 text-center">
                {[['Distance', `${Math.round(totals.km)} km`], ['Driving', mins(totals.drive)], ['Top speed', `${Math.round(totals.max)} km/h`]].map(([a, b]) => <div key={a} className="px-1 py-2"><div className="text-[11px] text-status-neutral">{a}</div><div className="text-sm font-bold text-navy">{b}</div></div>)}
              </div>
              {totals.lost && <div className="border-b border-black/10 px-3 py-1.5 text-xs text-status-critical">Signal was lost for part of the day, so the distance is a little low.</div>}
              <LegList legs={legs[main]} track={tracks[main]} places={zones} active={legs[main].findIndex((l) => l.from <= t && t < l.to)} onSeek={seek} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** The day at a glance above the slider: when it drove, stood, or lost signal. */
function DayBar({ legs, start, end }: { legs: Leg[]; start: number; end: number }) {
  const span = end - start || 1
  return (
    <div className="relative h-2 overflow-hidden rounded bg-black/10" aria-hidden>
      {legs.filter((l) => l.kind !== 'stop').map((l) => <span key={l.from} className="absolute inset-y-0" style={{ left: `${((l.from - start) / span) * 100}%`, width: `${Math.max(0.2, ((l.to - l.from) / span) * 100)}%`, background: l.kind === 'lost' ? STATE.lost.color : STATE.moving.color }} />)}
    </div>
  )
}

function LegList({ legs, track, places, active, onSeek }: { legs: Leg[]; track: TrackPoint[]; places: TrackPlace[]; active: number; onSeek: (t: number) => void }) {
  const names = useMemo(() => legs.map((l) => {
    const end = track[Math.max(0, indexAt(track, l.to))]
    return { from: placeAt(places, l), to: end ? placeAt(places, end) : '' }
  }), [legs, track, places])
  return (
    <ol className="flex-1 divide-y divide-black/5 overflow-y-auto">
      {legs.map((l, i) => (
        <li key={l.from}>
          <button onClick={() => onSeek(l.from)} aria-current={i === active || undefined} className={clsx('w-full px-3 py-2 text-left hover:bg-canvas', i === active && 'bg-canvas')}>
            <span className="flex items-baseline justify-between gap-2 text-xs"><span className="font-semibold tabular-nums text-navy">{clock(l.from)}–{clock(l.to)}</span><span className="text-status-neutral">{mins(l.to - l.from)}</span></span>
            <span className={clsx('block text-sm', l.kind === 'drive' ? 'font-medium text-navy' : l.kind === 'lost' ? 'text-status-critical' : 'text-status-neutral')}>
              {l.kind === 'drive' ? `${names[i].from || 'Road'} → ${names[i].to || 'road'}` : l.kind === 'lost' ? 'No signal' : `Stopped${names[i].from ? ` at ${names[i].from}` : ' on the road'}`}
            </span>
            {l.kind === 'drive' && <span className="block text-xs text-status-neutral">{l.km.toFixed(1)} km · top <span className={clsx(l.maxKmh > 80 && 'font-semibold text-status-critical')}>{Math.round(l.maxKmh)} km/h</span></span>}
          </button>
        </li>
      ))}
    </ol>
  )
}
