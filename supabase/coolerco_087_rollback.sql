-- Rollback of script 087: back to the 077 on/off switch per warehouse.
-- A warehouse at 'routing' goes back to OFF (com_uploads_on is already false for it).
-- The column com_uploads_level is kept (add-only rule); drop it by hand if wanted. Plain ASCII.
do $$
declare r record;
begin
  for r in select fn, def from public.coolerco_fn_backup where script = '087' loop
    execute r.def;
  end loop;
end $$;
drop function if exists public.coolerco_com_wh_levels();
drop function if exists public.coolerco_com_wh_level(text, text);
drop function if exists public.coolerco_com_routing_step(text);
select count(*) as restored from public.coolerco_fn_backup where script = '087';
