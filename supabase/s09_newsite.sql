-- LCL website moved to GitHub Pages: automatic settling now reads results from the new address
do $$
declare def text;
begin
  select pg_get_functiondef('public.lcl_auto_settle()'::regprocedure) into def;
  def := replace(def, 'https://lcl-league.netlify.app/data/s09.json', 'https://lcl-league.github.io/lcl-league/data/s09.json');
  execute def;
end $$;
select case when pg_get_functiondef('public.lcl_auto_settle()'::regprocedure) like '%lcl-league.github.io%'
            then 'New website address installed ✓' else 'NOT installed' end as result;
