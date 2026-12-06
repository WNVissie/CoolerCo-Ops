-- Rollback of script 077: removes the per-warehouse COM switch. Every Magnum warehouse queues COM lines again.
-- The column com_uploads_on is kept (add-only rule); drop it by hand if wanted. Plain ASCII.
drop trigger if exists zz_coolerco_com_wh_gate on public.coolerco_com_updates;
drop trigger if exists zz_coolerco_com_wh_gate on public.coolerco_com_case_repairs;
do $$
declare r record;
begin
  for r in select fn, def from public.coolerco_fn_backup where script = '077' loop
    execute r.def;
  end loop;
end $$;
drop function if exists public.coolerco_trg_com_wh_gate();
drop function if exists public.coolerco_trg_com_wh_gate_repair();
drop function if exists public.coolerco_com_wh_on(text, text);
select count(*) as restored from public.coolerco_fn_backup where script = '077';
