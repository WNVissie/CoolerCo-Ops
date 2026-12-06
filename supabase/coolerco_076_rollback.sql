-- Rollback of script 076: puts back the versions saved in coolerco_fn_backup ('076') and drops the helper.
-- Closures then wait for ASSET PICKED Done again. Plain ASCII.
do $$
declare r record;
begin
  for r in select fn, def from public.coolerco_fn_backup where script = '076' loop
    execute r.def;
  end loop;
end $$;
drop function if exists public.coolerco_com_picked_asset(text);
select count(*) as restored from public.coolerco_fn_backup where script = '076';
