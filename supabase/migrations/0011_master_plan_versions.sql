-- ═══════════════════════════════════════════════════════════════════════════
-- 0011 · Master Plan versions
--
-- Every save of a branch's Master Plan is kept as a version: who saved it,
-- when, the reason they gave, what changed, and the whole plan as saved — so
-- it can be looked back on or restored.
--
-- Additive only and safe to re-run. RUN THIS BEFORE deploying the frontend
-- that uses it. Versions can be added and read, never changed or deleted:
-- there is no delete policy, and an update is silently ignored by a trigger.
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.op_master_plan_versions (
  id text primary key,
  branch text not null,
  version integer not null,
  note text default '',
  summary text default '',
  changes jsonb default '[]',
  trips jsonb default '[]',
  trip_count integer default 0,
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
create index if not exists op_master_plan_versions_branch_idx on public.op_master_plan_versions (branch, version desc);

alter table public.op_master_plan_versions enable row level security;
drop policy if exists "op_master_plan_versions_read" on public.op_master_plan_versions;
drop policy if exists "op_master_plan_versions_add" on public.op_master_plan_versions;
drop policy if exists "op_master_plan_versions_upsert" on public.op_master_plan_versions;
create policy "op_master_plan_versions_read" on public.op_master_plan_versions for select to authenticated using (true);
create policy "op_master_plan_versions_add" on public.op_master_plan_versions for insert to authenticated with check (true);
-- The app saves with upsert, which needs an update policy; the trigger below keeps rows unchanged.
create policy "op_master_plan_versions_upsert" on public.op_master_plan_versions for update to authenticated using (true) with check (true);

create or replace function public._master_plan_version_frozen()
returns trigger language plpgsql as $$
begin
  return old; -- a saved version never changes
end; $$;
drop trigger if exists master_plan_version_frozen on public.op_master_plan_versions;
create trigger master_plan_version_frozen before update on public.op_master_plan_versions
  for each row execute function public._master_plan_version_frozen();

select public._add_to_realtime('op_master_plan_versions');
