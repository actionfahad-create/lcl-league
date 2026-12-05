-- LCL S09 Gold coins (virtual, free, no cash value, cannot be bought or cashed out).
--  * 10 gold coins on first sign-in, +1 login bonus every 10 hours.
--  * Gold contests: 3/5/10-player battles and private challenges cost 1 gold coin (matches from 6 Dec 2026 IST; earlier matches free).
--  * Each contest winner (ties too) gets 2 gold coins. A paid contest nobody else joined is refunded.
--  * Diamonds: separate balance, 0 for everyone, for admin-hosted contests later. Safe to run again.

create table if not exists public.lcl_wallets (
  user_id       uuid primary key references public.profiles(id) on delete cascade,
  coins         int  not null default 0 check (coins >= 0),
  last_bonus_at timestamptz,
  diamonds      int  not null default 0,
  created_at    timestamptz not null default now()
);
create table if not exists public.lcl_coin_log (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  delta      int  not null,
  reason     text not null,          -- welcome, bonus, challenge, refund, win
  contest_id bigint,
  created_at timestamptz not null default now()
);
create index if not exists lcl_coin_log_user on public.lcl_coin_log(user_id, id desc);
alter table public.lcl_wallets enable row level security;
alter table public.lcl_coin_log enable row level security;
drop policy if exists w_admin on public.lcl_wallets;
create policy w_admin on public.lcl_wallets for select to authenticated using (public.is_admin());
drop policy if exists cl_admin on public.lcl_coin_log;
create policy cl_admin on public.lcl_coin_log for select to authenticated using (public.is_admin());

alter table public.fantasy_contests add column if not exists fee int not null default 0;
alter table public.fantasy_contests add column if not exists settled_at timestamptz;
alter table public.lcl_wallets add column if not exists diamonds int not null default 0;

-- entry fee in gold coins for a match: free for matches before 6 Dec 2026 (IST), 1 coin from then on
create or replace function public.fc_fee(m text) returns int
language sql stable security definer set search_path = public as $$
  select case when starts_at >= timestamptz '2026-12-06 00:00:00+05:30' then 1 else 0 end from public.prediction_matches where match_id = m;
$$;

-- internal: move coins (raises if not enough)
create or replace function public.coin_move(u uuid, d int, why text, c bigint) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.lcl_wallets (user_id, coins, last_bonus_at) values (u, 0, now()) on conflict (user_id) do nothing;
  update public.lcl_wallets set coins = coins + d where user_id = u and coins + d >= 0 returning coins into n;
  if n is null then raise exception 'You need % gold coin% for this. You get 1 free coin every 10 hours.', -d, case when d = -1 then '' else 's' end; end if;
  insert into public.lcl_coin_log (user_id, delta, reason, contest_id) values (u, d, why, c);
  return n;
end $$;
revoke all on function public.coin_move(uuid, int, text, bigint) from public, anon, authenticated;

-- My wallet. First call gives the 10-coin welcome; later calls add 1 coin if 10 hours have passed since the last bonus.
drop function if exists public.my_wallet();
create or replace function public.my_wallet()
returns table (coins int, next_bonus_at timestamptz, welcome boolean, bonus int, diamonds int)
language plpgsql security definer set search_path = public as $$
declare w public.lcl_wallets; is_new boolean := false; b int := 0;
begin
  if auth.uid() is null or not public.is_active() then return; end if;
  perform pg_advisory_xact_lock(hashtext('wallet:' || auth.uid()));
  select * into w from public.lcl_wallets where user_id = auth.uid();
  if w.user_id is null then
    insert into public.lcl_wallets (user_id, coins, last_bonus_at) values (auth.uid(), 0, now());
    perform public.coin_move(auth.uid(), 10, 'welcome', null); is_new := true;
  elsif w.last_bonus_at is null or now() - w.last_bonus_at >= interval '10 hours' then
    update public.lcl_wallets set last_bonus_at = now() where user_id = auth.uid();
    perform public.coin_move(auth.uid(), 1, 'bonus', null); b := 1;
  end if;
  return query select x.coins, x.last_bonus_at + interval '10 hours', is_new, b, x.diamonds from public.lcl_wallets x where x.user_id = auth.uid();
end $$;

-- My last 30 coin moves
create or replace function public.my_coin_log()
returns table (delta int, reason text, contest_id bigint, match_id text, code text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select l.delta, l.reason, l.contest_id, f.match_id, f.code, l.created_at
  from public.lcl_coin_log l left join public.fantasy_contests f on f.id = l.contest_id
  where l.user_id = auth.uid() order by l.id desc limit 30;
$$;

-- Richest members (first names)
create or replace function public.coins_board()
returns table (name text, coins int, is_me boolean)
language sql stable security definer set search_path = public as $$
  select split_part(coalesce(p.full_name, 'Member'), ' ', 1), w.coins, w.user_id = auth.uid()
  from public.lcl_wallets w join public.profiles p on p.id = w.user_id
  where public.is_active() and not coalesce(p.blocked, false)
  order by w.coins desc, w.created_at limit 20;
$$;

-- Gold challenge: costs 1 coin to create
create or replace function public.create_challenge(p_match text, p_size int) returns text
language plpgsql security definer set search_path = public as $$
declare c bigint; k text; fee int := coalesce(public.fc_fee(p_match), 1);
begin
  if p_size not in (2, 3, 5, 10) then raise exception 'Choose 2, 3, 5 or 10 players.'; end if;
  if not public.fc_can_enter(p_match) then raise exception 'Save your team first. Contests close when the match starts.'; end if;
  if (select count(*) from public.fantasy_contests where match_id = p_match and created_by = auth.uid() and code is not null) >= 5 then raise exception 'You can create up to 5 challenges per match.'; end if;
  loop
    k := upper(substr(translate(md5(random()::text || clock_timestamp()::text), '01', 'XY'), 1, 6));
    exit when length(k) = 6 and not exists (select 1 from public.fantasy_contests where code = k);
  end loop;
  insert into public.fantasy_contests (match_id, size, code, created_by, fee) values (p_match, p_size, k, auth.uid(), fee) returning id into c;
  if fee > 0 then perform public.coin_move(auth.uid(), -fee, 'challenge', c); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (c, auth.uid());
  return k;
end $$;

-- Quick join a 3/5/10-player Gold battle (1 coin from 6 Dec; free before)
create or replace function public.join_contest(p_match text, p_size int) returns bigint
language plpgsql security definer set search_path = public as $$
declare c bigint; fee int;
begin
  if p_size not in (3, 5, 10) then raise exception 'Choose a 3, 5 or 10 player contest.'; end if;
  if not public.fc_can_enter(p_match) then raise exception 'Save your team first. Contests close when the match starts.'; end if;
  perform pg_advisory_xact_lock(hashtext(p_match || ':' || p_size));
  if exists (select 1 from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
    where f.match_id = p_match and f.size = p_size and f.code is null and e.user_id = auth.uid()) then raise exception 'You are already in a % player contest for this match.', p_size; end if;
  select f.id, f.fee into c, fee from public.fantasy_contests f
    where f.match_id = p_match and f.size = p_size and f.code is null
      and (select count(*) from public.fantasy_contest_entries e where e.contest_id = f.id) < f.size
    order by f.id limit 1;
  if c is null then fee := coalesce(public.fc_fee(p_match), 1);
    insert into public.fantasy_contests (match_id, size, created_by, fee) values (p_match, p_size, auth.uid(), fee) returning id into c; end if;
  if fee > 0 then perform public.coin_move(auth.uid(), -fee, 'contest', c); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (c, auth.uid());
  return c;
end $$;

-- contest cards now also say the entry fee
drop function if exists public.contest_status(text);
create or replace function public.contest_status(p_match text)
returns table (size int, joined boolean, contest_id bigint, filled int, contests int, fee int)
language sql stable security definer set search_path = public as $$
  with mine as (select f.size, f.id from public.fantasy_contests f join public.fantasy_contest_entries e on e.contest_id = f.id
                where f.match_id = p_match and f.code is null and e.user_id = auth.uid()),
       cnt as (select f.id, f.size, f.fee, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id) n
               from public.fantasy_contests f where f.match_id = p_match and f.code is null)
  select s, exists (select 1 from mine where mine.size = s),
         coalesce((select id from mine where mine.size = s), (select id from cnt where cnt.size = s and n < s order by id limit 1)),
         coalesce((select n from cnt where cnt.id = (select id from mine where mine.size = s)), (select n from cnt where cnt.size = s and n < s order by id limit 1), 0),
         (select count(*)::int from cnt where cnt.size = s),
         coalesce((select fee from cnt where cnt.size = s and n < s order by id limit 1), public.fc_fee(p_match), 1)
  from unnest(array[3, 5, 10]) s
  where auth.uid() is not null;
$$;

-- Join a Gold challenge with its code: costs 1 coin
create or replace function public.join_challenge(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests;
begin
  select * into f from public.fantasy_contests where code = upper(trim(p_code));
  if f.id is null then raise exception 'That challenge code was not found.'; end if;
  if not public.fc_can_enter(f.match_id) then raise exception 'Save your team for this match first. Challenges close when the match starts.'; end if;
  perform pg_advisory_xact_lock(f.id);
  if exists (select 1 from public.fantasy_contest_entries where contest_id = f.id and user_id = auth.uid()) then return f.match_id; end if;
  if (select count(*) from public.fantasy_contest_entries where contest_id = f.id) >= f.size then raise exception 'This challenge is already full.'; end if;
  if f.fee > 0 then perform public.coin_move(auth.uid(), -f.fee, 'challenge', f.id); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (f.id, auth.uid());
  return f.match_id;
end $$;

-- Challenge info now also says the entry fee
drop function if exists public.challenge_info(text);
create or replace function public.challenge_info(p_code text)
returns table (match_id text, size int, filled int, creator text, fee int)
language sql stable security definer set search_path = public as $$
  select f.match_id, f.size, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id),
         split_part(coalesce(p.full_name, 'Member'), ' ', 1), f.fee
  from public.fantasy_contests f left join public.profiles p on p.id = f.created_by
  where f.code = upper(trim(p_code)) and auth.uid() is not null;
$$;

-- my_contests now also says the fee and whether it is settled
drop function if exists public.my_contests();
create or replace function public.my_contests()
returns table (contest_id bigint, match_id text, size int, code text, is_private boolean, who text, name text, is_me boolean, members int, fee int, settled boolean)
language sql stable security definer set search_path = public as $$
  select f.id, f.match_id, f.size, f.code, f.code is not null, md5(e.user_id::text), split_part(coalesce(p.full_name, 'Member'), ' ', 1), e.user_id = auth.uid(),
         (select count(*)::int from public.fantasy_contest_entries x where x.contest_id = f.id), f.fee, f.settled_at is not null
  from public.fantasy_contests f
  join public.fantasy_contest_entries e on e.contest_id = f.id
  left join public.profiles p on p.id = e.user_id
  where f.id in (select contest_id from public.fantasy_contest_entries where user_id = auth.uid())
  order by f.id, e.joined_at;
$$;

-- Admin: which started matches still have unsettled Gold challenges
create or replace function public.unsettled_matches() returns setof text
language sql stable security definer set search_path = public as $$
  select distinct f.match_id from public.fantasy_contests f join public.prediction_matches m on m.match_id = f.match_id
  where public.is_admin() and f.settled_at is null and now() >= m.starts_at;
$$;

-- Admin: pay out a match's contests (battles and challenges). p_points = {"player_id": base points, ...} from the website scorecard.
-- Captain 2x, vice-captain 1.5x (same as the website). Every top scorer (ties too) gets 2 coins.
-- A challenge with only its creator is refunded. Runs once per challenge.
create or replace function public.settle_contests(p_match text, p_points jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int := 0; r record;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  for f in select * from public.fantasy_contests where match_id = p_match and settled_at is null for update loop
    if (select count(*) from public.fantasy_contest_entries where contest_id = f.id) < 2 then
      if f.fee > 0 then for r in select user_id from public.fantasy_contest_entries where contest_id = f.id loop
        perform public.coin_move(r.user_id, f.fee, 'refund', f.id);
      end loop; end if;
    else
      for r in with sc as (
          select e.user_id, coalesce((select sum(round(coalesce((p_points ->> pl)::numeric, 0) *
                   case when pl = t.captain then 2 when pl = t.vice then 1.5 else 1 end, 1)) from unnest(t.players) pl), 0) pts
          from public.fantasy_contest_entries e
          left join public.fantasy_match_teams t on t.match_id = f.match_id and t.user_id = e.user_id
          where e.contest_id = f.id)
        select user_id from sc where pts = (select max(pts) from sc) loop
        perform public.coin_move(r.user_id, 2, 'win', f.id);
      end loop;
    end if;
    update public.fantasy_contests set settled_at = now() where id = f.id; n := n + 1;
  end loop;
  return n;
end $$;

grant execute on function public.join_contest(text, int), public.contest_status(text), public.my_wallet(), public.my_coin_log(), public.coins_board(), public.create_challenge(text, int),
  public.join_challenge(text), public.challenge_info(text), public.my_contests(), public.unsettled_matches(), public.settle_contests(text, jsonb) to authenticated;
