/**
 * Shared building blocks for the Operations pages (Bus Allocation, Daily Plan,
 * Weekly Plan, Master Plan), so they look and work the same way:
 *  - date / period navigation with arrows
 *  - summary tiles that double as filters
 *  - one search box, segmented switches and filter chips with counts
 *  - a "Needs attention" strip that puts problems first
 *  - a progress bar
 *  - exports behind one menu
 *  - time-of-day grouping
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, Clock, Download, Moon, Search, Sun, Sunrise, X } from 'lucide-react'
import Button from '@/components/ui/Button'

// ── Time ────────────────────────────────────────────────────────────────────
/** The site's calendar day (local time, not UTC — UTC is still "yesterday" until 02:00 CAT). */
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export const shiftDate = (iso: string, days: number) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10) }
export const toMin = (hm: string) => { const [h, m] = (hm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0) }
export const prettyDate = (s: string) => { const d = new Date(`${s}T00:00:00`); return isNaN(d.getTime()) ? s : d.toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' }) }

export const PERIODS = [
  { key: 'morning', label: 'Morning', hint: 'before 12:00', icon: Sunrise },
  { key: 'afternoon', label: 'Afternoon', hint: '12:00 – 17:00', icon: Sun },
  { key: 'evening', label: 'Evening & night', hint: 'after 17:00', icon: Moon },
  { key: 'none', label: 'No time set', hint: '', icon: Clock },
] as const
export type PeriodKey = typeof PERIODS[number]['key']
export const periodOf = (hm: string): PeriodKey => (!hm ? 'none' : toMin(hm) < 12 * 60 ? 'morning' : toMin(hm) < 17 * 60 ? 'afternoon' : 'evening')
export const periodMeta = (k: PeriodKey) => PERIODS.find((p) => p.key === k)!

/** A heading for a time-of-day group (cards) — icon, label, hint and count. */
export function PeriodHeading({ period, count, noun = 'trip' }: { period: PeriodKey; count: number; noun?: string }) {
  const p = periodMeta(period)
  return (
    <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-navy">
      <p.icon size={15} className="text-status-neutral" /> {p.label}
      <span className="text-xs font-normal text-status-neutral">· {p.hint ? `${p.hint} · ` : ''}{count} {noun}{count === 1 ? '' : 's'}</span>
    </h3>
  )
}
/** The same, as a full-width row inside a table. */
export function PeriodRow({ period, count, colSpan, noun = 'trip' }: { period: PeriodKey; count: number; colSpan: number; noun?: string }) {
  const p = periodMeta(period)
  return (
    <tr className="bg-canvas/70">
      <td colSpan={colSpan} className="px-4 py-1.5 text-xs font-semibold text-navy">
        <span className="inline-flex items-center gap-1.5"><p.icon size={13} className="text-status-neutral" /> {p.label}</span>
        <span className="font-normal text-status-neutral"> · {p.hint ? `${p.hint} · ` : ''}{count} {noun}{count === 1 ? '' : 's'}</span>
      </td>
    </tr>
  )
}

// ── Navigation ──────────────────────────────────────────────────────────────
/** ‹ date › with quick jumps (Today, Tomorrow…). */
export function DayNav({ date, onChange, shortcuts = [{ label: 'Today', date: localToday() }] }: { date: string; onChange: (d: string) => void; shortcuts?: { label: string; date: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex items-stretch overflow-hidden rounded-lg border border-black/15 bg-white">
        <button onClick={() => onChange(shiftDate(date, -1))} className="px-2 text-navy hover:bg-canvas" title="Previous day"><ChevronLeft size={16} /></button>
        <input type="date" value={date} onChange={(e) => e.target.value && onChange(e.target.value)} className="border-x border-black/10 px-2 py-2 text-sm text-navy outline-none" />
        <button onClick={() => onChange(shiftDate(date, 1))} className="px-2 text-navy hover:bg-canvas" title="Next day"><ChevronRight size={16} /></button>
      </div>
      {shortcuts.map((s) => (
        <button key={s.label} onClick={() => onChange(s.date)}
          className={clsx('rounded-full px-2.5 py-1 text-xs font-medium', date === s.date ? 'bg-navy text-white' : 'border border-black/15 bg-white text-navy hover:bg-canvas')}>{s.label}</button>
      ))}
    </div>
  )
}

/** A two- or three-way switch (types, views). */
export function Segmented<T extends string>({ options, value, onChange, size = 'sm' }: { options: readonly (readonly [T, ReactNode])[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'xs' }) {
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-black/15">
      {options.map(([k, l], i) => (
        <button key={k} onClick={() => onChange(k)}
          className={clsx(size === 'sm' ? 'px-3 py-2 text-xs' : 'px-2.5 py-1.5 text-xs', 'font-semibold', i > 0 && 'border-l border-black/10',
            value === k ? 'bg-navy text-white' : 'bg-white text-navy hover:bg-canvas')}>{l}</button>
      ))}
    </div>
  )
}

// ── Summary ─────────────────────────────────────────────────────────────────
export type Tone = 'neutral' | 'good' | 'warning' | 'critical'
const TILE: Record<Tone, [string, string]> = {
  neutral: ['border-black/10 bg-white', 'text-navy'],
  good: ['border-status-good/30 bg-status-good/5', 'text-status-good'],
  warning: ['border-status-warning/40 bg-status-warning/10', 'text-[#8a6d10]'],
  critical: ['border-status-critical/30 bg-status-critical/5', 'text-status-critical'],
}
/** A summary figure. Give it onClick to make it a filter; `active` outlines it. */
export function StatTile({ label, value, tone = 'neutral', active, onClick, title, sub }: { label: string; value: ReactNode; tone?: Tone; active?: boolean; onClick?: () => void; title?: string; sub?: ReactNode }) {
  const [box, text] = TILE[tone]
  const cls = clsx('rounded-xl border px-3 py-2 text-left transition', box, active && 'ring-2 ring-navy', onClick && 'hover:border-navy/40')
  const body = <><div className={clsx('text-lg font-bold leading-none', text)}>{value}</div><div className="mt-0.5 text-[11px] text-status-neutral">{label}</div>{sub != null && <div className="mt-0.5 truncate text-[10px] text-status-neutral/80">{sub}</div>}</>
  return onClick ? <button onClick={onClick} className={cls} title={title}>{body}</button> : <div className={cls} title={title}>{body}</div>
}

/** A stacked bar with a caption; each segment is a share of `total`. */
export function ProgressBar({ total, segments, caption }: { total: number; segments: { n: number; cls: string; label: string }[]; caption: ReactNode }) {
  const pct = (n: number) => `${total ? Math.min(100, (n / total) * 100) : 0}%`
  return (
    <div>
      <div className="flex h-2 overflow-hidden rounded-full bg-black/[0.06]">
        {segments.map((s) => <div key={s.label} className={s.cls} style={{ width: pct(s.n) }} title={`${s.n} ${s.label}`} />)}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-status-neutral">
        {caption}
        {segments.filter((s) => s.n > 0).map((s) => (
          <span key={s.label} className="inline-flex items-center gap-1"><i className={clsx('h-2 w-2 rounded-full', s.cls)} /> {s.n} {s.label}</span>
        ))}
      </div>
    </div>
  )
}

// ── Finding things ──────────────────────────────────────────────────────────
export function SearchBox({ value, onChange, placeholder, className }: { value: string; onChange: (v: string) => void; placeholder: string; className?: string }) {
  return (
    <div className={clsx('relative min-w-[200px] flex-1', className)}>
      <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-status-neutral" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        className="w-full rounded-lg border border-black/15 bg-white py-2 pl-8 pr-8 text-sm text-navy outline-none focus:border-brand" />
      {value && <button onClick={() => onChange('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-status-neutral hover:text-navy" title="Clear search"><X size={14} /></button>}
    </div>
  )
}

/** Filter chips with counts. `attention` chips turn amber when they have anything in them. */
export function FilterChips<T extends string>({ chips, value, onChange, clear }: {
  chips: { key: T; label: string; count: number; attention?: boolean }[]; value: T; onChange: (v: T) => void; clear?: { label: string; onClick: () => void } | null
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.map((c) => {
        const on = value === c.key
        return (
          <button key={c.key} onClick={() => onChange(c.key)}
            className={clsx('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium',
              on ? 'bg-navy text-white' : c.attention && c.count > 0 ? 'border border-status-warning/50 bg-status-warning/10 text-[#8a6d10]' : 'border border-black/15 bg-white text-navy hover:bg-canvas')}>
            {c.attention && <AlertTriangle size={11} />}{c.label} · {c.count}
          </button>
        )
      })}
      {clear && <button onClick={clear.onClick} className="ml-1 text-xs font-medium text-brand hover:underline">{clear.label}</button>}
    </div>
  )
}

/** Problems first: an amber box with a title, a one-line explanation and its contents. */
export function AttentionStrip({ count, hint, action, children }: { count: number; hint: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-status-warning/40 bg-status-warning/[0.06] p-3">
      <div className={clsx('flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm font-semibold text-[#8a6d10]', children && 'mb-2')}>
        <span className="inline-flex items-center gap-1.5 self-center whitespace-nowrap"><AlertTriangle size={15} /> Needs attention · {count}</span>
        <span className="text-xs font-normal">{hint}</span>
        {action && <span className="ml-auto self-center">{action}</span>}
      </div>
      {children}
    </div>
  )
}

/** A small amber tag naming a problem on a row or card. */
export function IssueTag({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-status-warning/20 px-2 py-0.5 text-[11px] font-semibold text-[#8a6d10]"><AlertTriangle size={10} /> {children}</span>
}

// ── Exports ─────────────────────────────────────────────────────────────────
/** Excel / PDF / Word / Email… behind one button. */
export function ExportMenu({ items, disabled, label = 'Export' }: { items: { label: string; icon: ReactNode; onClick: () => void }[]; disabled?: boolean; label?: string }) {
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
      <Button variant="secondary" onClick={() => setOpen((o) => !o)} disabled={disabled}><Download size={15} /> {label} <ChevronDown size={14} className={clsx('transition', open && 'rotate-180')} /></Button>
      {open && (
        <div className="absolute left-0 z-30 mt-1 w-48 overflow-hidden rounded-lg border border-black/10 bg-white py-1 shadow-lg sm:left-auto sm:right-0">
          {items.map((it) => (
            <button key={it.label} onClick={() => { setOpen(false); it.onClick() }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-navy hover:bg-canvas">{it.icon} {it.label}</button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Pick several values from a list (e.g. several buses) ──────────────────
export function MultiSelect({ options, value, onChange, allLabel, noun, className }: {
  options: string[]; value: string[]; onChange: (v: string[]) => void; allLabel: string; noun: [string, string]; className?: string
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const sel = new Set(value)
  const label = value.length === 0 ? allLabel : value.length <= 2 ? value.join(', ') : `${value.length} ${noun[1]}`
  const list = options.filter((o) => !q.trim() || o.toLowerCase().includes(q.trim().toLowerCase()))
  const toggle = (o: string) => onChange(sel.has(o) ? value.filter((x) => x !== o) : [...value, o])
  return (
    <div ref={ref} className={clsx('relative', className)}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-label={`Filter by ${noun[0]}`}
        className={clsx('flex w-full items-center gap-1.5 rounded-lg border px-3 py-2 text-left text-sm outline-none', value.length ? 'border-navy bg-navy/5 font-medium text-navy' : 'border-black/15 bg-white text-navy')}>
        <span className="flex-1 truncate">{label}</span>
        <ChevronDown size={14} className={clsx('shrink-0 text-status-neutral transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute left-0 z-30 mt-1 w-56 rounded-lg border border-black/10 bg-white p-2 shadow-lg">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find a ${noun[0]}…`}
            className="mb-1.5 w-full rounded-md border border-black/15 px-2 py-1.5 text-sm outline-none focus:border-brand" />
          <div className="mb-1 flex items-center justify-between px-1 text-[11px]">
            <button type="button" onClick={() => onChange([...new Set([...value, ...list])])} className="font-medium text-brand hover:underline">Select {q ? 'shown' : 'all'}</button>
            {value.length > 0 && <button type="button" onClick={() => onChange([])} className="font-medium text-status-neutral hover:text-navy">Clear ({value.length})</button>}
          </div>
          <div className="max-h-56 overflow-y-auto">
            {list.map((o) => (
              <label key={o} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm text-navy hover:bg-canvas">
                <input type="checkbox" checked={sel.has(o)} onChange={() => toggle(o)} className="accent-[rgb(var(--brand-rgb))]" /> {o}
              </label>
            ))}
            {list.length === 0 && <p className="px-1.5 py-2 text-xs text-status-neutral">No match.</p>}
          </div>
        </div>
      )}
    </div>
  )
}
