-- Rollback of script 090: the 087 gate comes back from coolerco_fn_backup, the two 090 functions go.
-- Queue lines with source 'duplicate_cancel' are kept (mark them Skipped on COM updates if not wanted). Plain ASCII.
do $$
declare r record;
begin
  for r in select fn, def from public.coolerco_fn_backup where script = '090' loop
    execute r.def;
  end loop;
end $$;
drop function if exists public.coolerco_com_queue_duplicate_cancel(text[], text);
drop function if exists public.coolerco_duplicate_workshop_cases(text);
select count(*) as restored from public.coolerco_fn_backup where script = '090';
