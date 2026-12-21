import { useMemo, useState } from 'react'
import { ShieldCheck, Plus, Pencil, Trash2, Download, ArrowRight, MapPin, X, RefreshCw } from 'lucide-react'
import StatusPill, { statusToneCls as toneCls } from '@/components/geotab/StatusPill'
import clsx from 'clsx'
import { useAuth } from '@/auth/AuthContext'
import { BRANCHES, type BranchCode } from '@/lib/roles'
import { canEdit } from '@/lib/permissions'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'
import { useDailyPlan, useAllocations, useAllocPlanLinks } from '@/lib/operations/store'
import { useLocations } from '@/lib/operations/locations'
import { TRIP_LABEL, type TripType } from '@/lib/operations/types'
import {
  STATUS_META, runTripCheck, geoPlacesStore, tripRulesStore, useGeoAreas, useGeoPlaces, useTripChecks, useTripRules,
  type CheckStatus, type GeoPlace, type PlaceKind, type TripRule,
} from '@/lib/geotab/store'

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const inputCls = 'w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-brand'
const list = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
const hm = (isoTs: string) => { const d = new Date(Date.parse(isoTs) + 2 * 3600_000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` }

type Tab = 'results' | 'rules' | 'places'

export default function TripVerification() {
  const { user } = useAuth()
  const branch = user!.branch
  const branchLabel = BRANCHES.find((b) => b.code === branch)!.short
  const canSetUp = canEdit(user!.role, 'operations')
  const [tab, setTab] = useState<Tab>('results')

  return (
    <div className="page space-y-4">
      <p className="max-w-3xl text-sm text-status-neutral">
        Geotab checks every planned and logged trip against what the buses actually did. People still log their runs; this
        <span className="font-medium text-navy"> verifies</span> them — and flags runs that happened but weren't logged, or were logged but never happened.
        The rules below decide what counts as a run, using geotab-lab's zones.
      </p>
      <div className="inline-flex overflow-hidden rounded-lg border border-black/15">
        {([['results', 'Results'], ['rules', 'Rules'], ['places', 'Places & zones']] as [Tab, string][]).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={clsx('px-4 py-2 text-sm font-semibold', tab === k ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas')}>{label}</button>
        ))}
      </div>
      {tab === 'results' && <Results branch={branch} branchLabel={branchLabel} canRun={canSetUp || user!.role === 'route_supervisor'} />}
      {tab === 'rules' && <Rules branch={branch} canEdit={canSetUp} />}
      {tab === 'places' && <Places branch={branch} canEdit={canSetUp} />}
    </div>
  )
}

// ── Results ────────────────────────────────────────────────────────────────
function Results({ branch, branchLabel, canRun }: { branch: BranchCode; branchLabel: string; canRun: boolean }) {
  const [running, setRunning] = useState(false)
  const [runMsg, setRunMsg] = useState<{ ok: boolean; message: string } | null>(null)
  async function checkNow() { setRunning(true); setRunMsg(null); setRunMsg(await runTripCheck(date)); setRunning(false) }
  const [date, setDate] = useState(iso(new Date()))
  const [only, setOnly] = useState<CheckStatus | ''>('')
  const all = useTripChecks()
  const plan = useDailyPlan()
  const allocs = useAllocations()
  const links = useAllocPlanLinks()
  const places = useGeoPlaces()
  const areas = useGeoAreas()
  const rules = useTripRules()

  const day = useMemo(() => all.filter((c) => c.branch === branch && c.date === date).sort((a, b) => (a.planned_time || '').localeCompare(b.planned_time || '')), [all, branch, date])
  const counts = day.reduce<Partial<Record<CheckStatus, number>>>((m, c) => ({ ...m, [c.status]: (m[c.status] ?? 0) + 1 }), {})
  const shown = only ? day.filter((c) => c.status === only) : day
  const lastRun = day.reduce((m, c) => (c.checked_at > m ? c.checked_at : m), '')

  // The day, in the shape the dry-run script reads (scripts/geotab-dryrun.ts).
  function downloadDay() {
    const dayPlan = plan.filter((t) => t.branch === branch && t.date === date)
    const file = {
      format: 'inzu-trip-check-day', date, branch,
      plan: dayPlan.map((t) => ({ id: t.id, fleet_no: t.fleet_no, trip_type: t.trip_type, from_location: t.from_location, to_location: t.to_location, departure_time: t.departure_time })),
      logged: allocs.filter((a) => a.branch === branch && a.date === date).map((a) => ({ id: a.id, fleet_no: a.fleet_no, trip_type: a.trip_type, location: a.location, departure_time: a.departure_time, plan_trip_id: links[a.id] ?? a.plan_trip_id ?? '' })),
      places: places.filter((p) => p.branch === branch).map(({ place, kind, zones, drop_off_zones, pick_up_zones }) => ({ place, kind, zones, drop_off_zones, pick_up_zones })),
      areas: areas.filter((a) => a.branch === branch).map(({ name, points, lat, lng, radius }) => ({ name, points, lat, lng, radius })),
      rules: rules.filter((r) => r.branch === branch).map(({ id, name, trip_type, from_place, from_areas, to_places, to_areas, window_from, window_to, active }) => ({ id, name, trip_type, from_place, from_areas, to_places, to_areas, window_from, window_to, active })),
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: 'application/json' }))
    a.download = `trip-check-${branch}-${date}.json`
    document.body.appendChild(a); a.click(); a.remove()
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-navy outline-none focus:border-brand" />
        {lastRun && <span className="text-xs text-status-neutral">Last checked {new Date(lastRun).toLocaleString()}</span>}
        <div className="ml-auto flex gap-2">
          {canRun && <Button variant="secondary" onClick={checkNow} disabled={running}><RefreshCw size={14} className={running ? 'animate-spin' : ''} /> {running ? 'Checking…' : 'Check now'}</Button>}
          <Button variant="secondary" onClick={downloadDay}><Download size={14} /> Download day for dry run</Button>
        </div>
      </div>
      {runMsg && <div className={clsx('rounded-lg border px-3 py-2 text-sm', runMsg.ok ? 'border-status-good/30 bg-status-good/5 text-status-good' : 'border-status-warning/40 bg-status-warning/10 text-[#8a6d10]')}>{runMsg.message}</div>}

      {day.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          <button onClick={() => setOnly('')} className={clsx('rounded-full px-2.5 py-1 text-xs font-medium', !only ? 'bg-navy text-white' : 'border border-black/15 bg-white text-navy')}>All · {day.length}</button>
          {(Object.keys(STATUS_META) as CheckStatus[]).filter((s) => counts[s]).map((s) => (
            <button key={s} onClick={() => setOnly(only === s ? '' : s)} className={clsx('rounded-full px-2.5 py-1 text-xs font-semibold', only === s ? 'ring-2 ring-navy' : '', toneCls[STATUS_META[s].tone])}>{STATUS_META[s].label} · {counts[s]}</button>
          ))}
        </div>
      )}

      {day.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 px-6 py-12 text-center text-sm text-status-neutral">
          <ShieldCheck size={26} className="text-status-neutral/60" />
          <div>No Geotab results for {branchLabel} on this day yet.</div>
          <div className="max-w-lg text-xs">The server checks every 30 minutes; planned runs Geotab saw but nobody logged within 3 hours are auto-logged in Bus Allocation. Before it is switched on, use <b>Download day for dry run</b> and run <code className="rounded bg-canvas px-1">scripts/geotab-dryrun.ts</code> to see what it would find.</div>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-navy text-white"><tr>
                <th className="px-4 py-2.5 font-medium">Time</th><th className="px-4 py-2.5 font-medium">Bus</th><th className="px-4 py-2.5 font-medium">Type</th>
                <th className="px-4 py-2.5 font-medium">Route</th><th className="px-4 py-2.5 font-medium">Verdict</th><th className="px-4 py-2.5 font-medium">What Geotab saw</th>
              </tr></thead>
              <tbody>
                {shown.map((c, i) => (
                  <tr key={c.id} className={clsx(i % 2 && 'bg-canvas/40')}>
                    <td className="px-4 py-2.5 font-display font-bold text-navy">{c.planned_time || '—'}</td>
                    <td className="px-4 py-2.5 text-navy">{c.fleet_no}</td>
                    <td className="px-4 py-2.5 text-status-neutral">{c.trip_type ? TRIP_LABEL[c.trip_type as TripType] : '—'}{c.kind !== 'plan' && <span className="ml-1 text-[10px] uppercase">({c.kind === 'logged' ? 'logged, no plan' : 'not planned'})</span>}</td>
                    <td className="px-4 py-2.5 text-navy">{c.route}</td>
                    <td className="px-4 py-2.5"><StatusPill status={c.status} /></td>
                    <td className="px-4 py-2.5 text-xs text-status-neutral">
                      {c.detected ? <span className="inline-flex items-center gap-1 text-navy">{c.detected.fleet}: {c.detected.from} {hm(c.detected.depart)} <ArrowRight size={11} /> {c.detected.stops?.map((s) => <span key={s.arrive} className="inline-flex items-center gap-1 text-status-neutral">{s.place} {hm(s.arrive)} <ArrowRight size={11} /></span>)}{c.detected.to} {hm(c.detected.arrive)}</span> : null}
                      {c.note && <div>{c.note}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Rules ──────────────────────────────────────────────────────────────────
function Rules({ branch, canEdit }: { branch: BranchCode; canEdit: boolean }) {
  const rules = useTripRules().filter((r) => r.branch === branch).sort((a, b) => a.window_from.localeCompare(b.window_from))
  const [editing, setEditing] = useState<TripRule | 'new' | null>(null)
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <p className="text-sm text-status-neutral">A bus leaving the <b>from</b> place for one of the <b>to</b> places, departing inside the window, made that kind of run.</p>
        {canEdit && <Button className="ml-auto" onClick={() => setEditing('new')}><Plus size={15} /> Add rule</Button>}
      </div>
      <div className="space-y-2">
        {rules.length === 0 && <div className="card px-4 py-8 text-center text-sm text-status-neutral">No rules yet.</div>}
        {rules.map((r) => (
          <div key={r.id} className={clsx('card flex flex-wrap items-center gap-x-4 gap-y-1.5 p-3.5', !r.active && 'opacity-60')}>
            <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-semibold', r.trip_type === 'pickup' ? 'bg-brand-tint text-brand' : 'bg-status-warning/15 text-[#8a6d10]')}>{TRIP_LABEL[r.trip_type]}</span>
            <span className="font-display font-bold text-navy">{r.window_from}–{r.window_to}</span>
            <span className="inline-flex flex-wrap items-center gap-1.5 text-sm text-navy">{r.from_place}<ArrowRight size={13} className="text-status-neutral" />{r.to_places.join(' / ')}</span>
            <span className="text-xs text-status-neutral">{r.name}{!r.active && ' · switched off'}</span>
            {canEdit && (
              <div className="ml-auto flex gap-1">
                <button onClick={() => setEditing(r)} className="rounded-md p-1.5 text-status-neutral hover:bg-canvas hover:text-navy" title="Edit"><Pencil size={14} /></button>
                <button onClick={() => confirm(`Delete the rule "${r.name}"?`) && tripRulesStore.remove(r.id)} className="rounded-md p-1.5 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical" title="Delete"><Trash2 size={14} /></button>
              </div>
            )}
            {(r.from_areas.length > 0 || r.to_areas.length > 0) && (
              <div className="w-full text-[11px] text-status-neutral">
                {r.from_areas.length > 0 && <>Must leave from: {r.from_areas.join(', ')}. </>}
                {r.to_areas.length > 0 && <>Must arrive in: {r.to_areas.join(', ')}.</>}
              </div>
            )}
          </div>
        ))}
      </div>
      {editing && <RuleModal branch={branch} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function RuleModal({ branch, rule, onClose }: { branch: BranchCode; rule: TripRule | null; onClose: () => void }) {
  const placeNames = useGeoPlaces().filter((p) => p.branch === branch).map((p) => p.place)
  const planPlaces = useLocations(branch)
  const options = [...new Set([...placeNames, ...planPlaces])].sort()
  const [f, setF] = useState({
    name: rule?.name ?? '', trip_type: (rule?.trip_type ?? 'knockoff') as TripType, from_place: rule?.from_place ?? 'Main Mine Gate',
    to_places: rule?.to_places ?? [], from_areas: (rule?.from_areas ?? []).join(', '), to_areas: (rule?.to_areas ?? []).join(', '),
    window_from: rule?.window_from ?? '06:00', window_to: rule?.window_to ?? '08:45', active: rule?.active ?? true, notes: rule?.notes ?? '',
  })
  const [err, setErr] = useState('')
  const set = (p: Partial<typeof f>) => { setF((x) => ({ ...x, ...p })); setErr('') }
  const toggleTo = (p: string) => set({ to_places: f.to_places.includes(p) ? f.to_places.filter((x) => x !== p) : [...f.to_places, p] })
  function save() {
    if (!f.from_place || f.to_places.length === 0) return setErr('Choose where the bus leaves from and at least one place it goes to.')
    const data = { ...f, name: f.name.trim() || `${TRIP_LABEL[f.trip_type]} ${f.window_from}–${f.window_to}`, from_areas: list(f.from_areas), to_areas: list(f.to_areas), branch }
    if (rule) tripRulesStore.update(rule.id, data); else tripRulesStore.add(data)
    onClose()
  }
  return (
    <Modal open onClose={onClose} title={rule ? 'Edit rule' : 'Add rule'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save rule</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs font-medium text-navy">Name</span><input className={inputCls} value={f.name} placeholder="e.g. Morning knock-off" onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Counts as</span><select className={inputCls} value={f.trip_type} onChange={(e) => set({ trip_type: e.target.value as TripType })}><option value="knockoff">Knock-off</option><option value="pickup">Pickup</option></select></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Leaves from</span><select className={inputCls} value={f.from_place} onChange={(e) => set({ from_place: e.target.value })}>{options.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
        <div className="sm:col-span-2">
          <span className="mb-1 block text-xs font-medium text-navy">Goes to (any of)</span>
          <div className="flex flex-wrap gap-1.5">{options.filter((p) => p !== f.from_place).map((p) => (
            <button key={p} onClick={() => toggleTo(p)} className={clsx('rounded-full px-2.5 py-1 text-xs font-medium', f.to_places.includes(p) ? 'bg-navy text-white' : 'border border-black/15 bg-white text-navy hover:bg-canvas')}>{p}</button>
          ))}</div>
        </div>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Departing from</span><input type="time" className={inputCls} value={f.window_from} onChange={(e) => set({ window_from: e.target.value })} /></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Until (not including)</span><input type="time" className={inputCls} value={f.window_to} onChange={(e) => set({ window_to: e.target.value })} /></label>
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs font-medium text-navy">Must leave from these zones <span className="font-normal text-status-neutral">(optional, comma-separated — e.g. the knock-off area)</span></span><textarea rows={2} className={inputCls} value={f.from_areas} onChange={(e) => set({ from_areas: e.target.value })} /></label>
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs font-medium text-navy">Must arrive in these zones <span className="font-normal text-status-neutral">(optional — e.g. the drop-off area for pickups)</span></span><textarea rows={2} className={inputCls} value={f.to_areas} onChange={(e) => set({ to_areas: e.target.value })} /></label>
        <label className="flex items-center gap-2 text-sm text-navy sm:col-span-2"><input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} className="accent-[#D16B21]" /> Rule is switched on</label>
      </div>
      {err && <div className="mt-3 rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{err}</div>}
    </Modal>
  )
}

// ── Places & zones ─────────────────────────────────────────────────────────
function Places({ branch, canEdit }: { branch: BranchCode; canEdit: boolean }) {
  const places = useGeoPlaces().filter((p) => p.branch === branch).sort((a, b) => a.place.localeCompare(b.place))
  const areas = useGeoAreas().filter((a) => a.branch === branch)
  const planPlaces = useLocations(branch)
  const unmapped = planPlaces.filter((p) => !places.some((g) => g.place === p))
  const [editing, setEditing] = useState<GeoPlace | 'new' | null>(null)
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <p className="text-sm text-status-neutral">Each place used in the plan, and the Geotab zone names that mean it. Names must match Geotab exactly.</p>
        {canEdit && <Button className="ml-auto" onClick={() => setEditing('new')}><Plus size={15} /> Add place</Button>}
      </div>
      {unmapped.length > 0 && (
        <div className="rounded-lg border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm text-[#8a6d10]">
          No Geotab zones yet for: <b>{unmapped.join(', ')}</b>. Trips to these places can't be checked until they're added.
        </div>
      )}
      <div className="card divide-y divide-black/5">
        {places.map((p) => (
          <div key={p.id} className="flex items-start gap-3 px-4 py-3">
            <MapPin size={15} className="mt-0.5 shrink-0 text-brand" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2"><span className="font-semibold text-navy">{p.place}</span><span className="rounded-full bg-canvas px-2 py-0.5 text-[10px] font-semibold uppercase text-status-neutral">{p.kind}</span></div>
              <div className="mt-1 flex flex-wrap gap-1">{p.zones.map((z) => <span key={z} className="rounded bg-canvas px-1.5 py-0.5 text-[11px] text-navy">{z}</span>)}</div>
              {p.notes && <div className="mt-1 text-[11px] text-status-neutral">{p.notes}</div>}
            </div>
            {canEdit && (
              <div className="flex gap-1">
                <button onClick={() => setEditing(p)} className="rounded-md p-1.5 text-status-neutral hover:bg-canvas hover:text-navy" title="Edit"><Pencil size={14} /></button>
                <button onClick={() => confirm(`Remove ${p.place}'s zones?`) && geoPlacesStore.remove(p.id)} className="rounded-md p-1.5 text-status-neutral hover:bg-status-critical/10 hover:text-status-critical" title="Remove"><Trash2 size={14} /></button>
              </div>
            )}
          </div>
        ))}
      </div>
      {areas.length > 0 && (
        <div className="text-xs text-status-neutral">
          <b className="text-navy">Surveyed areas</b> (checked before Geotab's own zones, so a small set-down area wins over the big zone it sits in):{' '}
          {areas.map((a) => a.name).join(' · ')}
        </div>
      )}
      {editing && <PlaceModal branch={branch} place={editing === 'new' ? null : editing} suggestions={unmapped} onClose={() => setEditing(null)} />}
    </div>
  )
}

function PlaceModal({ branch, place, suggestions, onClose }: { branch: BranchCode; place: GeoPlace | null; suggestions: string[]; onClose: () => void }) {
  const [f, setF] = useState({
    place: place?.place ?? suggestions[0] ?? '', kind: (place?.kind ?? 'residential') as PlaceKind, zones: (place?.zones ?? []).join('\n'),
    drop_off_zones: (place?.drop_off_zones ?? []).join('\n'), pick_up_zones: (place?.pick_up_zones ?? []).join('\n'), notes: place?.notes ?? '',
  })
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  function save() {
    if (!f.place.trim() || !list(f.zones).length) return
    const data = { branch, place: f.place.trim(), kind: f.kind, zones: list(f.zones), drop_off_zones: list(f.drop_off_zones), pick_up_zones: list(f.pick_up_zones), notes: f.notes.trim() }
    if (place) geoPlacesStore.update(place.id, data); else geoPlacesStore.add(data)
    onClose()
  }
  return (
    <Modal open onClose={onClose} title={place ? `Zones for ${place.place}` : 'Add place'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!f.place.trim() || !list(f.zones).length}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Place (as in the Daily Plan)</span><input className={inputCls} value={f.place} onChange={(e) => set({ place: e.target.value })} list="geo-place-suggest" /><datalist id="geo-place-suggest">{suggestions.map((s) => <option key={s} value={s} />)}</datalist></label>
        <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Kind</span><select className={inputCls} value={f.kind} onChange={(e) => set({ kind: e.target.value as PlaceKind })}><option value="residential">Residential (township)</option><option value="work">Place of work</option><option value="depot">Depot / workshop</option></select></label>
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs font-medium text-navy">Geotab zones that mean this place <span className="font-normal text-status-neutral">(one per line, exactly as named in Geotab)</span></span><textarea rows={4} className={inputCls} value={f.zones} onChange={(e) => set({ zones: e.target.value })} /></label>
        {f.kind === 'work' && <>
          <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Drop-off areas</span><textarea rows={3} className={inputCls} value={f.drop_off_zones} onChange={(e) => set({ drop_off_zones: e.target.value })} /></label>
          <label className="block"><span className="mb-1 block text-xs font-medium text-navy">Knock-off (collection) areas</span><textarea rows={3} className={inputCls} value={f.pick_up_zones} onChange={(e) => set({ pick_up_zones: e.target.value })} /></label>
        </>}
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs font-medium text-navy">Notes</span><input className={inputCls} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
      </div>
      {!place && suggestions.length > 0 && <p className="mt-2 flex items-center gap-1 text-[11px] text-status-neutral"><X size={11} /> Places in the plan with no zones yet: {suggestions.join(', ')}</p>}
    </Modal>
  )
}
