import { useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { Bus, ChevronLeft, ChevronRight, Download, ArrowDownWideNarrow } from 'lucide-react'
import clsx from 'clsx'
import type { Allocation } from '@/lib/operations/types'
import { FilterChips, SearchBox, Segmented, StatTile, localToday, shiftDate } from './kit'

/**
 * Trips per bus over a day, week, month, quarter or year — every logged run in
 * Bus Allocation counts as one trip. Used on Bus Allocation ("Trips by bus") and
 * on the Operations Overview.
 *
 * The week runs Friday → Thursday, like the Weekly Plan (shift change Friday).
 */
export type TripScope = 'day' | 'week' | 'month' | 'quarter' | 'year'
const SCOPES: readonly (readonly [TripScope, string])[] = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year']]

const ymd = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10)
const parts = (iso: string) => iso.split('-').map(Number) as [number, number, number]

/** First and last date (inclusive) of the period containing `anchor`. */
export function periodRange(scope: TripScope, anchor: string): { from: string; to: string; label: string } {
  const [y, m, d] = parts(anchor)
  if (scope === 'day') return { from: anchor, to: anchor, label: new Date(`${anchor}T00:00:00`).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) }
  if (scope === 'week') {
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay() // 0 Sun … 5 Fri
    const from = shiftDate(anchor, -((wd - 5 + 7) % 7))
    const to = shiftDate(from, 6)
    const f = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString('en', { day: 'numeric', month: 'short' })
    return { from, to, label: `Week ${f(from)} – ${f(to)}` }
  }
  if (scope === 'month') return { from: ymd(y, m - 1, 1), to: ymd(y, m, 0), label: new Date(y, m - 1, 1).toLocaleDateString('en', { month: 'long', year: 'numeric' }) }
  if (scope === 'quarter') { const q = Math.floor((m - 1) / 3); return { from: ymd(y, q * 3, 1), to: ymd(y, q * 3 + 3, 0), label: `Q${q + 1} ${y} (${['Jan–Mar', 'Apr–Jun', 'Jul–Sep', 'Oct–Dec'][q]})` } }
  return { from: ymd(y, 0, 1), to: ymd(y, 11, 31), label: String(y) }
}
/** Move the anchor one period back/forward. */
export function stepPeriod(scope: TripScope, anchor: string, dir: -1 | 1): string {
  const [y, m] = parts(anchor)
  if (scope === 'day') return shiftDate(anchor, dir)
  if (scope === 'week') return shiftDate(anchor, 7 * dir)
  if (scope === 'month') return ymd(y, m - 1 + dir, 1)
  if (scope === 'quarter') return ymd(y, m - 1 + 3 * dir, 1)
  return ymd(y + dir, 0, 1)
}

interface Row { fleet: string; reg: string; trips: number; pickups: number; knockoffs: number; pax: number; days: number; auto: number }
type SortKey = 'trips' | 'fleet' | 'pax' | 'days'
type Show = 'all' | 'worked' | 'idle'

export default function BusTripCounts({ allocations, vehicles = [], anchor: anchorProp, defaultScope = 'month', branchLabel = '', compact = false }: {
  /** This branch's logged runs (all dates). */
  allocations: Allocation[]
  /** Active buses, so buses with no trips show up as idle. */
  vehicles?: { fleet_no: string; reg_plate?: string }[]
  /** Date the period starts from (e.g. the day open in Bus Allocation). */
  anchor?: string
  defaultScope?: TripScope
  branchLabel?: string
  compact?: boolean
}) {
  const [scope, setScope] = useState<TripScope>(defaultScope)
  const [anchor, setAnchor] = useState(anchorProp ?? localToday())
  const [seenProp, setSeenProp] = useState(anchorProp)
  if (anchorProp !== seenProp) { setSeenProp(anchorProp); if (anchorProp) setAnchor(anchorProp) }
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<SortKey>('trips')
  const [show, setShow] = useState<Show>('all')

  const range = periodRange(scope, anchor)
  const rows = useMemo(() => {
    const m = new Map<string, Row & { dates: Set<string> }>()
    const get = (fleet: string, reg = '') => {
      let r = m.get(fleet)
      if (!r) { r = { fleet, reg, trips: 0, pickups: 0, knockoffs: 0, pax: 0, days: 0, auto: 0, dates: new Set() }; m.set(fleet, r) }
      if (!r.reg && reg) r.reg = reg
      return r
    }
    for (const v of vehicles) get(v.fleet_no, v.reg_plate ?? '')
    for (const a of allocations) {
      if (a.date < range.from || a.date > range.to || !a.fleet_no) continue
      const r = get(a.fleet_no, a.reg_no)
      r.trips++; r.pax += a.passengers ?? 0; r.dates.add(a.date)
      if (a.trip_type === 'pickup') r.pickups++; else r.knockoffs++
      if (a.source === 'auto') r.auto++
    }
    return [...m.values()].map(({ dates, ...r }) => ({ ...r, days: dates.size }))
  }, [allocations, vehicles, range.from, range.to])

  const worked = rows.filter((r) => r.trips > 0)
  const totalTrips = worked.reduce((s, r) => s + r.trips, 0)
  const max = Math.max(1, ...rows.map((r) => r.trips))
  const busiest = [...worked].sort((a, b) => b.trips - a.trips)[0]
  const ql = q.trim().toLowerCase()
  const base = rows.filter((r) => !ql || `${r.fleet} ${r.reg}`.toLowerCase().includes(ql))
  const shown = base
    .filter((r) => (show === 'worked' ? r.trips > 0 : show === 'idle' ? r.trips === 0 : true))
    .sort((a, b) => sort === 'fleet' ? a.fleet.localeCompare(b.fleet, undefined, { numeric: true })
      : (b[sort] - a[sort]) || a.fleet.localeCompare(b.fleet, undefined, { numeric: true }))

  function exportExcel() {
    const ws = XLSX.utils.json_to_sheet(shown.map((r) => ({
      Bus: r.fleet, Reg: r.reg, Trips: r.trips, Pickups: r.pickups, 'Knock-offs': r.knockoffs, Passengers: r.pax,
      'Avg per trip': r.trips ? Math.round(r.pax / r.trips) : 0, 'Days worked': r.days, 'Auto-logged': r.auto,
    })))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Trips by bus')
    XLSX.writeFile(wb, `INZU_Trips_by_bus_${branchLabel}_${range.from}_to_${range.to}.xlsx`)
  }
  const th = (k: SortKey, label: string, right = true) => (
    <th className={clsx('px-3 py-2 font-medium', right && 'text-right')}>
      <button onClick={() => setSort(k)} className={clsx('inline-flex items-center gap-1 hover:text-navy', sort === k && 'text-navy')}>
        {label}{sort === k && <ArrowDownWideNarrow size={12} />}
      </button>
    </th>
  )

  return (
    <div className="card overflow-hidden">
      <div className="space-y-3 border-b border-black/5 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Bus size={16} className="text-brand" />
          <h3 className="font-display text-sm font-bold text-navy">Trips by bus</h3>
          <span className="text-xs text-status-neutral">each logged run = one trip</span>
          <button onClick={exportExcel} disabled={shown.length === 0} className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-black/15 bg-white px-3 py-1.5 text-xs font-medium text-navy hover:bg-canvas disabled:opacity-40">
            <Download size={13} /> Excel
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented options={SCOPES} value={scope} onChange={setScope} />
          <div className="inline-flex items-stretch overflow-hidden rounded-lg border border-black/15 bg-white">
            <button onClick={() => setAnchor(stepPeriod(scope, anchor, -1))} className="px-2 py-1.5 text-navy hover:bg-canvas" title="Previous"><ChevronLeft size={15} /></button>
            <span className="border-x border-black/10 px-3 py-1.5 text-xs font-semibold text-navy">{range.label}</span>
            <button onClick={() => setAnchor(stepPeriod(scope, anchor, 1))} className="px-2 py-1.5 text-navy hover:bg-canvas" title="Next"><ChevronRight size={15} /></button>
          </div>
          {anchor !== (anchorProp ?? localToday()) && <button onClick={() => setAnchor(anchorProp ?? localToday())} className="text-xs font-medium text-brand hover:underline">Back to {anchorProp ? 'this day' : 'today'}</button>}
        </div>
        {!compact && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <StatTile label="Trips" value={totalTrips.toLocaleString()} />
            <StatTile label="Buses that ran" value={`${worked.length}${vehicles.length ? ` / ${rows.length}` : ''}`} />
            <StatTile label="Avg trips per bus" value={worked.length ? (totalTrips / worked.length).toFixed(1) : '—'} />
            <StatTile label="Busiest bus" value={busiest ? `${busiest.fleet} · ${busiest.trips}` : '—'} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="Find a bus…" className="sm:max-w-[220px]" />
          <FilterChips<Show> value={show} onChange={setShow} chips={[
            { key: 'all', label: 'All', count: base.length },
            { key: 'worked', label: 'Ran', count: base.filter((r) => r.trips > 0).length },
            ...(vehicles.length ? [{ key: 'idle' as Show, label: 'No trips', count: base.filter((r) => r.trips === 0).length, attention: true }] : []),
          ]} clear={null} />
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-status-neutral">No trips logged for {range.label}.</p>
      ) : (
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-canvas text-xs text-status-neutral">
              <tr>
                {th('fleet', 'Bus', false)}
                {th('trips', 'Trips')}
                <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">Pickups</th>
                <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">Knock-offs</th>
                {th('pax', 'Passengers')}
                {th('days', 'Days')}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.fleet} className={clsx('border-t border-black/5', r.trips === 0 && 'text-status-neutral')}>
                  <td className="px-3 py-2">
                    <div className="font-medium text-navy">{r.fleet}{r.reg && <span className="font-normal text-status-neutral"> · {r.reg}</span>}</div>
                    <div className="mt-1 h-1.5 w-full max-w-[180px] overflow-hidden rounded-full bg-canvas">
                      <div className="h-full rounded-full bg-brand" style={{ width: `${(r.trips / max) * 100}%` }} />
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right font-display font-bold text-navy">
                    {r.trips}
                    {r.auto > 0 && <div className="text-[10px] font-normal text-status-neutral" title="Logged by the system from Geotab">{r.auto} auto</div>}
                  </td>
                  <td className="hidden px-3 py-2 text-right text-status-neutral sm:table-cell">{r.pickups}</td>
                  <td className="hidden px-3 py-2 text-right text-status-neutral sm:table-cell">{r.knockoffs}</td>
                  <td className="px-3 py-2 text-right text-status-neutral">{r.pax.toLocaleString()}{r.trips > 0 && <div className="text-[10px]">{Math.round(r.pax / r.trips)}/trip</div>}</td>
                  <td className="px-3 py-2 text-right text-status-neutral">{r.days}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-navy/15 bg-canvas text-sm font-semibold text-navy">
                <td className="px-3 py-2">Total · {shown.filter((r) => r.trips).length} bus{shown.filter((r) => r.trips).length === 1 ? '' : 'es'}</td>
                <td className="px-3 py-2 text-right">{shown.reduce((s, r) => s + r.trips, 0)}</td>
                <td className="hidden px-3 py-2 text-right sm:table-cell">{shown.reduce((s, r) => s + r.pickups, 0)}</td>
                <td className="hidden px-3 py-2 text-right sm:table-cell">{shown.reduce((s, r) => s + r.knockoffs, 0)}</td>
                <td className="px-3 py-2 text-right">{shown.reduce((s, r) => s + r.pax, 0).toLocaleString()}</td>
                <td className="px-3 py-2" />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}
