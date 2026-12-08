-- Full member names on every leaderboard, contest list, winners list and ticker (instead of the first name only),
-- so two "Mohammed" or four "Vishnu" can be told apart. Safe to run again.
do $$
declare f record; def text; nd text;
begin
  for f in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace
             and pg_get_functiondef(p.oid) ~ 'split_part\(coalesce\([a-z]+\.full_name, ''Member''\), '' '', 1\)' loop
    def := pg_get_functiondef(f.oid);
    nd := regexp_replace(def, 'split_part\(coalesce\(([a-z]+)\.full_name, ''Member''\), '' '', 1\)', 'coalesce(\1.full_name, ''Member'')', 'g');
    -- coins board added the surname initial after the first name: not needed with the full name
    nd := replace(nd, ' || coalesce('' '' || nullif(left(split_part(p.full_name, '' '', 2), 1), ''''), '''')', '');
    if nd <> def then execute nd; end if;
  end loop;
end $$;
select string_agg(proname, ', ' order by proname) as "now showing full names"
from pg_proc where pronamespace = 'public'::regnamespace and pg_get_functiondef(oid) ~ 'coalesce\([a-z]+\.full_name, ''Member''\)';
