-- 082 ROLLBACK: previous workshop candidates list back
do $r$ declare d text; begin
  select def into d from public.coolerco_fn_backup where script = '082' and fn = 'coolerco_com_workshop_candidates';
  if d is not null then execute d; end if;
end $r$;
select 'coolerco_082 rolled back' as result;
