-- LCL battle rules from 6 Dec. Safe to run again.
-- 1) Every battle and private challenge must be FULL (2/2, 3/3, 5/5, 10/10). If not full when the match is settled,
--    it is cancelled and every entry is refunded.
-- 3) Leave one chosen team from a battle (or all of them); each entry is refunded.
-- 2) You can put more than one of your teams in the same battle (max 4, and always leaving at least one spot for
--    another player): 2-player = 1 team, 3-player = 2, 5-player = 4, 10-player = 4. Each team pays its own entry.
--    The prize is paid once per fan, to the best-scoring team.

create or replace function public.join_contest(p_match text, p_size int, p_team int default 1, p_fee int default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare c bigint; vf int := coalesce(p_fee, (public.fc_tiers_s(p_match, p_size))[1]); mine int; total int; me_in boolean; k int;
begin
  if p_size not in (2, 3, 5, 10) then raise exception 'Choose a 2, 3, 5 or 10 player contest.'; end if;
  if vf is null or not (vf = any (public.fc_tiers_s(p_match, p_size))) then raise exception 'That entry is not available for this battle.'; end if;
  if not public.fc_can_enter(p_match) or not public.fm_has_team(p_match, p_team) then raise exception 'Save your team first (players, captain and vice-captain). Contests close when the match locks.'; end if;
  if now() >= public.lock_at(p_match) then raise exception 'The match has locked.'; end if;
  perform pg_advisory_xact_lock(hashtext(p_match || ':' || p_size));
  select count(distinct e.contest_id) into mine from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
    where f.match_id = p_match and f.size = p_size and f.fee = vf and f.code is null and e.user_id = auth.uid();
  select f.id, f.fee, exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid()),
         (select count(*) from public.fantasy_contests g where g.match_id = f.match_id and g.size = f.size and g.fee = f.fee and g.code is null and g.id <= f.id)
    into c, vf, me_in, k
    from public.fantasy_contests f
    where f.match_id = p_match and f.size = p_size and f.fee = coalesce(p_fee, (public.fc_tiers_s(p_match, p_size))[1]) and f.code is null
      and (select count(*) from public.fantasy_contest_entries e where e.contest_id = f.id) < f.size
    order by f.id limit 1;
  vf := coalesce(vf, p_fee, (public.fc_tiers_s(p_match, p_size))[1]);
  if mine >= 4 and not coalesce(me_in, false) then raise exception 'You can join up to 4 %-player contests of this entry per match.', p_size; end if;
  if c is not null and me_in then
    if exists (select 1 from public.fantasy_contest_entries where contest_id = c and user_id = auth.uid() and team_no = p_team) then
      raise exception 'Team % is already in %-player contest #%. Pick another of your teams.', p_team, p_size, k; end if;
    if (select count(*) from public.fantasy_contest_entries where contest_id = c and user_id = auth.uid()) >= least(p_size - 1, 4) then
      raise exception 'You have the most teams allowed in %-player contest #% (at least one spot is for another player). The next one opens when #% is full.', p_size, k, k; end if;
  end if;
  if c is null then
    select count(*) into total from public.fantasy_contests where match_id = p_match and size = p_size and fee = vf and code is null;
    if total >= 10 then raise exception 'All 10 %-player contests of this entry are full.', p_size; end if;
    insert into public.fantasy_contests (match_id, size, created_by, fee) values (p_match, p_size, auth.uid(), vf) returning id into c;
  end if;
  if vf > 0 then perform public.coin_move(auth.uid(), -vf, 'contest', c); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id, team_no) values (c, auth.uid(), p_team);
  return c;
end $$;

create or replace function public.join_challenge(p_code text, p_team int default 1) returns text
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests;
begin
  select * into f from public.fantasy_contests where code = upper(trim(p_code));
  if f.id is null then raise exception 'That challenge code was not found.'; end if;
  if not public.fc_can_enter(f.match_id) or not public.fm_has_team(f.match_id, p_team) then raise exception 'Save your team for this match first. Challenges close when the match locks.'; end if;
  if now() >= public.lock_at(f.match_id) then raise exception 'The match has locked.'; end if;
  perform pg_advisory_xact_lock(f.id);
  if exists (select 1 from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid() and team_no = p_team) then return f.match_id; end if;
  if (select count(*) from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid()) >= least(f.size - 1, 4) then
    raise exception 'You have the most teams allowed in this challenge (at least one spot is for another player).'; end if;
  if (select count(*) from public.fantasy_contest_entries where contest_id = f.id) >= f.size then raise exception 'This challenge is already full.'; end if;
  if f.fee > 0 then perform public.coin_move(auth.uid(), -f.fee, 'challenge', f.id); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id, team_no) values (f.id, auth.uid(), p_team);
  return f.match_id;
end $$;

create or replace function public.switch_contest_team(p_contest bigint, p_team int) returns void
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests;
begin
  select * into f from public.fantasy_contests where id = p_contest;
  if f.id is null or f.size = 100 then raise exception 'Contest not found.'; end if;
  if now() >= public.lock_at(f.match_id) then raise exception 'The match has locked — contests can no longer be changed.'; end if;
  if not public.fm_has_team(f.match_id, p_team) then raise exception 'Save Team % first.', p_team; end if;
  if (select count(*) from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid()) > 1 then
    raise exception 'You have more than one team in this contest. Leave it and join again with the teams you want.'; end if;
  if exists (select 1 from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid() and team_no = p_team) then return; end if;
  update public.fantasy_contest_entries set team_no = p_team where contest_id = f.id and user_id = auth.uid();
  if not found then raise exception 'You are not in this contest.'; end if;
end $$;

drop function if exists public.leave_contest(bigint);
create or replace function public.leave_contest(p_contest bigint, p_team int default null) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int; k int;
begin
  select * into f from public.fantasy_contests where id = p_contest;
  if f.id is null or f.size = 100 then raise exception 'Contest not found.'; end if;
  if not exists (select 1 from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid() and (p_team is null or team_no = p_team))
    then raise exception 'That team is not in this contest.'; end if;
  if now() >= public.lock_at(f.match_id) then raise exception 'The match has locked — contests can no longer be changed.'; end if;
  perform pg_advisory_xact_lock(hashtext(f.match_id || ':' || f.size));
  select count(*) into n from public.fantasy_contest_entries where contest_id = f.id;
  if n >= f.size then raise exception 'This contest is full, so you can''t leave it.'; end if;
  -- the creator of a private challenge can't leave completely once friends have joined (but can take out extra teams)
  if f.code is not null and f.created_by = auth.uid() and exists (select 1 from public.fantasy_contest_entries where contest_id = f.id and user_id <> auth.uid())
     and (p_team is null or (select count(*) from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid()) <= 1)
    then raise exception 'You created this challenge and friends have joined, so you can''t leave it.'; end if;
  select count(*) into k from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid() and (p_team is null or team_no = p_team);
  delete from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid() and (p_team is null or team_no = p_team);
  if f.fee > 0 then perform public.coin_move(auth.uid(), f.fee * k, 'refund', f.id); end if;
  if n = k then delete from public.fantasy_contests where id = f.id; end if;
  return f.fee * k;
end $$;

create or replace function public.settle_core(p_match text, p_points jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int := 0; r record;
begin
  for f in select * from public.fantasy_contests where match_id = p_match and settled_at is null for update loop
    if (select count(*) from public.fantasy_contest_entries where contest_id = f.id) < (
       case when f.size = 100 then 1
            when (select starts_at from public.prediction_matches where match_id = p_match) >= timestamptz '2026-12-06 00:00+05:30' then f.size
            else least(f.size, 3) end) then   -- from 6 Dec a battle must be full, otherwise it is cancelled and refunded
      if f.fee > 0 then for r in select user_id from public.fantasy_contest_entries where contest_id = f.id loop
        perform public.coin_move(r.user_id, f.fee, 'refund', f.id);
      end loop; end if;
    elsif f.size = 2 and (select count(distinct coalesce(public.fm_score(t.players, t.subs, t.captain, t.vice, p_points), 0))
                          from public.fantasy_contest_entries e left join public.fantasy_match_teams t on t.match_id = f.match_id and t.user_id = e.user_id and t.team_no = e.team_no
                          where e.contest_id = f.id) = 1 then
      for r in select user_id from public.fantasy_contest_entries where contest_id = f.id loop
        perform public.coin_move(r.user_id, f.fee, 'refund', f.id);   -- 2-player tie: both get their entry back
      end loop;
    elsif public.fc_prize2(f.size, f.fee) > 0 then
      for r in with sc as (
          select e.user_id, coalesce(public.fm_score(t.players, t.subs, t.captain, t.vice, p_points), 0) pts
          from public.fantasy_contest_entries e
          left join public.fantasy_match_teams t on t.match_id = f.match_id and t.user_id = e.user_id and t.team_no = e.team_no
          where e.contest_id = f.id)
        select distinct user_id from sc where pts = (select max(pts) from sc) loop
        perform public.coin_move(r.user_id, public.fc_prize2(f.size, f.fee), 'win', f.id);
      end loop;
    end if;
    update public.fantasy_contests set settled_at = now() where id = f.id; n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.settle_core(text, jsonb) from public, anon, authenticated;
grant execute on function public.join_contest(text, int, int, int), public.join_challenge(text, int), public.switch_contest_team(bigint, int), public.leave_contest(bigint, int) to authenticated;
