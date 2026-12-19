-- ═══════════════════════════════════════════════════════════════════════════
-- 0014 · When a bus actually moved, kept beside the planned time
--
-- op_allocations.moved_time (HH:MM site time): the departure Geotab saw. An
-- auto-logged planned run keeps the PLANNED time in departure_time and the
-- real one here, so the app can say "planned 16:10 · moved 16:12".
--
-- Also corrects the planned runs auto-logged before this (19 Dec 2026), which
-- had the moved time in departure_time. Only untouched auto-logged rows
-- (source = 'auto') with a plan link are changed. Additive and safe to re-run.
-- ═══════════════════════════════════════════════════════════════════════════

alter table public.op_allocations add column if not exists moved_time text default '';

update public.op_allocations a
   set moved_time = a.departure_time,
       departure_time = p.departure_time
  from public.op_daily_plan p
 where a.source = 'auto'
   and a.plan_trip_id = p.id
   and coalesce(a.moved_time, '') = ''
   and coalesce(p.departure_time, '') <> '';

-- Unplanned auto-logged runs: the moved time is the logged time.
update public.op_allocations
   set moved_time = departure_time
 where source in ('auto', 'auto_corrected') and coalesce(moved_time, '') = '';
