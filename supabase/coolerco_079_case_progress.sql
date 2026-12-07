-- =====================================================================
-- 079  Case progress from the COM uploads (Wanda 7 Dec 2026)
-- "They should change the status in CoolerCo - how else do we know it progressed to the next step?"
-- COM's own status only reaches CoolerCo with the next COM download (production copy twice a day; COM UAT never).
-- So CoolerCo shows the step it sent itself: the latest COM upload line per case that is Done in COM (or exported,
-- waiting for COM), and the status that step gives in COM.
--   WITHIN PROPOSED TIME, ROUTE TO INFORMATION (case update), ASSET PICKED -> In Service
--   SERVICE COMPLETE, TO REPAIR                                            -> Solved
--   any other step (SERVICE DENIED, LOCATION CLOSED, OUT OF STOCK, ...)    -> Further Action Required
-- New function coolerco_case_progress(cases text[]) - read only, signed-in users (drivers see it on My trip).
-- Accepts COM numbers (CAS-...) and the COM UAT copies (UAT-CAS-...).
-- Also: Gauteng warehouse pin corrected to where the warehouse team starts their trips (-26.1019, 28.2633;
-- the old pin -26.0390, 28.2320 was 7.7 km away).
-- Rollback: coolerco_079_rollback.sql. Plain ASCII. Safe to run twice. No table changes.
-- =====================================================================

create or replace function public.coolerco_case_progress(p_cases text[])
returns table(case_number text, step text, step_status text, step_at timestamptz, com_status text, next_hint text)
language sql stable security definer set search_path = public, pg_temp as $$
  with want as (
    select distinct c as asked, regexp_replace(c, '^UAT-', '') as com_no from unnest(p_cases) c where c is not null
  ),
  lines as (
    select w.asked, u.notification, u.status, coalesce(u.done_at, u.exported_at, u.created_at) at,
           u.case_update_status, u.case_type
      from want w join public.coolerco_com_updates u on u.case_number = w.com_no
     where u.status in ('done', 'exported') or u.case_update_status in ('done', 'exported')
  ),
  ranked as (
    select l.*, row_number() over (partition by l.asked order by l.at desc nulls last) rn from lines l
  )
  select r.asked,
         case when r.notification = 'ROUTE TO INFORMATION' or (r.notification ~ '^ASSET PICKED' and r.status = 'to_send') then 'CASE UPDATE (asset / router to)' else r.notification end,
         case when r.status = 'done' or (r.status = 'to_send' and r.case_update_status = 'done') then 'done' else 'exported' end,
         r.at,
         case
           when r.notification in ('SERVICE COMPLETE', 'TO REPAIR') then 'Solved'
           when r.notification in ('WITHIN PROPOSED TIME', 'ROUTE TO INFORMATION') or r.notification ~ '^ASSET PICKED' then 'In Service'
           else 'Further Action Required'
         end,
         case
           when r.notification = 'WITHIN PROPOSED TIME' and r.case_type in ('Deliver an Asset', 'Replacement of Asset') then 'next: pick, then the case update with the cooler'
           when r.notification = 'WITHIN PROPOSED TIME' then 'next: the job at the store'
           when r.notification = 'ROUTE TO INFORMATION' or r.notification ~ '^ASSET PICKED' then 'next: the job at the store (closure)'
           else null
         end
    from ranked r where r.rn = 1
$$;
revoke all on function public.coolerco_case_progress(text[]) from public, anon;
grant execute on function public.coolerco_case_progress(text[]) to authenticated;

update public.coolerco_warehouse_pins set latitude = -26.1019, longitude = 28.2633
 where warehouse_code = 'JHB' and latitude = -26.039 and longitude = 28.232;

select 'coolerco_079 applied' as result;
