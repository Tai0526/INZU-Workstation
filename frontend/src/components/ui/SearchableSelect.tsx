import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown, Search, X, Check } from 'lucide-react'
import clsx from 'clsx'

export interface SSOption { value: string; label: string; sub?: string }

/**
 * A type-to-filter dropdown. Looks like a normal select but you can start typing
 * (e.g. "GIB") to narrow a long list of drivers / vehicles instead of scrolling.
 */
/** Focus the next fillable control after `root` — so picking a value jumps you on. */
function focusNextAfter(root: HTMLElement | null) {
  if (!root) return
  setTimeout(() => {
    const all = Array.from(document.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([readonly]), select, textarea, button'))
      .filter((el) => !el.hasAttribute('disabled') && el.tabIndex !== -1 && el.offsetParent !== null)
    const start = all.findIndex((el) => root.contains(el)) // the trigger button
    if (start === -1) return
    for (let i = start + 1; i < all.length; i++) { if (!root.contains(all[i])) { all[i].focus(); return } }
  }, 0)
}

export default function SearchableSelect({
  value, onChange, options, placeholder = 'Select…', className, disabled, allowClear = true, emptyText = 'No matches', advanceOnSelect = false, floating = false,
}: {
  value: string
  onChange: (v: string) => void
  options: SSOption[]
  placeholder?: string
  className?: string
  disabled?: boolean
  allowClear?: boolean
  emptyText?: string
  /** After picking an option, move focus to the next field (smooth mobile entry). */
  advanceOnSelect?: boolean
  /** Float the list over the page (for cramped table cells inside a scrolling box, where it would be cut off). */
  floating?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0) // highlighted option, for arrow keys + Enter
  const [pos, setPos] = useState<CSSProperties>({})
  const ref = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onDocDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [open])

  // Floating list: placed under (or above, near the bottom) the field; closes if the page scrolls.
  function openList(initial = '') {
    if (disabled) return
    setQ(initial); setHi(0)
    if (floating && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      const width = Math.max(r.width, 240)
      const left = Math.min(r.left, window.innerWidth - width - 8)
      const up = window.innerHeight - r.bottom < 280 && r.top > 280
      setPos(up ? { position: 'fixed', left, width, bottom: window.innerHeight - r.top + 4 } : { position: 'fixed', left, width, top: r.bottom + 4 })
    }
    setOpen(true)
  }
  useEffect(() => {
    if (!open || !floating) return
    const close = (e: Event) => { if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return; setOpen(false) }
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close)
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close) }
  }, [open, floating])
  function pick(v: string) { onChange(v); setOpen(false); if (advanceOnSelect) focusNextAfter(ref.current); else btnRef.current?.focus() }

  const selected = options.find((o) => o.value === value)
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return options
    return options.filter((o) => o.label.toLowerCase().includes(t) || (o.sub ?? '').toLowerCase().includes(t))
  }, [q, options])

  return (
    <div ref={ref} className="relative">
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={() => { if (open) setOpen(false); else openList() }}
        // Typing on the closed field opens it with what was typed, so "22" finds INZ 226 straight away.
        onKeyDown={(e) => {
          if (open || disabled) return
          if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openList(e.key) }
          else if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); openList() }
        }}
        className={clsx(className, 'flex items-center justify-between gap-2 text-left', disabled && 'opacity-60')}
      >
        <span className={clsx('truncate', !selected && 'text-status-neutral')}>{selected ? selected.label : (value || placeholder)}</span>
        <span className="flex shrink-0 items-center gap-1">
          {allowClear && value && !disabled && (
            <X size={14} className="text-status-neutral hover:text-status-critical" onClick={(e) => { e.stopPropagation(); onChange('') }} />
          )}
          <ChevronDown size={14} className="text-status-neutral" />
        </span>
      </button>

      {open && (
        <div style={floating ? pos : undefined} className={clsx('z-50 overflow-hidden rounded-lg border border-black/15 bg-white shadow-cardhover', !floating && 'absolute left-0 right-0 mt-1')}>
          <div className="relative border-b border-black/5 p-1.5">
            <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-status-neutral" />
            <input
              autoFocus
              value={q}
              onChange={(e) => { setQ(e.target.value); setHi(0) }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, filtered.length - 1)) }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
                else if (e.key === 'Enter') { e.preventDefault(); if (filtered[hi]) pick(filtered[hi].value) }
                else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btnRef.current?.focus() }
              }}
              placeholder="Type to search…"
              className="w-full rounded-md border border-black/10 bg-white py-1.5 pl-7 pr-2 text-sm text-navy outline-none focus:border-brand"
            />
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {filtered.map((o, i) => (
              <button
                key={o.value}
                type="button"
                onMouseEnter={() => setHi(i)}
                onClick={() => pick(o.value)}
                className={clsx('flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm', i === hi ? 'bg-canvas' : 'hover:bg-canvas', o.value === value && 'font-medium text-brand')}
              >
                <span className="truncate text-navy">{o.label}</span>
                {o.sub && <span className="ml-auto shrink-0 text-xs text-status-neutral">{o.sub}</span>}
              </button>
            ))}
            {filtered.length === 0 && <div className="px-3 py-4 text-center text-xs text-status-neutral">{emptyText}</div>}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Multi-pick variant — same type-to-filter dropdown, but you can choose several
 * (shown as removable chips). Used e.g. when a refuel covered more than one route.
 */
export function SearchableMultiSelect({
  values, onChange, options, placeholder = 'Select…', className, emptyText = 'No matches',
}: {
  values: string[]
  onChange: (v: string[]) => void
  options: SSOption[]
  placeholder?: string
  className?: string
  emptyText?: string
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDocDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [open])

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return options
    return options.filter((o) => o.label.toLowerCase().includes(t) || (o.sub ?? '').toLowerCase().includes(t))
  }, [q, options])
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v
  const toggle = (v: string) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v])

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => { setQ(''); setOpen((o) => !o) }} className={clsx(className, 'flex min-h-[38px] flex-wrap items-center gap-1 text-left')}>
        {values.length === 0 && <span className="text-status-neutral">{placeholder}</span>}
        {values.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded bg-brand-tint/60 px-1.5 py-0.5 text-xs text-navy">
            {labelOf(v)}
            <X size={11} className="hover:text-status-critical" onClick={(e) => { e.stopPropagation(); toggle(v) }} />
          </span>
        ))}
        <ChevronDown size={14} className="ml-auto shrink-0 text-status-neutral" />
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1 overflow-hidden rounded-lg border border-black/15 bg-white shadow-cardhover">
          <div className="relative border-b border-black/5 p-1.5">
            <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-status-neutral" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type to search…" className="w-full rounded-md border border-black/10 bg-white py-1.5 pl-7 pr-2 text-sm text-navy outline-none focus:border-brand" />
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {filtered.map((o) => {
              const on = values.includes(o.value)
              return (
                <button key={o.value} type="button" onClick={() => toggle(o.value)} className={clsx('flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-canvas', on && 'bg-brand-tint/40')}>
                  <span className={clsx('flex h-4 w-4 shrink-0 items-center justify-center rounded border', on ? 'border-brand bg-brand text-white' : 'border-black/25')}>{on && <Check size={11} />}</span>
                  <span className="truncate text-navy">{o.label}</span>
                  {o.sub && <span className="ml-auto shrink-0 text-xs text-status-neutral">{o.sub}</span>}
                </button>
              )
            })}
            {filtered.length === 0 && <div className="px-3 py-4 text-center text-xs text-status-neutral">{emptyText}</div>}
          </div>
        </div>
      )}
    </div>
  )
}
