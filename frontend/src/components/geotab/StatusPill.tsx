import clsx from 'clsx'
import { Satellite } from 'lucide-react'
import { STATUS_META, type CheckStatus } from '@/lib/geotab/store'

const toneCls = { good: 'bg-status-good/10 text-status-good', warn: 'bg-status-warning/15 text-[#8a6d10]', bad: 'bg-status-critical/10 text-status-critical', neutral: 'bg-canvas text-status-neutral' }

/** Geotab's verdict on a trip, as a coloured pill. */
export default function StatusPill({ status, className }: { status: CheckStatus; className?: string }) {
  const m = STATUS_META[status]
  return <span className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', toneCls[m.tone], className)}><Satellite size={11} /> {m.label}</span>
}
export { toneCls as statusToneCls }
