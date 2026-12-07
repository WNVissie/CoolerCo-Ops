-- 081 ROLLBACK: old repair trigger (free text) back; the code list and the new job card columns are left (add-only, harmless).
do $r$ declare d text; begin
  select def into d from public.coolerco_fn_backup where script = '081' and fn = 'coolerco_job_card_com_repair';
  if d is not null then execute d; end if;
end $r$;
select 'coolerco_081 rolled back (trigger only)' as result;
