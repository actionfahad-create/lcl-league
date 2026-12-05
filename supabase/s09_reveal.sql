-- LCL: fans can see each other's teams as soon as a match locks (from 6 Dec that's 30 minutes before the start).
create or replace function public.games_fantasy()
returns table (who text, name text, is_me boolean, match_id text, players text[], captain text, vice text, subs text[])
language sql stable security definer set search_path = public as $$
  select md5(f.user_id::text), split_part(coalesce(pr.full_name, 'Member'), ' ', 1), f.user_id = auth.uid(),
         f.match_id, f.players, f.captain, f.vice, f.subs
  from public.fantasy_match_teams f
  join public.prediction_matches m on m.match_id = f.match_id
  left join public.profiles pr on pr.id = f.user_id
  where now() >= public.lock_at(m.match_id) and public.is_active() and not coalesce(pr.blocked, false)
$$;

create or replace function public.contest_board()
returns table (match_id text, contest_id bigint, size int, is_private boolean, no int, settled boolean, who text, name text, is_me boolean,
               players text[], subs text[], captain text, vice text)
language sql stable security definer set search_path = public as $$
  with fc as (select f.*, row_number() over (partition by f.match_id, f.size, f.code is null order by f.id)::int no
              from public.fantasy_contests f join public.prediction_matches m on m.match_id = f.match_id
              where now() >= public.lock_at(m.match_id) and m.starts_at > now() - interval '14 days')
  select fc.match_id, fc.id, fc.size, fc.code is not null, fc.no, fc.settled_at is not null, md5(e.user_id::text),
         split_part(coalesce(p.full_name, 'Member'), ' ', 1), e.user_id = auth.uid(), t.players, t.subs, t.captain, t.vice
  from fc join public.fantasy_contest_entries e on e.contest_id = fc.id
  left join public.profiles p on p.id = e.user_id
  left join public.fantasy_match_teams t on t.match_id = fc.match_id and t.user_id = e.user_id
  where auth.uid() is not null and public.is_active()
  order by fc.match_id, fc.size, fc.id;
$$;
grant execute on function public.games_fantasy(), public.contest_board() to authenticated;
