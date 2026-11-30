-- Rollback of 067: back to the 064 version of coolerco_reverse_case_movements (cancel = straight back, no scan).
do $$ declare d text; begin
  select def into d from public.coolerco_fn_backup where script = '067' and fn = 'coolerco_reverse_case_movements';
  if d is null then raise exception '067 backup not found'; end if;
  execute d;
end $$;
do $$ declare d text; begin
  select def into d from public.coolerco_fn_backup where script = '067' and fn = 'coolerco_case_cancel';
  if d is not null then execute d; end if;
end $$;
drop function if exists public.coolerco_cooler_on_truck(text);
select 'ok 067 rolled back' as result;
