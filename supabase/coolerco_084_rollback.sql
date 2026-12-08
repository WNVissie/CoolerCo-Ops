-- 084 ROLLBACK: removes the read-only Magnum bay board functions (nothing else changed)
drop function if exists public.coolerco_com_bay_board(text);
drop function if exists public.coolerco_com_bay_for(text);
select 'coolerco_084 rolled back' as result;
