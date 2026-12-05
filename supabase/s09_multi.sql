-- LCL contests: up to 10 contests of each size (3/5/10) per match; when one fills, the next opens.
-- A fan can be in up to 4 contests of each size per match (all different contests, same team). Safe to run again.
create or replace function public.join_contest(p_match text, p_size int) returns bigint
language plpgsql security definer set search_path = public as $$
declare c bigint; fee int; mine int; total int;
begin
  if p_size not in (3, 5, 10) then raise exception 'Choose a 3, 5 or 10 player contest.'; end if;
  if not public.fc_can_enter(p_match) then raise exception 'Save your team first. Contests close when the match locks.'; end if;
  perform pg_advisory_xact_lock(hashtext(p_match || ':' || p_size));
  select count(*) into mine from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
    where f.match_id = p_match and f.size = p_size and f.code is null and e.user_id = auth.uid();
  if mine >= 4 then raise exception 'You can join up to 4 %-player contests per match.', p_size; end if;
  select f.id, f.fee into c, fee from public.fantasy_contests f
    where f.match_id = p_match and f.size = p_size and f.code is null
      and (select count(*) from public.fantasy_contest_entries e where e.contest_id = f.id) < f.size
      and not exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid())
    order by f.id limit 1;
  if c is null then
    select count(*) into total from public.fantasy_contests where match_id = p_match and size = p_size and code is null;
    if total >= 10 then raise exception 'All 10 %-player contests for this match are full.', p_size; end if;
    fee := coalesce(public.fc_fee(p_match), 1);
    insert into public.fantasy_contests (match_id, size, created_by, fee) values (p_match, p_size, auth.uid(), fee) returning id into c;
  end if;
  if fee > 0 then perform public.coin_move(auth.uid(), -fee, 'contest', c); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (c, auth.uid());
  return c;
end $$;

-- per size: how many I joined, how many contests exist, the contest I'd join next, and its entry fee
drop function if exists public.contest_status(text);
create or replace function public.contest_status(p_match text)
returns table (size int, mine int, contests int, open_id bigint, open_filled int, fee int)
language sql stable security definer set search_path = public as $$
  with cnt as (select f.id, f.size, f.fee, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id) n,
                      exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid()) me
               from public.fantasy_contests f where f.match_id = p_match and f.code is null)
  select s,
         (select count(*)::int from cnt where cnt.size = s and me),
         (select count(*)::int from cnt where cnt.size = s),
         (select id from cnt where cnt.size = s and n < s and not me order by id limit 1),
         coalesce((select n from cnt where cnt.size = s and n < s and not me order by id limit 1), 0),
         coalesce((select fee from cnt where cnt.size = s and n < s and not me order by id limit 1), public.fc_fee(p_match), 1)
  from unnest(array[3, 5, 10]) s
  where auth.uid() is not null;
$$;

-- my contests now carry their number (#1..#10 for each size in a match)
drop function if exists public.my_contests();
create or replace function public.my_contests()
returns table (contest_id bigint, match_id text, size int, code text, is_private boolean, who text, name text, is_me boolean, members int, fee int, settled boolean, no int)
language sql stable security definer set search_path = public as $$
  select f.id, f.match_id, f.size, f.code, f.code is not null, md5(e.user_id::text), split_part(coalesce(p.full_name, 'Member'), ' ', 1), e.user_id = auth.uid(),
         (select count(*)::int from public.fantasy_contest_entries x where x.contest_id = f.id), f.fee, f.settled_at is not null,
         (select count(*)::int from public.fantasy_contests g where g.match_id = f.match_id and g.size = f.size and (g.code is null) = (f.code is null) and g.id <= f.id)
  from public.fantasy_contests f
  join public.fantasy_contest_entries e on e.contest_id = f.id
  left join public.profiles p on p.id = e.user_id
  where f.id in (select contest_id from public.fantasy_contest_entries where user_id = auth.uid())
  order by f.id, e.joined_at;
$$;
grant execute on function public.join_contest(text, int), public.contest_status(text), public.my_contests() to authenticated;
