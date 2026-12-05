-- LCL fantasy: up to 4 teams per match, each contest entered with one chosen team, selection % per player,
-- and from 6 Dec entry levels of 1 / 3 / 5 / 10 / 50 coins for every battle (prize = fee x2 / x3 / x5 for 3 / 5 / 10 players),
-- plus a 2-player battle with entries 2 / 4 / 6 / 10 / 50 (prize = fee x1.5; a tie gives both their entry back).
-- Also includes: leave a contest that isn't full, and seeing others' teams from the lock (30 min before start from 6 Dec).
-- ONE file, safe to run again.

-- 1. teams: Team 1..4 per fan per match
alter table public.fantasy_match_teams add column if not exists team_no int not null default 1;
do $$ begin
  if exists (select 1 from pg_constraint where conrelid = 'public.fantasy_match_teams'::regclass and contype = 'p'
             and pg_get_constraintdef(oid) not ilike '%team_no%') then
    execute (select format('alter table public.fantasy_match_teams drop constraint %I', conname) from pg_constraint
             where conrelid = 'public.fantasy_match_teams'::regclass and contype = 'p');
    alter table public.fantasy_match_teams add primary key (user_id, match_id, team_no);
  end if;
end $$;
alter table public.fantasy_match_teams drop constraint if exists fmt_team_no;
alter table public.fantasy_match_teams add constraint fmt_team_no check (team_no between 1 and 4);

-- each contest entry says which team plays; normal contests: one entry per fan, LCL Battle: one per team used
alter table public.fantasy_contest_entries add column if not exists team_no int not null default 1;
do $$ begin
  if exists (select 1 from pg_constraint where conrelid = 'public.fantasy_contest_entries'::regclass and contype = 'p'
             and pg_get_constraintdef(oid) not ilike '%team_no%') then
    execute (select format('alter table public.fantasy_contest_entries drop constraint %I', conname) from pg_constraint
             where conrelid = 'public.fantasy_contest_entries'::regclass and contype = 'p');
    alter table public.fantasy_contest_entries add primary key (contest_id, user_id, team_no);
  end if;
end $$;

create or replace function public.fm_has_team(m text, t int) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.fantasy_match_teams where match_id = m and user_id = auth.uid() and team_no = t);
$$;

-- delete one of my teams (before the lock, and only if it isn't playing in a contest)
create or replace function public.delete_team(p_match text, p_team int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if now() >= public.lock_at(p_match) then raise exception 'The match has locked — teams can no longer be changed.'; end if;
  if exists (select 1 from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
             where f.match_id = p_match and f.size <> 100 and e.user_id = auth.uid() and e.team_no = p_team)
    then raise exception 'Team % is playing in a contest. Switch that contest to another team or leave it first.', p_team; end if;
  delete from public.fantasy_match_teams where match_id = p_match and user_id = auth.uid() and team_no = p_team;
end $$;

-- 2. LCL Battle follows the teams you use: every team that plays in at least one contest is in the LCL Battle
create or replace function public.fc_lcl_sync(m text, u uuid) returns void
language plpgsql security definer set search_path = public as $$
declare lc bigint;
begin
  if exists (select 1 from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
             where f.match_id = m and f.size <> 100 and e.user_id = u) then
    insert into public.fantasy_contests (match_id, size, fee) values (m, 100, 0) on conflict (match_id) where size = 100 do nothing;
  end if;
  select id into lc from public.fantasy_contests where match_id = m and size = 100;
  if lc is null then return; end if;
  delete from public.fantasy_contest_entries x where x.contest_id = lc and x.user_id = u
    and x.team_no not in (select e.team_no from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
                          where f.match_id = m and f.size <> 100 and e.user_id = u);
  insert into public.fantasy_contest_entries (contest_id, user_id, team_no)
    select distinct lc, u, e.team_no from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
    where f.match_id = m and f.size <> 100 and e.user_id = u
    on conflict do nothing;
  if not exists (select 1 from public.fantasy_contest_entries where contest_id = lc) then delete from public.fantasy_contests where id = lc; end if;
end $$;

create or replace function public.fc_lcl_trg() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; m text; sz int;
begin
  for r in select * from (select new.contest_id c, new.user_id u where tg_op <> 'DELETE' union all select old.contest_id, old.user_id where tg_op <> 'INSERT') x loop
    select match_id, size into m, sz from public.fantasy_contests where id = r.c;
    if m is not null and sz <> 100 then perform public.fc_lcl_sync(m, r.u); end if;
  end loop;
  return null;
end $$;
drop trigger if exists fce_lcl on public.fantasy_contest_entries;
create trigger fce_lcl after insert or update or delete on public.fantasy_contest_entries for each row execute function public.fc_lcl_trg();
drop function if exists public.fc_lcl_join();

-- 3a. entry levels: free matches have one level (0); from 6 Dec: 1, 3, 5, 10, 50 coins. Prize = base x fee.
create or replace function public.fc_tiers(m text) returns int[] language sql stable security definer set search_path = public as $$
  select case when coalesce(public.fc_fee(m), 1) > 0 then array[1, 3, 5, 10, 50] else array[0] end;
$$;
-- entry levels for one battle size (2-player battles only on paid matches)
create or replace function public.fc_tiers_s(m text, sz int) returns int[] language sql stable security definer set search_path = public as $$
  select case when sz = 2 then case when coalesce(public.fc_fee(m), 1) > 0 then array[2, 4, 6, 10, 50] else array[]::int[] end
              else public.fc_tiers(m) end;
$$;
create or replace function public.fc_prize2(sz int, fee int) returns int language sql immutable as $$
  select case when sz = 2 then floor(coalesce(fee, 0) * 1.5)::int else public.fc_prize(sz) * greatest(coalesce(fee, 0), 1) end;
$$;

drop function if exists public.contest_status(text);
create or replace function public.contest_status(p_match text)
returns table (size int, fee int, mine int, contests int, open_id bigint, open_filled int, in_open boolean, open_no int)
language sql stable security definer set search_path = public as $$
  with cnt as (select f.id, f.size, f.fee, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id) n,
                      exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid()) me,
                      row_number() over (partition by f.size, f.fee order by f.id)::int no
               from public.fantasy_contests f where f.match_id = p_match and f.code is null and f.size in (2, 3, 5, 10)),
       op as (select distinct on (size, fee) * from cnt where n < size order by size, fee, id)
  select s.s, t.t,
         (select count(*)::int from cnt where cnt.size = s.s and cnt.fee = t.t and cnt.me),
         (select count(*)::int from cnt where cnt.size = s.s and cnt.fee = t.t),
         op.id, coalesce(op.n, 0), coalesce(op.me, false), op.no
  from unnest(array[2, 3, 5, 10]) s(s) cross join lateral unnest(public.fc_tiers_s(p_match, s.s)) t(t)
  left join op on op.size = s.s and op.fee = t.t
  where auth.uid() is not null
  order by s.s, t.t;
$$;

-- 3. joining with a chosen team
drop function if exists public.join_contest(text, int);
drop function if exists public.join_contest(text, int, int);
create or replace function public.join_contest(p_match text, p_size int, p_team int default 1, p_fee int default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare c bigint; vf int := coalesce(p_fee, (public.fc_tiers_s(p_match, p_size))[1]); mine int; total int; me_in boolean; k int;
begin
  if p_size not in (2, 3, 5, 10) then raise exception 'Choose a 2, 3, 5 or 10 player contest.'; end if;
  if vf is null or not (vf = any (public.fc_tiers_s(p_match, p_size))) then raise exception 'That entry is not available for this battle.'; end if;
  if not public.fc_can_enter(p_match) or not public.fm_has_team(p_match, p_team) then raise exception 'Save your team first (players, captain and vice-captain). Contests close when the match locks.'; end if;
  if now() >= public.lock_at(p_match) then raise exception 'The match has locked.'; end if;
  perform pg_advisory_xact_lock(hashtext(p_match || ':' || p_size));
  select count(*) into mine from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
    where f.match_id = p_match and f.size = p_size and f.fee = vf and f.code is null and e.user_id = auth.uid();
  if mine >= 4 then raise exception 'You can join up to 4 %-player contests of this entry per match.', p_size; end if;
  select f.id, f.fee, exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid()),
         (select count(*) from public.fantasy_contests g where g.match_id = f.match_id and g.size = f.size and g.fee = f.fee and g.code is null and g.id <= f.id)
    into c, vf, me_in, k
    from public.fantasy_contests f
    where f.match_id = p_match and f.size = p_size and f.fee = coalesce(p_fee, (public.fc_tiers_s(p_match, p_size))[1]) and f.code is null
      and (select count(*) from public.fantasy_contest_entries e where e.contest_id = f.id) < f.size
    order by f.id limit 1;
  vf := coalesce(vf, p_fee, (public.fc_tiers_s(p_match, p_size))[1]);
  if c is not null and me_in then raise exception 'You are in %-player contest #% already. The next one opens when #% is full.', p_size, k, k; end if;
  if c is null then
    select count(*) into total from public.fantasy_contests where match_id = p_match and size = p_size and fee = vf and code is null;
    if total >= 10 then raise exception 'All 10 %-player contests of this entry are full.', p_size; end if;
    insert into public.fantasy_contests (match_id, size, created_by, fee) values (p_match, p_size, auth.uid(), vf) returning id into c;
  end if;
  if vf > 0 then perform public.coin_move(auth.uid(), -vf, 'contest', c); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id, team_no) values (c, auth.uid(), p_team);
  return c;
end $$;

drop function if exists public.create_challenge(text, int);
drop function if exists public.create_challenge(text, int, int);
create or replace function public.create_challenge(p_match text, p_size int, p_team int default 1, p_fee int default null) returns text
language plpgsql security definer set search_path = public as $$
declare c bigint; k text; vf int := coalesce(p_fee, (public.fc_tiers_s(p_match, p_size))[1]);
begin
  if p_size not in (2, 3, 5, 10) then raise exception 'Choose 2, 3, 5 or 10 players.'; end if;
  if vf is null or not (vf = any (public.fc_tiers_s(p_match, p_size))) then raise exception 'That entry is not available for this challenge.'; end if;
  if not public.fc_can_enter(p_match) or not public.fm_has_team(p_match, p_team) then raise exception 'Save your team first. Contests close when the match locks.'; end if;
  if now() >= public.lock_at(p_match) then raise exception 'The match has locked.'; end if;
  if (select count(*) from public.fantasy_contests where match_id = p_match and created_by = auth.uid() and code is not null) >= 5 then raise exception 'You can create up to 5 challenges per match.'; end if;
  loop
    k := upper(substr(translate(md5(random()::text || clock_timestamp()::text), '01', 'XY'), 1, 6));
    exit when length(k) = 6 and not exists (select 1 from public.fantasy_contests where code = k);
  end loop;
  insert into public.fantasy_contests (match_id, size, code, created_by, fee) values (p_match, p_size, k, auth.uid(), vf) returning id into c;
  if vf > 0 then perform public.coin_move(auth.uid(), -vf, 'challenge', c); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id, team_no) values (c, auth.uid(), p_team);
  return k;
end $$;

drop function if exists public.join_challenge(text);
create or replace function public.join_challenge(p_code text, p_team int default 1) returns text
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests;
begin
  select * into f from public.fantasy_contests where code = upper(trim(p_code));
  if f.id is null then raise exception 'That challenge code was not found.'; end if;
  if not public.fc_can_enter(f.match_id) or not public.fm_has_team(f.match_id, p_team) then raise exception 'Save your team for this match first. Challenges close when the match locks.'; end if;
  if now() >= public.lock_at(f.match_id) then raise exception 'The match has locked.'; end if;
  perform pg_advisory_xact_lock(f.id);
  if exists (select 1 from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid()) then return f.match_id; end if;
  if (select count(*) from public.fantasy_contest_entries where contest_id = f.id) >= f.size then raise exception 'This challenge is already full.'; end if;
  if f.fee > 0 then perform public.coin_move(auth.uid(), -f.fee, 'challenge', f.id); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id, team_no) values (f.id, auth.uid(), p_team);
  return f.match_id;
end $$;

-- play a different one of my teams in a contest (until the lock)
create or replace function public.switch_contest_team(p_contest bigint, p_team int) returns void
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests;
begin
  select * into f from public.fantasy_contests where id = p_contest;
  if f.id is null or f.size = 100 then raise exception 'Contest not found.'; end if;
  if now() >= public.lock_at(f.match_id) then raise exception 'The match has locked — contests can no longer be changed.'; end if;
  if not public.fm_has_team(f.match_id, p_team) then raise exception 'Save Team % first.', p_team; end if;
  update public.fantasy_contest_entries set team_no = p_team where contest_id = f.id and user_id = auth.uid();
  if not found then raise exception 'You are not in this contest.'; end if;
end $$;

-- 4. leave a contest that isn't full yet (paid entries refunded)
create or replace function public.leave_contest(p_contest bigint) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int;
begin
  select * into f from public.fantasy_contests where id = p_contest;
  if f.id is null or f.size = 100 then raise exception 'Contest not found.'; end if;
  if not exists (select 1 from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid()) then raise exception 'You are not in this contest.'; end if;
  if now() >= public.lock_at(f.match_id) then raise exception 'The match has locked — contests can no longer be changed.'; end if;
  perform pg_advisory_xact_lock(hashtext(f.match_id || ':' || f.size));
  select count(*) into n from public.fantasy_contest_entries where contest_id = f.id;
  if n >= f.size then raise exception 'This contest is full, so you can''t leave it.'; end if;
  if f.code is not null and f.created_by = auth.uid() and n > 1 then raise exception 'You created this challenge and friends have joined, so you can''t leave it.'; end if;
  delete from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid();
  if f.fee > 0 then perform public.coin_move(auth.uid(), f.fee, 'refund', f.id); end if;
  if n = 1 then delete from public.fantasy_contests where id = f.id; end if;
  return f.fee;
end $$;

-- 5. selection %: how many teams picked each player, and as captain / vice-captain (numbers only, never who)
create or replace function public.pick_stats(p_match text)
returns table (player text, sel int, cap int, vc int, teams int)
language sql stable security definer set search_path = public as $$
  with t as (select players || coalesce(subs, '{}') pl, captain, vice from public.fantasy_match_teams where match_id = p_match),
       n as (select count(*)::int c from t)
  select x.p, count(*)::int, count(*) filter (where x.p = t.captain)::int, count(*) filter (where x.p = t.vice)::int, (select c from n)
  from t, unnest(t.pl) x(p)
  where auth.uid() is not null
  group by x.p;
$$;

-- 6. results & reveals (teams visible from the lock), now per team
drop function if exists public.games_fantasy();
create or replace function public.games_fantasy()
returns table (who text, name text, is_me boolean, match_id text, players text[], captain text, vice text, subs text[], team_no int)
language sql stable security definer set search_path = public as $$
  select md5(f.user_id::text), split_part(coalesce(pr.full_name, 'Member'), ' ', 1), f.user_id = auth.uid(),
         f.match_id, f.players, f.captain, f.vice, f.subs, f.team_no
  from public.fantasy_match_teams f
  join public.prediction_matches m on m.match_id = f.match_id
  left join public.profiles pr on pr.id = f.user_id
  where now() >= public.lock_at(m.match_id) and public.is_active() and not coalesce(pr.blocked, false)
$$;

drop function if exists public.contest_board();
create or replace function public.contest_board()
returns table (match_id text, contest_id bigint, size int, is_private boolean, no int, settled boolean, who text, name text, is_me boolean,
               players text[], subs text[], captain text, vice text, team_no int, fee int)
language sql stable security definer set search_path = public as $$
  with fc as (select f.*, row_number() over (partition by f.match_id, f.size, f.fee, f.code is null order by f.id)::int no
              from public.fantasy_contests f join public.prediction_matches m on m.match_id = f.match_id
              where now() >= public.lock_at(m.match_id) and m.starts_at > now() - interval '14 days')
  select fc.match_id, fc.id, fc.size, fc.code is not null, fc.no, fc.settled_at is not null, md5(e.user_id::text),
         split_part(coalesce(p.full_name, 'Member'), ' ', 1), e.user_id = auth.uid(), t.players, t.subs, t.captain, t.vice, e.team_no, fc.fee
  from fc join public.fantasy_contest_entries e on e.contest_id = fc.id
  left join public.profiles p on p.id = e.user_id
  left join public.fantasy_match_teams t on t.match_id = fc.match_id and t.user_id = e.user_id and t.team_no = e.team_no
  where auth.uid() is not null and public.is_active()
  order by fc.match_id, fc.size, fc.id;
$$;

drop function if exists public.my_contests();
create or replace function public.my_contests()
returns table (contest_id bigint, match_id text, size int, code text, is_private boolean, who text, name text, is_me boolean, members int, fee int, settled boolean, no int, team_no int)
language sql stable security definer set search_path = public as $$
  select f.id, f.match_id, f.size, f.code, f.code is not null, md5(e.user_id::text), split_part(coalesce(p.full_name, 'Member'), ' ', 1), e.user_id = auth.uid(),
         (select count(*)::int from public.fantasy_contest_entries x where x.contest_id = f.id), f.fee, f.settled_at is not null,
         (select count(*)::int from public.fantasy_contests g where g.match_id = f.match_id and g.size = f.size and g.fee = f.fee and (g.code is null) = (f.code is null) and g.id <= f.id),
         e.team_no
  from public.fantasy_contests f
  join public.fantasy_contest_entries e on e.contest_id = f.id
  left join public.profiles p on p.id = e.user_id
  where f.id in (select contest_id from public.fantasy_contest_entries where user_id = auth.uid())
  order by f.id, e.joined_at;
$$;

-- 7. payouts score the team that was entered; one prize per fan per contest
create or replace function public.settle_core(p_match text, p_points jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int := 0; r record;
begin
  for f in select * from public.fantasy_contests where match_id = p_match and settled_at is null for update loop
    if (select count(*) from public.fantasy_contest_entries where contest_id = f.id) < least(f.size, 3) then
      if f.fee > 0 then for r in select distinct user_id from public.fantasy_contest_entries where contest_id = f.id loop
        perform public.coin_move(r.user_id, f.fee, 'refund', f.id);
      end loop; end if;
    elsif f.size = 2 and (select count(distinct coalesce(public.fm_score(t.players, t.subs, t.captain, t.vice, p_points), 0))
                          from public.fantasy_contest_entries e left join public.fantasy_match_teams t on t.match_id = f.match_id and t.user_id = e.user_id and t.team_no = e.team_no
                          where e.contest_id = f.id) = 1 then
      for r in select distinct user_id from public.fantasy_contest_entries where contest_id = f.id loop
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

grant execute on function public.contest_status(text), public.fc_tiers(text), public.fc_tiers_s(text, int), public.join_contest(text, int, int, int), public.create_challenge(text, int, int, int), public.join_challenge(text, int),
  public.switch_contest_team(bigint, int), public.leave_contest(bigint), public.delete_team(text, int), public.pick_stats(text),
  public.games_fantasy(), public.contest_board(), public.my_contests(), public.fm_has_team(text, int) to authenticated;

-- ── Optional email at sign-up: members who skip email get a private placeholder
--    address (m<digits>@members.lcl-league.netlify.app). Confirm it automatically
--    so they can sign in straight away with mobile + password.
create or replace function public.lcl_autoconfirm_nomail() returns trigger
language plpgsql security definer set search_path = public, auth as $$
begin
  if lower(new.email) like '%@members.lcl-league.netlify.app' and new.email_confirmed_at is null then
    new.email_confirmed_at := now();
  end if;
  return new;
end $$;
drop trigger if exists lcl_autoconfirm_nomail on auth.users;
create trigger lcl_autoconfirm_nomail before insert or update on auth.users
  for each row execute function public.lcl_autoconfirm_nomail();
