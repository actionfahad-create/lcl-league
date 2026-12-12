-- survey moved from 12–21 Dec to 2–11 Jan 2027
do $$
declare def text;
begin
  select pg_get_functiondef('public.survey_submit(jsonb)'::regprocedure) into def;
  def := replace(def, $q$now() < '2026-12-12 00:00+05:30' or now() >= '2026-12-22 00:00+05:30' then raise exception 'The survey is open from 12 to 21 Dec.'$q$,
                      $q$now() < '2027-01-02 00:00+05:30' or now() >= '2027-01-12 00:00+05:30' then raise exception 'The survey is open from 2 to 11 Jan.'$q$);
  execute def;
end $$;
update public.lcl_notices set body = replace(body, 'Survey Program 12–21 Dec', 'Survey Program 2–11 Jan') where body like '%Survey Program 12–21 Dec%';
select case when pg_get_functiondef('public.survey_submit(jsonb)'::regprocedure) like '%2027-01-02%' then 'Survey moved to 2–11 Jan ✓' else 'NOT changed' end as result;
