-- 083 ROLLBACK: removes the two workshop functions. stop_id stays nullable (a NOT NULL back would fail once workshop
-- job cards exist; to restore it first delete those: delete from coolerco_field_job_cards where stop_id is null).
drop function if exists public.coolerco_field_workshop_outcomes(text);
drop function if exists public.coolerco_field_workshop_cases();
select 'coolerco_083 rolled back' as result;
