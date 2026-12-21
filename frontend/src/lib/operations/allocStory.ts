import ExcelJS from 'exceljs'
import type { Allocation, DailyPlanTrip, TripType } from './types'
import { DEFAULT_TO_LOCATION } from './types'
import { runsByPlan } from './logRuns'
import { siteHM, stopsLine, STATUS_META, type TripCheck } from '@/lib/geotab/store'
import { esc, type ReportInput } from '@/lib/reports/exporter'
import type { PdfTable } from '@/lib/reports/pdfDoc'

/**
 * The day's bus movements as a story: each planned trip with when it was meant
 * to leave, when Geotab saw it actually leave and arrive, whether that was on
 * time (within ±5 min), early or late, which bus ran it, and how it was logged.
 * Unplanned runs follow. One builder feeds the Excel, PDF, Word and email
 * exports, so they always tell the same story.
 */

export const ON_TIME_MIN = 5

export type Tone = 'good' | 'late' | 'early' | 'bad' | 'none'
export interface StoryRow {
  type: TripType
  planned: string // planned departure (HH:MM); '' for an unplanned run
  plannedBus: string
  bus: string // the bus that actually ran it ('' if nobody did)
  driver: string
  reg: string
  from: string
  to: string
  left: string // Geotab departure (HH:MM)
  arrived: string // Geotab arrival (HH:MM)
  timing: string // "On time" · "12 min late" · "8 min early" · "Not run" · "Unplanned"
  tone: Tone
  pax: number | null
  logged: string // "Team" · "Auto-logged" · "Not logged"
  geotab: string // the trip check's verdict
  story: string // one plain sentence of what happened
  notes: string
}
export interface StorySummary { planned: number; ran: number; onTime: number; early: number; late: number; notRun: number; waiting: number; unplanned: number; pax: number }

const canon = (s: string) => { const m = String(s || '').toUpperCase().match(/INZ\s*0*(\d+)/); return m ? `INZ${parseInt(m[1], 10)}` : String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '') }
const isAuto = (a?: Allocation) => a?.source === 'auto' || a?.source === 'auto_corrected'
const mins = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m }
/** Minutes after the planned time (negative = early), across midnight. */
export function minutesOff(planned: string, actual: string): number | null {
  if (!/^\d{1,2}:\d{2}/.test(planned) || !/^\d{1,2}:\d{2}/.test(actual)) return null
  let d = mins(actual) - mins(planned)
  if (d > 720) d -= 1440
  if (d < -720) d += 1440
  return d
}
export function timingOf(planned: string, actual: string): { label: string; tone: Tone; phrase: string } {
  const d = minutesOff(planned, actual)
  if (d === null) return { label: '', tone: 'none', phrase: '' }
  if (Math.abs(d) <= ON_TIME_MIN) return { label: 'On time', tone: 'good', phrase: `on time (planned ${planned})` }
  return d > 0
    ? { label: `${d} min late`, tone: 'late', phrase: `${d} min late (planned ${planned})` }
    : { label: `${-d} min early`, tone: 'early', phrase: `${-d} min early (planned ${planned})` }
}
const splitRoute = (location: string, type: TripType): [string, string] => {
  const parts = (location || '').split('→').map((s) => s.trim()).filter(Boolean)
  if (parts.length >= 2) return [parts[0], parts[1]]
  const one = parts[0] || ''
  return type === 'pickup' ? [one, DEFAULT_TO_LOCATION] : [DEFAULT_TO_LOCATION, one]
}

export function buildStory(opts: { plan: DailyPlanTrip[]; runs: Allocation[]; links: Record<string, string>; checks: TripCheck[] }): { rows: StoryRow[]; summary: StorySummary } {
  const { plan, runs, links, checks } = opts
  const planIds = new Set(plan.map((t) => t.id))
  const actualByPlan = runsByPlan(runs, links, planIds)
  const usedRuns = new Set([...actualByPlan.values()].map((a) => a.id))
  const planCheck = new Map(checks.filter((c) => c.kind === 'plan').map((c) => [c.plan_trip_id, c]))
  const runCheck = new Map(checks.filter((c) => c.kind === 'logged').map((c) => [c.allocation_id, c]))

  const rows: StoryRow[] = []
  const paxPhrase = (a?: Allocation) => a?.passengers == null ? '' : `${a.passengers} passengers${a.source === 'auto' ? ' (seat count, not counted)' : ''}`
  const logPhrase = (a?: Allocation) => !a ? 'not logged yet' : isAuto(a) ? 'auto-logged from Geotab' : 'logged by the team'
  const sentence = (...xs: string[]) => xs.filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase()) + '.'

  for (const t of plan) {
    const a = actualByPlan.get(t.id)
    const c = planCheck.get(t.id)
    const rc = a ? runCheck.get(a.id) : undefined
    const det = rc?.detected ?? c?.detected ?? null
    const left = a?.moved_time || (det ? siteHM(det.depart) : '')
    const arrived = det ? siteHM(det.arrive) : ''
    const bus = a?.fleet_no || (det ? det.fleet : '')
    const [from, to] = a ? splitRoute(a.location, t.trip_type) : [t.from_location, t.to_location]
    const status = (rc ?? c)?.status
    // No Geotab time: a team-logged time still says something.
    const typed = !left && a && !isAuto(a) ? a.departure_time : ''
    const tm = timingOf(t.departure_time, left || typed)
    const ran = !!a || !!det

    let timing = tm.label, tone = tm.tone, story: string
    if (status === 'same_trip') {
      timing = 'Same trip'; tone = 'none'
      story = `Planned twice: ${c?.note || 'the same trip as another planned one'}. Not counted.`
    } else if (!ran) {
      timing = status === 'not_run' ? 'Not run' : status === 'other_bus' ? 'Other bus' : 'Not yet'
      tone = status === 'not_run' ? 'bad' : 'none'
      story = status === 'not_run' ? `Planned for ${t.fleet_no} at ${t.departure_time}, but Geotab saw no departure — not run.`
        : status === 'no_tracker' ? `Planned for ${t.fleet_no} at ${t.departure_time}; not logged, and the bus sent no GPS.`
          : status === 'other_bus' ? `Planned for ${t.fleet_no} at ${t.departure_time}; ${c?.note || 'another bus ran it'}.`
            : `Planned for ${t.fleet_no} at ${t.departure_time}; not logged yet.`
    } else {
      const who = bus && canon(bus) !== canon(t.fleet_no) ? `${bus} ran it in place of ${t.fleet_no}` : `${bus || t.fleet_no} ran it`
      const move = det ? `left ${det.from} at ${siteHM(det.depart)}, ${stopsLine(det)}reached ${det.to} at ${siteHM(det.arrive)}` : typed ? `logged as leaving at ${typed}` : ''
      story = sentence(`${who}${move ? `: ${move}` : ''}${tm.phrase ? `, ${tm.phrase}${typed ? ' by the logged time' : ''}` : ''}`, paxPhrase(a), logPhrase(a))
      if (typed && timing) timing += ' (logged)'
    }
    rows.push({
      type: t.trip_type, planned: t.departure_time, plannedBus: t.fleet_no, bus: ran ? bus || t.fleet_no : '',
      driver: a?.driver_name || t.driver_name || '', reg: a?.reg_no || t.reg_no || '', from, to, left, arrived, timing, tone,
      pax: a?.passengers ?? null, logged: a ? (isAuto(a) ? 'Auto-logged' : 'Team') : 'Not logged',
      geotab: status ? STATUS_META[status]?.label ?? status : '', story, notes: a && !isAuto(a) ? a.notes || '' : '',
    })
  }

  // Runs nobody planned.
  for (const a of runs) {
    if (usedRuns.has(a.id)) continue
    const rc = runCheck.get(a.id)
    const det = rc?.detected ?? null
    const left = a.moved_time || (det ? siteHM(det.depart) : (isAuto(a) ? a.departure_time : ''))
    const [from, to] = splitRoute(a.location, a.trip_type)
    const move = det ? `left ${det.from} at ${siteHM(det.depart)}, ${stopsLine(det)}reached ${det.to} at ${siteHM(det.arrive)}` : `left ${from} at ${left || a.departure_time}`
    rows.push({
      type: a.trip_type, planned: '', plannedBus: '', bus: a.fleet_no, driver: a.driver_name || '', reg: a.reg_no || '', from, to,
      left: left || '', arrived: det ? siteHM(det.arrive) : '', timing: 'Unplanned', tone: 'none', pax: a.passengers ?? null,
      logged: isAuto(a) ? 'Auto-logged' : 'Team', geotab: rc ? STATUS_META[rc.status]?.label ?? rc.status : '',
      story: sentence(`Not planned. ${a.fleet_no} ${move}`, paxPhrase(a), logPhrase(a)), notes: isAuto(a) ? '' : a.notes || '',
    })
  }

  // Runs Geotab saw that nobody planned or logged.
  for (const c of checks) {
    if (c.kind !== 'geotab' || c.status !== 'unplanned_run' || !c.detected) continue
    if (runs.some((a) => canon(a.fleet_no) === canon(c.fleet_no) && (a.departure_time === c.planned_time || a.moved_time === c.planned_time))) continue
    const d = c.detected
    rows.push({
      type: (c.trip_type || 'pickup') as TripType, planned: '', plannedBus: '', bus: d.fleet, driver: '', reg: '', from: d.from, to: d.to,
      left: siteHM(d.depart), arrived: siteHM(d.arrive), timing: 'Unplanned', tone: 'none', pax: null, logged: 'Not logged',
      geotab: STATUS_META.unplanned_run.label, story: `Not planned or logged. Geotab saw ${d.fleet} leave ${d.from} at ${siteHM(d.depart)} and reach ${d.to} at ${siteHM(d.arrive)}.`, notes: '',
    })
  }

  rows.sort((x, y) => (x.planned || x.left).localeCompare(y.planned || y.left) || x.bus.localeCompare(y.bus))
  const real = rows.filter((r) => r.timing !== 'Same trip') // a trip planned twice counts once
  const p = real.filter((r) => r.planned)
  const summary: StorySummary = {
    planned: p.length,
    ran: p.filter((r) => r.bus).length,
    onTime: p.filter((r) => r.tone === 'good').length,
    early: p.filter((r) => r.tone === 'early').length,
    late: p.filter((r) => r.tone === 'late').length,
    notRun: p.filter((r) => r.timing === 'Not run').length,
    waiting: p.filter((r) => !r.bus && r.timing !== 'Not run').length,
    unplanned: real.length - p.length,
    pax: real.reduce((s, r) => s + (r.pax ?? 0), 0),
  }
  return { rows, summary }
}

export const summaryLine = (s: StorySummary) =>
  `${s.planned} planned · ${s.ran} ran · ${s.onTime} on time · ${s.early} early · ${s.late} late · ${s.notRun} not run${s.waiting ? ` · ${s.waiting} not yet logged` : ''} · ${s.unplanned} unplanned · ${s.pax} passengers`

const TYPE_LABEL: Record<TripType, string> = { pickup: 'Pickup', knockoff: 'Knock-off' }
const ranBy = (r: StoryRow) => r.bus && r.plannedBus && canon(r.bus) !== canon(r.plannedBus) ? `${r.bus} (swap)` : r.bus || '—'

// ── PDF (A4 landscape) ───────────────────────────────────────────────────────
const RGB: Record<Tone, [number, number, number] | undefined> = { good: [46, 125, 79], late: [138, 109, 16], early: [209, 107, 33], bad: [179, 38, 30], none: undefined }
export function storyPdf(date: string, branchLabel: string, rows: StoryRow[], s: StorySummary) {
  const head = ['Planned', 'Planned bus', 'Ran by', 'Driver', 'From', 'To', 'Left (GPS)', 'Arrived', 'Timing', 'Pax', 'Logged', 'What happened']
  const tableOf = (type: TripType, breakBefore: boolean): PdfTable => {
    const rs = rows.filter((r) => r.type === type)
    return {
      heading: `${type === 'pickup' ? 'Pickups' : 'Knock-offs'} (${rs.length})`, head, breakBefore,
      rows: rs.map((r) => [r.planned || '—', r.plannedBus || '—', ranBy(r), r.driver || '—', r.from || '—', r.to || '—', r.left || '—', r.arrived || '—', r.timing || '—', r.pax ?? '—', r.logged, r.story]),
      cellColors: Object.fromEntries(rs.flatMap((r, i) => RGB[r.tone] ? [[`${i}:8`, RGB[r.tone]!]] : [])),
      columnStyles: { 0: { cellWidth: 36 }, 1: { cellWidth: 42 }, 2: { cellWidth: 48 }, 3: { cellWidth: 58 }, 4: { cellWidth: 62 }, 5: { cellWidth: 62 }, 6: { cellWidth: 34 }, 7: { cellWidth: 36 }, 8: { cellWidth: 50, fontStyle: 'bold' }, 9: { cellWidth: 24, halign: 'right' }, 10: { cellWidth: 44 } },
    }
  }
  return {
    title: `How the buses moved — ${branchLabel}`,
    subtitle: `${date} · ${summaryLine(s)} · on time = within ${ON_TIME_MIN} min of the planned time`,
    tables: [tableOf('pickup', false), tableOf('knockoff', true)],
    landscape: true, dense: true,
    filename: `Bus Allocation - ${branchLabel} - ${date}.pdf`,
  }
}

// ── Word (landscape) ─────────────────────────────────────────────────────────
const HEX: Record<Tone, string> = { good: '#2E7D4F', late: '#8A6D10', early: '#D16B21', bad: '#B3261E', none: '#0F1B33' }
export function storyReport(date: string, branchLabel: string, rows: StoryRow[], s: StorySummary): ReportInput {
  const head = '<tr><th class="nw">Planned</th><th class="nw">Planned bus</th><th class="nw">Ran by</th><th>Driver</th><th class="pl">From</th><th class="pl">To</th><th class="nw">Left (GPS)</th><th class="nw">Arrived</th><th class="nw">Timing</th><th class="num">Pax</th><th class="nw">Logged</th><th class="st">What happened</th></tr>'
  const group = (type: TripType) => {
    const rs = rows.filter((r) => r.type === type)
    const body = rs.map((r) => `<tr><td class="nw">${esc(r.planned || '—')}</td><td class="nw">${esc(r.plannedBus || '—')}</td><td class="nw">${esc(ranBy(r))}</td><td>${esc(r.driver || '—')}</td><td>${esc(r.from)}</td><td>${esc(r.to)}</td><td class="nw">${esc(r.left || '—')}</td><td class="nw">${esc(r.arrived || '—')}</td><td class="nw" style="color:${HEX[r.tone]};font-weight:bold">${esc(r.timing || '—')}</td><td class="num">${r.pax ?? '—'}</td><td class="nw">${esc(r.logged)}</td><td>${esc(r.story)}</td></tr>`).join('')
    const pax = rs.reduce((n, r) => n + (r.pax ?? 0), 0)
    return `<h2>${type === 'pickup' ? 'Pickups' : 'Knock-offs'} — ${rs.length}</h2><table><thead>${head}</thead><tbody>${body || '<tr><td colspan="12" style="text-align:center;color:#6B7280">None</td></tr>'}${rs.length ? `<tr class="tot"><td colspan="9">Passengers</td><td class="num">${pax}</td><td colspan="2"></td></tr>` : ''}</tbody></table>`
  }
  return {
    title: `How the buses moved — ${branchLabel}`,
    subtitle: `${date} · ${summaryLine(s)} · on time = within ${ON_TIME_MIN} min of the planned time`,
    body: group('pickup') + group('knockoff'),
    // Short columns stay on one line; places get room; the story takes the rest.
    css: 'td.nw,th.nw{white-space:nowrap;}th.pl{width:11%;}th.st{width:34%;}table{font-size:10px;}th,td{padding:4px 6px;}',
    landscape: true,
    filenameBase: `Bus Allocation - ${branchLabel} - ${date}`,
  }
}

// ── Excel (styled, landscape print) ──────────────────────────────────────────
const NAVY = 'FF0F1B33', WHITE = 'FFFFFFFF', HEAD_BG = 'FFEDF1F7', ZEBRA = 'FFF7F9FC', LINE = 'FFD8DEE9', MUTED = 'FF6B7280'
const TONE_XL: Record<Tone, { color: string; bg?: string }> = {
  good: { color: 'FF2E7D4F', bg: 'FFE8F3EC' }, late: { color: 'FF8A6D10', bg: 'FFFAF3DC' }, early: { color: 'FFD16B21', bg: 'FFFDEFE4' },
  bad: { color: 'FFB3261E', bg: 'FFFBEAE9' }, none: { color: MUTED },
}
const thin = { style: 'thin' as const, color: { argb: LINE } }
const BOX = { top: thin, left: thin, bottom: thin, right: thin }

export function buildStoryWorkbook(date: string, branchLabel: string, rows: StoryRow[], s: StorySummary): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'INZU Workstation'
  const ws = wb.addWorksheet('How buses moved', {
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
    views: [{ state: 'frozen', ySplit: 4 }],
  })
  const cols: { h: string; w: number; key: keyof StoryRow | 'typeL' | 'ranBy' }[] = [
    { h: 'Type', w: 10, key: 'typeL' }, { h: 'Planned time', w: 9, key: 'planned' }, { h: 'Planned bus', w: 11, key: 'plannedBus' },
    { h: 'Ran by', w: 13, key: 'ranBy' }, { h: 'Driver', w: 18, key: 'driver' }, { h: 'Reg No', w: 11, key: 'reg' },
    { h: 'From', w: 20, key: 'from' }, { h: 'To', w: 20, key: 'to' }, { h: 'Left (Geotab)', w: 10, key: 'left' },
    { h: 'Arrived (Geotab)', w: 10, key: 'arrived' }, { h: 'Timing', w: 13, key: 'timing' }, { h: 'Passengers', w: 10, key: 'pax' },
    { h: 'Logged', w: 12, key: 'logged' }, { h: 'Geotab check', w: 16, key: 'geotab' }, { h: 'What happened', w: 70, key: 'story' }, { h: 'Notes', w: 24, key: 'notes' },
  ]
  ws.columns = cols.map((c) => ({ width: c.w }))
  const last = cols.length

  ws.mergeCells(1, 1, 1, last)
  const t = ws.getCell(1, 1)
  t.value = `How the buses moved — ${branchLabel} — ${date}`
  t.font = { bold: true, size: 14, color: { argb: WHITE } }; t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
  t.alignment = { vertical: 'middle', indent: 1 }; ws.getRow(1).height = 26
  ws.mergeCells(2, 1, 2, last)
  const sub = ws.getCell(2, 1)
  sub.value = `${summaryLine(s)}. On time = left within ${ON_TIME_MIN} min either side of the planned time; times are from Geotab.`
  sub.font = { size: 10, color: { argb: MUTED } }; sub.alignment = { vertical: 'middle', indent: 1, wrapText: true }; ws.getRow(2).height = 20

  const hr = ws.getRow(4)
  cols.forEach((c, i) => {
    const cell = hr.getCell(i + 1)
    cell.value = c.h; cell.font = { bold: true, color: { argb: NAVY } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD_BG } }; cell.border = BOX
    cell.alignment = { vertical: 'middle', wrapText: true }
  })
  hr.height = 30

  rows.forEach((r, i) => {
    const row = ws.getRow(5 + i)
    const vals: Record<string, unknown> = { ...r, typeL: TYPE_LABEL[r.type], ranBy: ranBy(r) === '—' ? '' : ranBy(r) }
    cols.forEach((c, j) => {
      const cell = row.getCell(j + 1)
      const v = vals[c.key]
      cell.value = v === null || v === undefined ? '' : (v as string | number)
      cell.border = BOX
      cell.alignment = { vertical: 'top', wrapText: c.key === 'story' || c.key === 'notes', horizontal: c.key === 'pax' ? 'right' : undefined }
      if (i % 2) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } }
    })
    const tc = row.getCell(cols.findIndex((c) => c.key === 'timing') + 1)
    const st = TONE_XL[r.tone]
    tc.font = { bold: r.tone !== 'none', color: { argb: st.color } }
    if (st.bg) tc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.bg } }
  })
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: last } }
  return wb
}

export async function exportStoryExcel(date: string, branchLabel: string, rows: StoryRow[], s: StorySummary) {
  const wb = buildStoryWorkbook(date, branchLabel, rows, s)
  const buf = await wb.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a')
  a.href = url; a.download = `INZU_Bus_Allocation_${branchLabel}_${date}.xlsx`; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
