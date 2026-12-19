import clsx from 'clsx'
import { Satellite, ShieldCheck, Bot } from 'lucide-react'
import { STATUS_META, type CheckStatus, type StatusTone } from '@/lib/geotab/store'

const toneCls: Record<StatusTone, string> = {
  good: 'bg-status-good text-white',
  auto: 'bg-brand-tint text-brand',
  warn: 'bg-status-warning/15 text-[#8a6d10]',
  bad: 'bg-status-critical/10 text-status-critical',
  neutral: 'bg-canvas text-status-neutral',
}

/** Geotab's verdict on a trip, as a coloured pill. "Verified" is solid green with a shield. */
export default function StatusPill({ status, className, label }: { status: CheckStatus; className?: string; label?: string }) {
  const m = STATUS_META[status]
  const Icon = status === 'confirmed' ? ShieldCheck : status === 'auto_logged' ? Bot : Satellite
  return <span className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', toneCls[m.tone], className)}><Icon size={11} /> {label ?? m.label}</span>
}
export { toneCls as statusToneCls }
