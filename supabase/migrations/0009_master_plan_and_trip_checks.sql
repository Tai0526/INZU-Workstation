-- ═══════════════════════════════════════════════════════════════════════════
-- 0009 · Master Plan, Geotab trip verification, and history for app_config
--
-- Additive only: new tables, one trigger. Nothing existing is altered or
-- dropped, so it is safe to run on the live database at any time, and safe to
-- re-run. RUN THIS BEFORE deploying the frontend that uses these tables: a
-- write to a table that does not exist yet is rejected and rolled back.
--
--   1. op_master_plan, op_plan_master_link  — the standing trips that prefill the
--      Daily Plan, and which Master Plan trip each saved Daily Plan trip came from.
--   2. geo_places, geo_areas, geo_trip_rules  — what Geotab zones mean which place,
--      our own surveyed areas, and the business rules ("a bus leaving the knock-off
--      area for Kisasa between 06:00 and 08:45 is a knock-off").
--   3. geo_trip_checks  — the verifier's verdict on each planned / logged trip,
--      written by the geotab-verify Edge Function (phase 2), read by everyone.
--   4. app_config_history  — every overwritten app_config value is kept, so a
--      list that lives in app_config (job cards, checklists, employee files…)
--      can be restored if a bad save ever replaces it.
-- ═══════════════════════════════════════════════════════════════════════════

-- (Re-declared so this file runs on its own; identical to 0003/0004.)
create or replace function public._secure_table(tbl text)
returns void language plpgsql as $$
begin
  execute format('alter table public.%I enable row level security', tbl);
  execute format('drop policy if exists "%s_rw" on public.%I', tbl, tbl);
  execute format('create policy "%s_rw" on public.%I for all to authenticated using (true) with check (true)', tbl, tbl);
  perform public._add_to_realtime(tbl);
end; $$;

-- ── 1. Master Plan ──────────────────────────────────────────────────────────
create table if not exists public.op_master_plan (
  id text primary key,
  branch text not null,
  trip_type text default 'pickup',
  fleet_no text default '',
  reg_no text default '',
  from_location text default '',
  to_location text default '',
  departure_time text default '',
  driver_name text default '',
  days integer[] default '{0,1,2,3,4,5,6}', -- weekdays it runs, 0 = Sun … 6 = Sat
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
select public._secure_table('op_master_plan');

-- id = the Daily Plan trip's id (one link per trip).
create table if not exists public.op_plan_master_link (
  id text primary key,
  master_id text not null,
  date text default '',
  branch text default '',
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
select public._secure_table('op_plan_master_link');

-- ── 2. Geotab places, areas and rules ───────────────────────────────────────
-- A Workstation place (as used in the Daily Plan) and the Geotab zones that
-- mean it. kind: residential | work | depot. drop_off_zones / pick_up_zones are
-- the precise areas that make an arrival a real set-down and a departure a real
-- collection (from geotab-lab's routes.json).
create table if not exists public.geo_places (
  id text primary key,
  branch text not null,
  place text not null,
  kind text default 'residential',
  zones text[] default '{}',
  drop_off_zones text[] default '{}',
  pick_up_zones text[] default '{}',
  notes text default '',
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
select public._secure_table('geo_places');

-- Our own surveyed areas, checked before Geotab's zones (a small set-down
-- polygon wins over the large operational zone it sits in). points: [{lat,lng}].
create table if not exists public.geo_areas (
  id text primary key,
  branch text not null,
  name text not null,
  points jsonb default '[]',
  lat double precision, lng double precision, radius double precision,
  notes text default '',
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
select public._secure_table('geo_areas');

-- "A bus leaving <from_place> (inside one of from_areas, if given) for one of
-- <to_places> (inside one of to_areas, if given), departing between window_from
-- and window_to site time, made a <trip_type> run." Windows may wrap midnight.
create table if not exists public.geo_trip_rules (
  id text primary key,
  branch text not null,
  name text default '',
  trip_type text default 'knockoff',
  from_place text default '',
  from_areas text[] default '{}',
  to_places text[] default '{}',
  to_areas text[] default '{}',
  window_from text default '00:00',
  window_to text default '23:59',
  active boolean default true,
  notes text default '',
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
select public._secure_table('geo_trip_rules');

-- ── 3. Verifier results ─────────────────────────────────────────────────────
-- One row per planned trip, per logged run without a plan, and per Geotab run
-- that matched nothing. id is deterministic (date|kind|ref) so re-checking
-- updates the row instead of adding another.
--   kind:   plan | logged | geotab
--   status: confirmed | ran_not_logged | logged_not_seen | not_run | other_bus
--           | unplanned_run | pending | no_tracker
create table if not exists public.geo_trip_checks (
  id text primary key,
  branch text not null,
  date text not null,
  kind text default 'plan',
  plan_trip_id text default '',
  allocation_id text default '',
  fleet_no text default '',
  trip_type text default '',
  planned_time text default '',
  route text default '',
  status text default 'pending',
  detected jsonb,            -- { fleet, depart, arrive, from, to, rule_id, rule_name }
  rule_id text default '',
  note text default '',
  checked_at text default '',
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
create index if not exists geo_trip_checks_date on public.geo_trip_checks (branch, date);
select public._secure_table('geo_trip_checks');

-- ── Seeds (Trident, from geotab-lab — edit them in the app) ─────────────────
insert into public.geo_places (id, branch, place, kind, zones, drop_off_zones, pick_up_zones, notes, created_by, created_at, updated_by, updated_at) values
  ('GP-T-KISASA', 'trident', 'Kisasa', 'residential', '{"CHISASA AREA","Kisasa","Bus Pick Up - Kisasa"}', '{}', '{}', 'From geotab-lab', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z'),
  ('GP-T-PINEAPPLE', 'trident', 'Pineapple', 'residential', '{"PINEAPPLE AREA"}', '{}', '{}', 'From geotab-lab. Sentinel only - Enterprise buses drive through it.', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z'),
  ('GP-T-LUMWANA', 'trident', 'Lumwana East', 'residential', '{"LUMWANA EAST","Bus Pick Up - Lumwana East"}', '{}', '{}', 'From geotab-lab', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z'),
  ('GP-T-GATE', 'trident', 'Main Mine Gate', 'work',
    '{"MAIN MINE GATE - drop off","MAIN MINE GATE - knock off","(PICK UP) DROP OFF POINT PAID TRIP AREA","(KNOCK OFF) START OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)","TRIDENT BOOM GATE AREA"}',
    '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}',
    '{"MAIN MINE GATE - knock off","(KNOCK OFF) START OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}',
    'From geotab-lab', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z'),
  ('GP-T-TWE', 'trident', 'TWE', 'work', '{"TRIDENT WOODLANDS ESTATE"}', '{}', '{}', 'From geotab-lab. Sentinel only.', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z'),
  ('GP-T-WORKSHOP', 'trident', 'Inzu Workshop', 'depot', '{"Inzu Workshop"}', '{}', '{}', 'From geotab-lab', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z'),
  ('GP-T-KHOUSING', 'trident', 'Kalumbila Housing', 'residential', '{"Housing Bus - Pick Up Point"}', '{}', '{}', 'From geotab-lab. Sentinel staff shuttle.', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z')
on conflict (id) do nothing;

insert into public.geo_areas (id, branch, name, points, notes, created_by, created_at, updated_by, updated_at) values
  ('GA-T-GATE-DROP', 'trident', 'MAIN MINE GATE - drop off',
    '[{"lat":-12.2540278,"lng":25.4218889},{"lat":-12.2550000,"lng":25.4214722},{"lat":-12.2548056,"lng":25.4212222},{"lat":-12.2538611,"lng":25.4214722}]',
    'Surveyed (geotab-lab). Where employees are set down for shift. Buses do not switch off here.', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z'),
  ('GA-T-GATE-KO', 'trident', 'MAIN MINE GATE - knock off',
    '[{"lat":-12.2533056,"lng":25.4213611},{"lat":-12.2531111,"lng":25.4219722},{"lat":-12.2534167,"lng":25.4221944},{"lat":-12.2538056,"lng":25.4216111}]',
    'Surveyed (geotab-lab). Where employees are collected at end of shift; buses wait here.', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z')
on conflict (id) do nothing;

insert into public.geo_trip_rules (id, branch, name, trip_type, from_place, from_areas, to_places, to_areas, window_from, window_to, active, notes, created_by, created_at, updated_by, updated_at) values
  ('GR-T-KO-MORNING', 'trident', 'Morning knock-off', 'knockoff', 'Main Mine Gate',
    '{"MAIN MINE GATE - knock off","(KNOCK OFF) START OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}',
    '{"Kisasa","Lumwana East","Pineapple"}', '{}', '06:00', '08:45', true,
    'Leaving the knock-off area for a township 06:00-08:45 is a knock-off trip.', 'System (seed)', '2026-12-19T00:00:00Z', 'System (seed)', '2026-12-19T00:00:00Z')
on conflict (id) do nothing;

-- ── 4. app_config history ───────────────────────────────────────────────────
-- Whenever an app_config value is replaced or deleted, the value it had is
-- kept here. Readable by administrators only; nobody writes it but the trigger.
-- Kept: the last 60 days, and always at least the last 20 versions of each key.
create table if not exists public.app_config_history (
  id bigserial primary key,
  key text not null,
  value jsonb,
  replaced_at timestamptz default now(),
  replaced_by uuid,
  op text default 'update'
);
create index if not exists app_config_history_key on public.app_config_history (key, replaced_at desc);
alter table public.app_config_history enable row level security;
drop policy if exists "app_config_history_admin_read" on public.app_config_history;
create policy "app_config_history_admin_read" on public.app_config_history for select to authenticated using (public.is_admin());

create or replace function public._app_config_keep_history()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    insert into public.app_config_history (key, value, replaced_by, op) values (old.key, old.value, auth.uid(), 'delete');
    return old;
  end if;
  if old.value is distinct from new.value then
    insert into public.app_config_history (key, value, replaced_by, op) values (old.key, old.value, auth.uid(), 'update');
    delete from public.app_config_history h
     where h.key = old.key and h.replaced_at < now() - interval '60 days'
       and h.id not in (select id from public.app_config_history where key = old.key order by replaced_at desc limit 20);
  end if;
  return new;
end; $$;

drop trigger if exists app_config_keep_history on public.app_config;
create trigger app_config_keep_history
  before update or delete on public.app_config
  for each row execute function public._app_config_keep_history();

-- To see what a key looked like before (as an administrator, in the SQL editor):
--   select replaced_at, jsonb_array_length(value) as items
--     from public.app_config_history where key = 'workshop_jobcards' order by replaced_at desc;
-- To put a version back:
--   update public.app_config set value = (select value from public.app_config_history where id = <id>)
--    where key = 'workshop_jobcards';
