-- 0013 · Fix 0012: the Enterprise bus list for Pineapple and TWE was stored one
-- character per element, so those places were not ignored for Enterprise buses
-- (geotab-lab: Enterprise buses drive through Pineapple; they have no TWE trips).
-- Safe to re-run.
update public.geo_places set not_for = '{"INZ067","INZ111","INZ121","INZ123","INZ125","INZ126"}'
 where id in ('GP-T-PINEAPPLE', 'GP-T-TWE');
