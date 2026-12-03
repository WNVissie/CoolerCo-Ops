-- Rollback of script 073: puts back the 063 versions saved in coolerco_fn_backup ('073').
-- Lines already queued stay on the COM upload queue (skip them there if needed). Plain ASCII.
do $$
declare r record;
begin
  for r in select fn, def from public.coolerco_fn_backup where script = '073' loop
    execute r.def;
  end loop;
end $$;
drop function if exists public.coolerco_com_routed_user(text);
select count(*) as restored from public.coolerco_fn_backup where script = '073';
