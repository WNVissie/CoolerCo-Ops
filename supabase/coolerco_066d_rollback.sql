-- Rollback of 066d: puts back how = 'scan' (the 064 version, which fails on the movements check).
do $$
declare d text;
begin
  d := pg_get_functiondef('public.coolerco_return_loaded_now(text,text,text,text)'::regprocedure);
  execute replace(replace(d, '''scanner'', m.expected', '''scan'', m.expected'), '''Ready to Work'', ''scanner'',', '''Ready to Work'', ''scan'',');
end $$;
select 'ok 066d rolled back' as result;
