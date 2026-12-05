-- LCL fantasy substitutes (matches from 6 Dec 2026 IST): playing 6 (LCL) / 10 (T10) / 11 (T20, ODI, Test) + 2 subs.
-- At least 40% of the 8/12/13 picks from each team (checked on the website). If a starter doesn't play,
-- Sub 1 (then Sub 2) comes in and scores; subs are never C or VC. Earlier matches keep 6 players, no subs.
-- Safe to run again.

alter table public.prediction_matches add column if not exists playing int not null default 6;
alter table public.fantasy_match_teams add column if not exists subs text[] not null default '{}';

-- replace the old "exactly 6 players" check
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'public.fantasy_match_teams'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%cardinality(players)%' loop
    execute format('alter table public.fantasy_match_teams drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.fantasy_match_teams add constraint fmt_shape check (
  cardinality(players) between 6 and 11 and cardinality(subs) <= 2
  and captain = any (players) and vice = any (players) and captain <> vice
  and not (subs && players));

create or replace function public.fm_allowed2(m text, pl text[], sb text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
      select 1 from public.prediction_matches x where x.match_id = m and x.open and now() < public.lock_at(m)
        and (select count(distinct v) from unnest(pl) v) = case when x.starts_at >= timestamptz '2026-12-06 00:00:00+05:30' then x.playing else 6 end
        and (select count(distinct v) from unnest(coalesce(sb, '{}')) v) = case when x.starts_at >= timestamptz '2026-12-06 00:00:00+05:30' then 2 else 0 end)
     and not exists (select 1 from unnest(pl || coalesce(sb, '{}')) v where char_length(v) > 80);
$$;
drop policy if exists fm_insert on public.fantasy_match_teams;
create policy fm_insert on public.fantasy_match_teams for insert to authenticated
  with check (user_id = auth.uid() and public.is_active() and public.fm_allowed2(match_id, players, subs));
drop policy if exists fm_update on public.fantasy_match_teams;
create policy fm_update on public.fantasy_match_teams for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_active() and public.fm_allowed2(match_id, players, subs));

-- team score with auto-subs: a starter with no points (didn't play) is replaced by the next sub who played (1x points)
create or replace function public.fm_score(pl text[], sb text[], cap text, vc text, pts jsonb) returns numeric
language plpgsql immutable as $$
declare total numeric := 0; id text; k int := 1;
  q text[] := array(select s from unnest(coalesce(sb, '{}')) with ordinality u(s, o) where pts ? s order by o);
begin
  foreach id in array coalesce(pl, '{}') loop
    if pts ? id then
      total := total + round((pts ->> id)::numeric * case when id = cap then 2 when id = vc then 1.5 else 1 end, 1);
    elsif k <= coalesce(array_length(q, 1), 0) then
      total := total + round((pts ->> q[k])::numeric, 1); k := k + 1;
    end if;
  end loop;
  return total;
end $$;

-- everyone's teams after the start now include subs
drop function if exists public.games_fantasy();
create or replace function public.games_fantasy()
returns table (who text, name text, is_me boolean, match_id text, players text[], captain text, vice text, subs text[])
language sql stable security definer set search_path = public as $$
  select md5(f.user_id::text), split_part(coalesce(pr.full_name, 'Member'), ' ', 1), f.user_id = auth.uid(),
         f.match_id, f.players, f.captain, f.vice, f.subs
  from public.fantasy_match_teams f
  join public.prediction_matches m on m.match_id = f.match_id
  left join public.profiles pr on pr.id = f.user_id
  where now() >= m.starts_at and public.is_active() and not coalesce(pr.blocked, false)
$$;
grant execute on function public.games_fantasy() to authenticated;

-- contest payout uses the same auto-sub scoring
create or replace function public.settle_contests(p_match text, p_points jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int := 0; r record;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  for f in select * from public.fantasy_contests where match_id = p_match and settled_at is null for update loop
    if (select count(*) from public.fantasy_contest_entries where contest_id = f.id) < 3 then
      if f.fee > 0 then for r in select user_id from public.fantasy_contest_entries where contest_id = f.id loop
        perform public.coin_move(r.user_id, f.fee, 'refund', f.id);
      end loop; end if;
    elsif public.fc_prize(f.size) > 0 then
      for r in with sc as (
          select e.user_id, coalesce(public.fm_score(t.players, t.subs, t.captain, t.vice, p_points), 0) pts
          from public.fantasy_contest_entries e
          left join public.fantasy_match_teams t on t.match_id = f.match_id and t.user_id = e.user_id
          where e.contest_id = f.id)
        select user_id from sc where pts = (select max(pts) from sc) loop
        perform public.coin_move(r.user_id, public.fc_prize(f.size), 'win', f.id);
      end loop;
    end if;
    update public.fantasy_contests set settled_at = now() where id = f.id; n := n + 1;
  end loop;
  return n;
end $$;
