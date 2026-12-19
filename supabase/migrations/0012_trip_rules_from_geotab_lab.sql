-- ═══════════════════════════════════════════════════════════════════════════
-- 0012 · Trip-check rules for the whole day, from geotab-lab
--
-- geotab-lab (routes.json, src/rules.ts) is the reference:
--   * a PICKUP is a township → a place of work, arriving in a drop-off area;
--   * a KNOCK-OFF is a place of work → a township, leaving a collection area,
--     except 03:00-06:00 (buses go back empty to collect the next shift);
--   * Pineapple → TWE and back is a separate programme, not a bussing trip;
--   * Kalumbila Housing counts only for INZ139 and Enterprise Housing Admin only
--     for INZ067 (endpointFor); Enterprise buses ignore Pineapple and TWE;
--   * OMEGA, Solwezi, written-off and dead-tracker buses are left out.
-- Places also get their Workstation names (aliases), so "Musele Junction
-- (Kisasa)" in the plan matches a run Geotab saw to Kisasa.
--
-- Additive and safe to re-run. The seeded rules (GR-T-*) are rewritten on each
-- run; edit them in the app afterwards rather than here.
-- ═══════════════════════════════════════════════════════════════════════════

alter table public.geo_places add column if not exists aliases text[] default '{}';
alter table public.geo_places add column if not exists only_for text[] default '{}';
alter table public.geo_places add column if not exists not_for text[] default '{}';

create table if not exists public.geo_excluded_vehicles (
  id text primary key,
  branch text not null,
  fleet_no text not null,
  reason text default '',
  created_by text default '', created_at text default '', updated_by text default '', updated_at text default ''
);
select public._secure_table('geo_excluded_vehicles');

update public.geo_places set aliases = '{"Kisasa","Musele Junction (Kisasa)","Shelter (Kisasa)","Musele"}', only_for = '{}', not_for = '{}' where id = 'GP-T-KISASA';
update public.geo_places set aliases = '{"Lumwana East"}', only_for = '{}', not_for = '{}' where id = 'GP-T-LUMWANA';
update public.geo_places set aliases = '{"Pineapple"}', only_for = '{}', not_for = '{"INZ067","INZ111","INZ121","INZ123","INZ125","INZ126"}' where id = 'GP-T-PINEAPPLE';
update public.geo_places set aliases = '{"Main Mine Gate"}', only_for = '{}', not_for = '{}' where id = 'GP-T-GATE';
update public.geo_places set aliases = '{"TWE"}', only_for = '{}', not_for = '{"INZ067","INZ111","INZ121","INZ123","INZ125","INZ126"}' where id = 'GP-T-TWE';
update public.geo_places set aliases = '{"Workshop"}', only_for = '{}', not_for = '{}' where id = 'GP-T-WORKSHOP';
update public.geo_places set aliases = '{"Kalumbila Housing"}', only_for = '{"INZ139"}', not_for = '{}' where id = 'GP-T-KHOUSING';

insert into public.geo_places (id, branch, place, kind, zones, drop_off_zones, pick_up_zones, aliases, only_for, not_for, notes, created_by, created_at, updated_by, updated_at) values
  ('GP-T-ENT-MINE', 'trident', 'Enterprise Mine', 'work', '{"Enterprise Area (End/Start) Paid"}', '{}', '{}', '{"Enterprise"}', '{}', '{}', 'From geotab-lab. The far end of the Enterprise run, 32 km inside from the gate.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GP-T-QUARRY', 'trident', 'Intrapid Quarry', 'work', '{"INTRAPID QUARRY PICKUP/DROPOFF POINT","INTRAPID QUARRY PIT"}', '{}', '{}', '{"Quarry"}', '{}', '{}', 'From geotab-lab. Quarry run, normally INZ125. 36 km each way from the gate.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GP-T-ENT-RESETTLE', 'trident', 'Enterprise Resettlement', 'residential', '{"RESETTLEMENT (ENTERPRISE) START/END POINT"}', '{}', '{}', '{"Resettlement","Resettlement-Housing"}', '{}', '{}', 'From geotab-lab. Enterprise township.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GP-T-ENT-HOUSING', 'trident', 'Enterprise Housing', 'residential', '{"HOUSING (ENTERPRISE) START/END POINT"}', '{}', '{}', '{"Housing","Resettlement-Housing"}', '{}', '{}', 'From geotab-lab. Enterprise township.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GP-T-ENT-ADMIN', 'trident', 'Enterprise Housing Admin', 'residential', '{"HOUSING ADMIN (ENTERPRISE) PICK UP/DROP OFF AREA"}', '{}', '{}', '{"Housing"}', '{"INZ067"}', '{}', 'From geotab-lab. Only INZ067 starts and ends a run here; for every other bus it is a point on the road (geotab-lab endpointFor).', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z')
on conflict (id) do update set place = excluded.place, kind = excluded.kind, zones = excluded.zones, aliases = excluded.aliases, only_for = excluded.only_for, not_for = excluded.not_for;

insert into public.geo_excluded_vehicles (id, branch, fleet_no, reason, created_by, created_at, updated_by, updated_at) values
  ('GX-T-INZ225', 'trident', 'INZ 225', 'written off in a crash - out of service', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GX-T-INZ141', 'trident', 'INZ 141', 'written off in a crash - out of service', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GX-T-INZ128', 'trident', 'INZ 128', 'tracker dead since 2026-05-15 - no usable data', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GX-T-INZ137', 'trident', 'INZ 137', 'works out of Solwezi - not on the mine contract', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GX-T-INZ228', 'trident', 'INZ 228', 'works out of Solwezi - not on the mine contract', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GX-T-INZ129', 'trident', 'INZ 129', 'contracted to OMEGA Security Services', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GX-T-INZ130', 'trident', 'INZ 130', 'contracted to OMEGA Security Services', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GX-T-INZ133', 'trident', 'INZ 133', 'contracted to OMEGA Security Services', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z')
on conflict (id) do nothing;

insert into public.geo_trip_rules (id, branch, name, trip_type, from_place, from_areas, to_places, to_areas, window_from, window_to, active, notes, created_by, created_at, updated_by, updated_at) values
  ('GR-T-PU-KISASA', 'trident', 'Pickup: Kisasa to the gate', 'pickup', 'Kisasa', '{}', '{"Main Mine Gate"}', '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '00:00', '24:00', true, 'Arrives in a gate drop-off area from Kisasa, any time.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-LUMWANA', 'trident', 'Pickup: Lumwana East to the gate', 'pickup', 'Lumwana East', '{}', '{"Main Mine Gate"}', '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '00:00', '24:00', true, 'Arrives in a gate drop-off area from Lumwana East, any time.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-PINEAPPLE', 'trident', 'Pickup: Pineapple to the gate', 'pickup', 'Pineapple', '{}', '{"Main Mine Gate"}', '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '00:00', '24:00', true, 'Arrives in a gate drop-off area from Pineapple, any time.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-KHOUSING', 'trident', 'Pickup: Kalumbila Housing to the gate', 'pickup', 'Kalumbila Housing', '{}', '{"Main Mine Gate"}', '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '00:00', '24:00', true, 'Arrives in a gate drop-off area from Kalumbila Housing, any time.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-RESETTLE', 'trident', 'Pickup: Enterprise Resettlement to the gate', 'pickup', 'Enterprise Resettlement', '{}', '{"Main Mine Gate"}', '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '00:00', '24:00', true, 'Arrives in a gate drop-off area from Enterprise Resettlement, any time.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-HOUSING', 'trident', 'Pickup: Enterprise Housing to the gate', 'pickup', 'Enterprise Housing', '{}', '{"Main Mine Gate"}', '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '00:00', '24:00', true, 'Arrives in a gate drop-off area from Enterprise Housing, any time.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-ADMIN', 'trident', 'Pickup: Enterprise Housing Admin to the gate', 'pickup', 'Enterprise Housing Admin', '{}', '{"Main Mine Gate"}', '{"MAIN MINE GATE - drop off","(PICK UP) DROP OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '00:00', '24:00', true, 'Arrives in a gate drop-off area from Enterprise Housing Admin, any time.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-TWE-KISASA', 'trident', 'Pickup: Kisasa to TWE', 'pickup', 'Kisasa', '{}', '{"TWE"}', '{}', '00:00', '24:00', true, 'Sentinel. Pineapple-TWE is a separate programme, so it is not a trip.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-TWE-LUMWANA', 'trident', 'Pickup: Lumwana East to TWE', 'pickup', 'Lumwana East', '{}', '{"TWE"}', '{}', '00:00', '24:00', true, 'Sentinel. Pineapple-TWE is a separate programme, so it is not a trip.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-PU-TWE-KHOUSING', 'trident', 'Pickup: Kalumbila Housing to TWE', 'pickup', 'Kalumbila Housing', '{}', '{"TWE"}', '{}', '00:00', '24:00', true, 'Sentinel. Pineapple-TWE is a separate programme, so it is not a trip.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-KO-MORNING', 'trident', 'Knock-off from the gate', 'knockoff', 'Main Mine Gate', '{"MAIN MINE GATE - knock off","(KNOCK OFF) START OFF POINT PAID TRIP AREA","Enterprise Paid Trip Area (Start/End)"}', '{"Kisasa","Lumwana East","Pineapple","Kalumbila Housing","Enterprise Resettlement","Enterprise Housing","Enterprise Housing Admin"}', '{}', '06:00', '03:00', true, 'Leaves a gate collection area for a township. Not 03:00-06:00: then buses go back empty to collect the next shift.', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z'),
  ('GR-T-KO-TWE', 'trident', 'Knock-off from TWE', 'knockoff', 'TWE', '{}', '{"Kisasa","Lumwana East","Kalumbila Housing"}', '{}', '06:00', '03:00', true, 'Sentinel. Not 03:00-06:00 (collection window).', 'System (geotab-lab)', '2026-12-19T00:00:00Z', 'System (geotab-lab)', '2026-12-19T00:00:00Z')
on conflict (id) do update set name = excluded.name, trip_type = excluded.trip_type, from_place = excluded.from_place, from_areas = excluded.from_areas,
  to_places = excluded.to_places, to_areas = excluded.to_areas, window_from = excluded.window_from, window_to = excluded.window_to, active = true, notes = excluded.notes,
  updated_by = excluded.updated_by, updated_at = excluded.updated_at;
