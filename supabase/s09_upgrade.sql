-- LCL Season 09 upgrade (8 Dec 2026). ONE file, safe to run again.
--  1. Coins with 4 decimals (1.0000)          5. Flexible contests: 75% prize pool, top half paid, min 2 fans
--  2. Gold mining: 0.2083 coin / hour, max 10  6. Team-specific substitutes (Team A sub for Team A only)
--  3. Daily login record + reward pools        7. Live reward ticker, fan activity, notifications, survey
--     (birthday/anniversary 50, compensation 100, Christmas 50, New Year 30, season leaderboard 200)
--  4. Rewards & transparency (everyone can see every pool, its eligible fans and the maths)

-- ───────────────────────── 1. decimals ─────────────────────────
alter table public.lcl_wallets   alter column coins type numeric(14,4);
alter table public.lcl_coin_log  alter column delta type numeric(14,4);
alter table public.lcl_gifts     alter column coins type numeric(14,4);
alter table public.lcl_gifts     drop constraint if exists lcl_gifts_coins;
alter table public.lcl_gifts     add constraint lcl_gifts_coins check (coins > 0);
alter table public.lcl_wallets   add column if not exists mine_from timestamptz;
update public.lcl_wallets set mine_from = coalesce(last_bonus_at, now()) where mine_from is null;

drop function if exists public.coin_move(uuid, int, text, bigint);
create or replace function public.coin_move(u uuid, d numeric, why text, c bigint) returns numeric
language plpgsql security definer set search_path = public as $$
declare n numeric;
begin
  d := round(d, 4);
  if d = 0 then return (select coins from public.lcl_wallets where user_id = u); end if;
  insert into public.lcl_wallets (user_id, coins, last_bonus_at, mine_from) values (u, 0, now(), now()) on conflict (user_id) do nothing;
  update public.lcl_wallets set coins = coins + d where user_id = u and coins + d >= 0 returning coins into n;
  if n is null then raise exception 'You need % gold coins for this. Claim your mined gold or win a battle to get more.', to_char(-d, 'FM999990.0000'); end if;
  insert into public.lcl_coin_log (user_id, delta, reason, contest_id) values (u, d, why, c);
  return n;
end $$;
revoke all on function public.coin_move(uuid, numeric, text, bigint) from public, anon, authenticated;

-- ───────────────────────── 3a. daily logins ─────────────────────────
create table if not exists public.lcl_logins (
  user_id uuid not null references public.profiles(id) on delete cascade,
  day date not null, first_at timestamptz not null default now(), last_at timestamptz not null default now(),
  primary key (user_id, day));
alter table public.lcl_logins enable row level security;
create index if not exists lcl_logins_day on public.lcl_logins(day);
create or replace function public.lcl_ist(t timestamptz default now()) returns date language sql stable as $$ select (t at time zone 'Asia/Kolkata')::date $$;

-- backfill days a member was clearly on the site (coins, gifts, predictions, fantasy teams) since 25 Nov
insert into public.lcl_logins (user_id, day, first_at, last_at)
select user_id, public.lcl_ist(t), min(t), max(t) from (
  select user_id, created_at t from public.lcl_coin_log
  union all select user_id, created_at from public.lcl_gifts
  union all select user_id, updated_at from public.fantasy_match_teams
  union all select user_id, created_at from public.lcl_wallets
  union all select p.user_id, (to_jsonb(p) ->> 'created_at')::timestamptz from public.predictions p
  union all select p.user_id, (to_jsonb(p) ->> 'updated_at')::timestamptz from public.predictions p
  union all select u.id, u.last_sign_in_at from auth.users u join public.profiles pr on pr.id = u.id
) x where t is not null and t >= '2026-11-25' and user_id in (select id from public.profiles)
group by user_id, public.lcl_ist(t)
on conflict (user_id, day) do nothing;

create or replace function public.lcl_touch() returns void language sql security definer set search_path = public as $$
  insert into public.lcl_logins (user_id, day) values (auth.uid(), public.lcl_ist())
  on conflict (user_id, day) do update set last_at = now();
$$;

-- ───────────────────────── 3b. reward pools ─────────────────────────
create table if not exists public.lcl_pools (
  id text primary key, kind text not null, title text not null, note text,
  amount numeric(14,4) not null check (amount >= 0),
  start_day date, end_day date, pay_day date,        -- eligible if logged in between start and end (IST); paid from pay_day
  weighted boolean not null default false,           -- true: every login day counts as one entry
  enabled boolean not null default true, created_at timestamptz not null default now());
alter table public.lcl_pools enable row level security;
create table if not exists public.lcl_pool_claims (
  pool_id text not null references public.lcl_pools(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  amount numeric(14,4) not null, entries int not null default 1, created_at timestamptz not null default now(),
  primary key (pool_id, user_id));
alter table public.lcl_pool_claims enable row level security;

insert into public.lcl_pools (id, kind, title, note, amount, start_day, end_day, pay_day, weighted) values
 ('tpl-celebration', 'template', 'Birthday & anniversary pool (each day)', 'Pool for every member birthday or wedding anniversary', 50, null, null, null, false),
 ('comp-2026-12', 'compensation', '⚠️ Compensation reward', 'Results for 5, 6 and 7 Dec were delayed. Every day you logged in on 5, 6 or 7 Dec is one entry.', 100, '2026-12-05', '2026-12-07', '2026-12-08', true),
 ('xmas-2026', 'christmas', '🎄 Christmas gift', 'Log in at least once between 18 and 24 Dec. Shared equally on 25 Dec.', 50, '2026-12-18', '2026-12-24', '2026-12-25', false),
 ('newyear-2027', 'newyear', '🎆 New Year reward', 'Log in at least once between 25 and 31 Dec. Shared equally on 1 Jan.', 30, '2026-12-25', '2026-12-31', '2027-01-01', false),
 ('season-lb-s09', 'leaderboard', '🏆 Season leaderboard prizes', 'Shared after the Season 09 final by final leaderboard rank: the last place gets 1 share, the next 2 shares, and so on, so 1st gets the most.', 200, null, null, null, false)
on conflict (id) do nothing;

-- a pool for every celebration day (birthday / anniversary): log in that day, share paid from the next day
create or replace function public.lcl_cel_pools(d date default public.lcl_ist()) returns void
language plpgsql security definer set search_path = public as $$
declare b text; a text; amt numeric := (select amount from public.lcl_pools where id = 'tpl-celebration');
  en boolean := coalesce((select enabled from public.lcl_pools where id = 'tpl-celebration'), true);
begin
  if d < '2026-12-08' or not en then return; end if;   -- pools start with the 8 Dec upgrade
  select string_agg(name, ' & ' order by name) filter (where kind = 'bday'), string_agg(name, ' & ' order by name) filter (where kind = 'anniv')
    into b, a from public.lcl_celebrations where md = to_char(d, 'MM-DD');
  if b is not null then insert into public.lcl_pools (id, kind, title, note, amount, start_day, end_day, pay_day)
    values ('bday-' || d, 'birthday', '🎂 ' || b || '''s birthday', 'Everyone who logs in on ' || to_char(d, 'FMDD Mon') || ' shares the pool equally. Paid from the next day.', amt, d, d, d + 1) on conflict (id) do nothing; end if;
  if a is not null then insert into public.lcl_pools (id, kind, title, note, amount, start_day, end_day, pay_day)
    values ('anniv-' || d, 'anniversary', '💍 ' || a || '''s wedding anniversary', 'Everyone who logs in on ' || to_char(d, 'FMDD Mon') || ' shares the pool equally. Paid from the next day.', amt, d, d, d + 1) on conflict (id) do nothing; end if;
end $$;

-- entries per member for a pool
create or replace function public.lcl_pool_entries(p public.lcl_pools) returns table (user_id uuid, entries int)
language sql stable security definer set search_path = public as $$
  select l.user_id, case when p.weighted then count(*)::int else 1 end
  from public.lcl_logins l join public.profiles pr on pr.id = l.user_id and not coalesce(pr.blocked, false)
  where p.start_day is not null and l.day between p.start_day and p.end_day group by l.user_id;
$$;

-- pay my share of every pool that is due (called on every visit)
create or replace function public.claim_pools() returns numeric
language plpgsql security definer set search_path = public as $$
declare p public.lcl_pools; mine int; tot int; share numeric(14,4); total numeric(14,4) := 0;
begin
  if auth.uid() is null or not public.is_active() then return 0; end if;
  perform public.lcl_touch(); perform public.lcl_cel_pools();
  for p in select * from public.lcl_pools where enabled and kind <> 'template' and kind <> 'leaderboard' and pay_day is not null and pay_day <= public.lcl_ist() loop
    if exists (select 1 from public.lcl_pool_claims where pool_id = p.id and user_id = auth.uid()) then continue; end if;
    select e.entries into mine from public.lcl_pool_entries(p) e where e.user_id = auth.uid();
    if coalesce(mine, 0) = 0 then continue; end if;
    select sum(e.entries) into tot from public.lcl_pool_entries(p) e;
    share := floor(p.amount * mine / tot * 10000) / 10000;
    perform pg_advisory_xact_lock(hashtext('pool:' || p.id || auth.uid()));
    insert into public.lcl_pool_claims (pool_id, user_id, amount, entries) values (p.id, auth.uid(), share, mine) on conflict do nothing;
    if found then
      perform public.coin_move(auth.uid(), share, p.kind, null);
      insert into public.lcl_gifts (user_id, coins, kind, message)
        values (auth.uid(), share, case when p.kind in ('birthday', 'anniversary') then p.kind else 'gift' end,
          p.title || ' — your share: ' || to_char(share, 'FM999990.0000') || ' gold coins (' || mine || ' of ' || tot || ' entries in a ' || to_char(p.amount, 'FM999990.0000') || ' coin pool).');
      total := total + share;
    end if;
  end loop;
  return total;
end $$;

-- every pool with its live maths (public: transparency)
create or replace function public.rewards_overview()
returns table (id text, kind text, title text, note text, amount numeric, start_day date, end_day date, pay_day date, weighted boolean, enabled boolean,
               status text, fans int, entries int, my_entries int, my_projected numeric, my_paid numeric, paid_total numeric, paid_fans int)
language sql stable security definer set search_path = public as $$
  select p.id, p.kind, p.title, p.note, p.amount, p.start_day, p.end_day, p.pay_day, p.weighted, p.enabled,
    case when not p.enabled then 'off' when p.kind = 'template' then 'template' when p.kind = 'leaderboard' then 'season'
         when p.start_day > public.lcl_ist() then 'upcoming' when public.lcl_ist() <= p.end_day then 'open'
         when p.pay_day > public.lcl_ist() then 'waiting' else 'paying' end,
    coalesce(e.fans, 0), coalesce(e.entries, 0), coalesce(m.entries, 0),
    case when coalesce(e.entries, 0) > 0 and coalesce(m.entries, 0) > 0 then (floor(p.amount * m.entries / e.entries * 10000) / 10000)::numeric(14,4) else 0 end,
    c.amount, coalesce(t.amount, 0), coalesce(t.n, 0)
  from public.lcl_pools p
  left join lateral (select count(*)::int fans, sum(x.entries)::int entries from public.lcl_pool_entries(p) x) e on true
  left join lateral (select x.entries from public.lcl_pool_entries(p) x where x.user_id = auth.uid()) m on true
  left join public.lcl_pool_claims c on c.pool_id = p.id and c.user_id = auth.uid()
  left join lateral (select sum(amount) amount, count(*)::int n from public.lcl_pool_claims where pool_id = p.id) t on true
  where auth.uid() is not null and public.is_active()
  order by coalesce(p.pay_day, '2099-01-01') desc, p.created_at;
$$;

-- admin: change a pool, see who is eligible
create or replace function public.admin_pool_set(p_id text, p_amount numeric, p_enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_amount < 0 or p_amount > 100000 then raise exception 'Amount must be between 0 and 100000.'; end if;
  if exists (select 1 from public.lcl_pool_claims where pool_id = p_id) and p_amount <> (select amount from public.lcl_pools where id = p_id)
    then raise exception 'Shares of this pool were already paid, so its amount can no longer change.'; end if;
  update public.lcl_pools set amount = round(p_amount, 4), enabled = p_enabled where id = p_id;
end $$;
create or replace function public.admin_pool_add(p_title text, p_kind text, p_amount numeric, p_start date, p_end date, p_pay date, p_weighted boolean, p_note text) returns text
language plpgsql security definer set search_path = public as $$
declare k text := lower(coalesce(nullif(p_kind, ''), 'event')) || '-' || to_char(now(), 'YYYYMMDDHH24MISS');
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_end < p_start or p_pay <= p_end then raise exception 'Dates: start ≤ end < pay day.'; end if;
  insert into public.lcl_pools (id, kind, title, note, amount, start_day, end_day, pay_day, weighted) values (k, coalesce(nullif(p_kind, ''), 'event'), left(p_title, 80), left(p_note, 300), round(p_amount, 4), p_start, p_end, p_pay, coalesce(p_weighted, false));
  return k;
end $$;
create or replace function public.pool_fans(p_id text) returns table (name text, entries int, paid numeric)
language sql stable security definer set search_path = public as $$
  select split_part(coalesce(pr.full_name, 'Member'), ' ', 1) || case when public.is_admin() then ' · ' || coalesce(pr.mobile, '') else '' end, e.entries, c.amount
  from public.lcl_pools p, public.lcl_pool_entries(p) e join public.profiles pr on pr.id = e.user_id
  left join public.lcl_pool_claims c on c.pool_id = p_id and c.user_id = e.user_id
  where p.id = p_id and public.is_active() order by e.entries desc, 1;
$$;
-- season prizes: admin pays the final leaderboard (ranked list of member ids, best first)
drop function if exists public.admin_pay_season(text, text[]);
create or replace function public.admin_pay_season(p_id text, p_whos text[]) returns int
language plpgsql security definer set search_path = public as $$
declare p public.lcl_pools; n int := coalesce(array_length(p_whos, 1), 0); i int; tot numeric; share numeric(14,4); u uuid;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into p from public.lcl_pools where id = p_id and kind = 'leaderboard';
  if p.id is null then raise exception 'Not a leaderboard pool.'; end if;
  if exists (select 1 from public.lcl_pool_claims where pool_id = p_id) then raise exception 'Already paid.'; end if;
  tot := n * (n + 1) / 2.0;
  for i in 1 .. n loop
    select id into u from public.profiles where md5(id::text) = p_whos[i];
    if u is null then continue; end if;
    share := floor(p.amount * (n - i + 1) / tot * 10000) / 10000;
    insert into public.lcl_pool_claims (pool_id, user_id, amount, entries) values (p_id, u, share, n - i + 1);
    perform public.coin_move(u, share, 'leaderboard', null);
    insert into public.lcl_gifts (user_id, coins, kind, message) values (u, share, 'gift', p.title || ' — rank #' || i || ': ' || to_char(share, 'FM999990.0000') || ' gold coins.');
  end loop;
  update public.lcl_pools set pay_day = public.lcl_ist() where id = p_id;
  return n;
end $$;

-- old random 2–7 coin celebration gifts are replaced by the pools
create or replace function public.celebrate_today() returns int
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_active() then return 0; end if;
  perform public.lcl_touch(); perform public.lcl_cel_pools();
  return 0;
end $$;

-- ───────────────────────── 2. mining ─────────────────────────
drop function if exists public.claim_bonus();
drop function if exists public.my_wallet();
create or replace function public.lcl_mined(f timestamptz) returns numeric language sql stable as $$
  select least(10.0, floor(greatest(0, extract(epoch from now() - coalesce(f, now()))) / 3600) * 0.2083)::numeric(14,4)
$$;
create or replace function public.my_wallet()
returns table (coins numeric, next_bonus_at timestamptz, welcome boolean, bonus numeric, diamonds int, mine_rate numeric, mine_cap numeric, mine_from timestamptz)
language plpgsql security definer set search_path = public as $$
declare w public.lcl_wallets; is_new boolean := false;
begin
  if auth.uid() is null or not public.is_active() then return; end if;
  perform pg_advisory_xact_lock(hashtext('wallet:' || auth.uid()));
  perform public.lcl_touch();
  select * into w from public.lcl_wallets where user_id = auth.uid();
  if w.user_id is null then
    insert into public.lcl_wallets (user_id, coins, last_bonus_at, mine_from) values (auth.uid(), 0, now(), now());
    perform public.coin_move(auth.uid(), 10, 'welcome', null); is_new := true;
  end if;
  return query select x.coins,
      case when public.lcl_mined(x.mine_from) >= 10 then null
           else coalesce(x.mine_from, now()) + (floor(extract(epoch from now() - coalesce(x.mine_from, now())) / 3600) + 1) * interval '1 hour' end,
      is_new, public.lcl_mined(x.mine_from), x.diamonds, 0.2083::numeric, 10.0::numeric, x.mine_from
    from public.lcl_wallets x where x.user_id = auth.uid();
end $$;
create or replace function public.claim_bonus()
returns table (coins numeric, next_bonus_at timestamptz, welcome boolean, bonus numeric, diamonds int, mine_rate numeric, mine_cap numeric, mine_from timestamptz)
language plpgsql security definer set search_path = public as $$
declare w public.lcl_wallets; amt numeric;
begin
  if auth.uid() is null or not public.is_active() then raise exception 'Please sign in again.'; end if;
  perform pg_advisory_xact_lock(hashtext('wallet:' || auth.uid()));
  select * into w from public.lcl_wallets where user_id = auth.uid();
  if w.user_id is null then return query select * from public.my_wallet(); return; end if;
  amt := public.lcl_mined(w.mine_from);
  if amt <= 0 then raise exception 'Nothing mined yet — 0.2083 gold coin arrives every full hour.'; end if;
  update public.lcl_wallets set mine_from = now(), last_bonus_at = now() where user_id = auth.uid();
  perform public.coin_move(auth.uid(), amt, 'mining', null);
  return query select x.coins, now() + interval '1 hour', false, amt, x.diamonds, 0.2083::numeric, 10.0::numeric, x.mine_from from public.lcl_wallets x where x.user_id = auth.uid();
end $$;

drop function if exists public.my_coin_log();
create or replace function public.my_coin_log()
returns table (delta numeric, reason text, contest_id bigint, match_id text, code text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select l.delta, l.reason, l.contest_id, f.match_id, f.code, l.created_at
  from public.lcl_coin_log l left join public.fantasy_contests f on f.id = l.contest_id
  where l.user_id = auth.uid() order by l.id desc limit 100;
$$;
drop function if exists public.coins_board();
create or replace function public.coins_board()
returns table (name text, coins numeric, is_me boolean)
language sql stable security definer set search_path = public as $$
  select split_part(coalesce(p.full_name, 'Member'), ' ', 1) || coalesce(' ' || nullif(left(split_part(p.full_name, ' ', 2), 1), ''), ''), w.coins, w.user_id = auth.uid()
  from public.lcl_wallets w join public.profiles p on p.id = w.user_id
  where public.is_active() and not coalesce(p.blocked, false)
  order by w.coins desc, w.created_at limit 20;
$$;
drop function if exists public.my_gifts();
create or replace function public.my_gifts()
returns table (id bigint, coins numeric, kind text, message text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select g.id, g.coins, g.kind, g.message, g.created_at from public.lcl_gifts g
  where g.user_id = auth.uid() and g.seen_at is null order by g.id;
$$;

-- ───────────────────────── 6. team-specific substitutes ─────────────────────────
-- pts may carry "_side": {player id: "a"|"b"}. A starter who did not play is replaced only by an unused sub
-- of the SAME side who played. Without side information the old order (Sub 1, then Sub 2) is used.
create or replace function public.fm_score(pl text[], sb text[], cap text, vc text, pts jsonb) returns numeric
language plpgsql immutable as $$
declare total numeric := 0; id text; s text; side jsonb := pts -> '_side'; used text[] := '{}'; pick text;
begin
  foreach id in array coalesce(pl, '{}') loop
    if pts ? id then
      total := total + round((pts ->> id)::numeric * case when id = cap then 2 when id = vc then 1.5 else 1 end, 1);
    else
      pick := null;
      foreach s in array coalesce(sb, '{}') loop
        if not (s = any (used)) and pts ? s and s <> '_side'
           and (side is null or side ->> id is null or side ->> s is null or side ->> s = side ->> id) then pick := s; exit; end if;
      end loop;
      if pick is not null then total := total + round((pts ->> pick)::numeric, 1); used := used || pick; end if;
    end if;
  end loop;
  return total;
end $$;

-- ───────────────────────── 5. flexible contests ─────────────────────────
-- From 9 Dec matches (8 Dec and earlier keep the old rules): a battle is played with whoever joined (needs at least 2 different fans; otherwise refunded).
-- Prize pool = 75% of all entries. Top half of the teams are paid (2→1, 3→1, 4→2, 5→2, 6→3 … 10→5),
-- shares fall evenly: with k paid places, place i gets (k−i+1) parts of k(k+1)/2. Tied teams split their places.
create or replace function public.fc_payout(n int, fee numeric) returns numeric[] language sql immutable as $$
  select array(select (floor(0.75 * n * fee * (k - i + 1) / (k * (k + 1) / 2.0) * 10000) / 10000)::numeric(14,4)
               from (select greatest(1, n / 2) k) z, generate_series(1, greatest(1, n / 2)) i order by i)
$$;
create or replace function public.settle_core(p_match text, p_points jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int := 0; r record; ne int; nf int; pay numeric[]; flex boolean; i int; grp record; pos int; amt numeric;
begin
  for f in select * from public.fantasy_contests where match_id = p_match and settled_at is null for update loop
    select count(*), count(distinct user_id) into ne, nf from public.fantasy_contest_entries where contest_id = f.id;
    flex := f.size <> 100 and coalesce(f.fee, 0) > 0
            and (select starts_at from public.prediction_matches where match_id = p_match) >= timestamptz '2026-12-09 00:00+05:30';   -- new prizes from 9 Dec matches
    if flex then
      if nf < 2 then
        for r in select user_id from public.fantasy_contest_entries where contest_id = f.id loop
          perform public.coin_move(r.user_id, f.fee, 'refund', f.id); end loop;
      else
        pay := public.fc_payout(ne, f.fee); pos := 1;
        for grp in with sc as (
            select e.user_id, coalesce(public.fm_score(t.players, t.subs, t.captain, t.vice, p_points), 0) pts
            from public.fantasy_contest_entries e
            left join public.fantasy_match_teams t on t.match_id = f.match_id and t.user_id = e.user_id and t.team_no = e.team_no
            where e.contest_id = f.id)
          select pts, array_agg(user_id) us, count(*)::int c from sc group by pts order by pts desc loop
          exit when pos > array_length(pay, 1);
          amt := 0; for i in pos .. least(pos + grp.c - 1, array_length(pay, 1)) loop amt := amt + pay[i]; end loop;
          amt := floor(amt / grp.c * 10000) / 10000;
          for i in 1 .. grp.c loop perform public.coin_move(grp.us[i], amt, 'win', f.id); end loop;
          pos := pos + grp.c;
        end loop;
      end if;
    -- matches before 9 Dec keep the old rules: from 6 Dec a battle must be full (else refunded), 2-player tie refunds both,
    -- winner gets 2× / 3× / 5× (1.5× in 2-player); before 6 Dec at least 3 players
    elsif ne < (case when f.size = 100 then 1
                     when (select starts_at from public.prediction_matches where match_id = p_match) >= timestamptz '2026-12-06 00:00+05:30' then f.size
                     else least(f.size, 3) end) then
      if f.fee > 0 then for r in select user_id from public.fantasy_contest_entries where contest_id = f.id loop
        perform public.coin_move(r.user_id, f.fee, 'refund', f.id); end loop; end if;
    elsif f.size = 2 and (select count(distinct coalesce(public.fm_score(t.players, t.subs, t.captain, t.vice, p_points), 0))
                          from public.fantasy_contest_entries e left join public.fantasy_match_teams t on t.match_id = f.match_id and t.user_id = e.user_id and t.team_no = e.team_no
                          where e.contest_id = f.id) = 1 then
      for r in select user_id from public.fantasy_contest_entries where contest_id = f.id loop
        perform public.coin_move(r.user_id, f.fee, 'refund', f.id); end loop;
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

-- auto payouts: also pass which side every player is on (for the team-specific substitutes)
create or replace function public.lcl_auto_settle() returns text
language plpgsql security definer set search_path = public, extensions as $$
declare a public.lcl_auto; st int; body text; feed jsonb; r jsonb; pts jsonb; al record; mid text; pids text[]; n int := 0; note text := 'no file yet'; side jsonb; t jsonb;
begin
  select * into a from public.lcl_auto where id = 1;
  if a.req is not null then
    select status_code, content into st, body from net._http_response where id = a.req;
    if st = 200 then
      feed := body::jsonb; note := 'ok';
      pids := array(select p ->> 'id' from jsonb_array_elements(feed -> 'teams') tt, jsonb_array_elements(tt -> 'players') p);
      for r in select * from jsonb_array_elements(coalesce(feed -> 'results', '[]')) loop
        pts := coalesce(r -> 'points', '{}');
        for al in select key, value #>> '{}' v from jsonb_each(coalesce(feed -> 'aliases', '{}')) loop
          if not pts ? al.key and pts ? al.v and not (al.key = any (pids)) then pts := pts || jsonb_build_object(al.key, pts -> al.v); end if;
        end loop;
        side := '{}';
        for t in select * from jsonb_array_elements(feed -> 'teams') loop
          if t ->> 'name' in (r ->> 'a', r ->> 'b') then
            side := side || coalesce((select jsonb_object_agg(p ->> 'id', case when t ->> 'name' = r ->> 'a' then 'a' else 'b' end) from jsonb_array_elements(t -> 'players') p), '{}');
          end if;
        end loop;
        for al in select key, value #>> '{}' v from jsonb_each(coalesce(feed -> 'aliases', '{}')) loop
          if side ? al.v and not side ? al.key then side := side || jsonb_build_object(al.key, side -> al.v); end if;
        end loop;
        if (r ->> 'date') >= '2026-12-09' then pts := pts || jsonb_build_object('_side', side); end if;   -- team-specific subs from 9 Dec
        for mid in select jsonb_array_elements_text(coalesce(r -> 'ids', '[]')) loop
          if exists (select 1 from public.fantasy_contests f join public.prediction_matches m on m.match_id = f.match_id
                     where f.match_id = mid and f.settled_at is null and now() >= m.starts_at) then
            n := n + public.settle_core(mid, pts);
          end if;
        end loop;
      end loop;
    elsif st is not null then note := 'website answered ' || st;
    end if;
  end if;
  update public.lcl_auto set req = net.http_get('https://lcl-league.github.io/lcl-league/data/s09.json?t=' || extract(epoch from now())::bigint),
    last_run = now(), last_note = note || ' · ' || n || ' contest(s) settled' where id = 1;
  return note || ' · ' || n || ' contest(s) settled';
end $$;
revoke all on function public.lcl_auto_settle() from public, anon, authenticated;

-- contest status adds unique fans and total teams of the open contest
drop function if exists public.contest_status(text);
create or replace function public.contest_status(p_match text)
returns table (size int, fee int, mine int, contests int, open_id bigint, open_filled int, in_open boolean, open_no int, open_fans int)
language sql stable security definer set search_path = public as $$
  with cnt as (select f.id, f.size, f.fee, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id) n,
                      (select count(distinct e.user_id)::int from public.fantasy_contest_entries e where e.contest_id = f.id) nf,
                      exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid()) me,
                      row_number() over (partition by f.size, f.fee order by f.id)::int no
               from public.fantasy_contests f where f.match_id = p_match and f.code is null and f.size in (2, 3, 5, 10)),
       op as (select distinct on (size, fee) * from cnt where n < size order by size, fee, id)
  select s.s, t.t,
         (select count(*)::int from cnt where cnt.size = s.s and cnt.fee = t.t and cnt.me),
         (select count(*)::int from cnt where cnt.size = s.s and cnt.fee = t.t),
         op.id, coalesce(op.n, 0), coalesce(op.me, false), op.no, coalesce(op.nf, 0)
  from unnest(array[2, 3, 5, 10]) s(s) cross join lateral unnest(public.fc_tiers_s(p_match, s.s)) t(t)
  left join op on op.size = s.s and op.fee = t.t
  where auth.uid() is not null
  order by s.s, t.t;
$$;

-- ───────────────────────── 7. ticker, activity, notifications, survey ─────────────────────────
create or replace function public.reward_feed() returns table (name text, amount numeric, reason text, at timestamptz)
language sql stable security definer set search_path = public as $$
  select split_part(coalesce(p.full_name, 'Member'), ' ', 1), l.delta, l.reason, l.created_at
  from public.lcl_coin_log l join public.profiles p on p.id = l.user_id
  where l.delta > 0 and l.reason not in ('refund', 'welcome') and l.created_at > now() - interval '12 hours' and public.is_active()
  order by l.id desc limit 40;
$$;
create or replace function public.activity_stats()
returns table (logins_today int, online_now int, eligible_today int, gold_today numeric, active jsonb)
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from public.lcl_logins where day = public.lcl_ist()),
         (select count(*)::int from public.lcl_logins where last_at > now() - interval '10 minutes'),
         (select count(*)::int from public.lcl_logins where day = public.lcl_ist()),
         (select coalesce(sum(delta), 0) from public.lcl_coin_log where delta > 0 and reason <> 'refund' and public.lcl_ist(created_at) = public.lcl_ist()),
         (select coalesce(jsonb_agg(jsonb_build_object('name', n, 'days', d) order by d desc), '[]') from
            (select split_part(coalesce(p.full_name, 'Member'), ' ', 1) n, count(*) d from public.lcl_logins l join public.profiles p on p.id = l.user_id
             where l.day > public.lcl_ist() - 30 group by p.id, p.full_name order by count(*) desc limit 5) x)
  where public.is_active();
$$;

create table if not exists public.lcl_notices (
  id bigint generated always as identity primary key, kind text not null default 'update', title text not null, body text not null,
  starts_at timestamptz not null default now(), ends_at timestamptz, created_at timestamptz not null default now());
alter table public.lcl_notices enable row level security;
create table if not exists public.lcl_notice_reads (
  notice_id bigint not null references public.lcl_notices(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  state text not null check (state in ('read', 'hide', 'later')), remind_at timestamptz, at timestamptz not null default now(),
  primary key (notice_id, user_id));
alter table public.lcl_notice_reads enable row level security;
insert into public.lcl_notices (kind, title, body, starts_at)
select * from (values
 ('update', '🚀 LCL Season 09 Major Updates', E'✅ New Gold Mining System — 0.2083 gold every hour, store up to 10.0000\n✅ Birthday & Anniversary Reward Pools — 50.0000 gold shared by everyone who logs in that day\n✅ Compensation Reward — 100.0000 gold for the delayed 5, 6 and 7 Dec results\n✅ Season Leaderboard Prizes — 200.0000 gold after the final\n✅ Fantasy Flex Contests — from the 9 Dec matches, battles play with whoever joined (min 2 fans)\n✅ Dynamic Prize Pools — 75% of entries, top half of teams paid (from 9 Dec)\n✅ Team-specific substitutes (from 9 Dec)\n✅ Prediction Transparency — everyone''s picks visible after the lock\n✅ Christmas (50.0000) & New Year (30.0000) Rewards\n✅ Survey Program 12–21 Dec', '2026-12-08 21:30+05:30'::timestamptz),
 ('reward', '⚠️ LCL Community Compensation Reward', E'Due to delayed result updates on 5, 6 and 7 Dec, a reward pool of 100.0000 gold coins is shared.\nEvery day you logged in on 5, 6 or 7 Dec counts as one entry. Your share is added automatically — see Rewards for the maths.', '2026-12-08 21:30+05:30'::timestamptz)
) v(kind, title, body, starts_at)
where not exists (select 1 from public.lcl_notices);

create or replace function public.my_notices() returns table (id bigint, kind text, title text, body text, starts_at timestamptz, unread boolean, show boolean)
language sql stable security definer set search_path = public as $$
  select n.id, n.kind, n.title, n.body, n.starts_at, r.state is null or r.state = 'later',
         (r.state is null or (r.state = 'later' and r.remind_at <= now()))
  from public.lcl_notices n left join public.lcl_notice_reads r on r.notice_id = n.id and r.user_id = auth.uid()
  where public.is_active() and n.starts_at <= now() and (n.ends_at is null or n.ends_at > now()) and coalesce(r.state, '') <> 'hide'
  order by n.starts_at desc, n.id desc limit 30;
$$;
create or replace function public.notice_mark(p_ids bigint[], p_state text) returns void
language sql security definer set search_path = public as $$
  insert into public.lcl_notice_reads (notice_id, user_id, state, remind_at)
  select i, auth.uid(), p_state, case when p_state = 'later' then now() + interval '6 hours' end from unnest(p_ids) i
  where p_state in ('read', 'hide', 'later') and public.is_active()
  on conflict (notice_id, user_id) do update set state = excluded.state, remind_at = excluded.remind_at, at = now();
$$;
create or replace function public.admin_notice_add(p_kind text, p_title text, p_body text, p_ends timestamptz) returns bigint
language plpgsql security definer set search_path = public as $$
declare k bigint;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  insert into public.lcl_notices (kind, title, body, ends_at) values (coalesce(nullif(p_kind, ''), 'update'), left(p_title, 120), left(p_body, 2000), p_ends) returning id into k;
  return k;
end $$;

create table if not exists public.lcl_survey (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  answers jsonb not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table public.lcl_survey enable row level security;
create or replace function public.survey_submit(p_answers jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_active() then raise exception 'Please sign in again.'; end if;
  if now() < '2026-12-12 00:00+05:30' or now() >= '2026-12-22 00:00+05:30' then raise exception 'The survey is open from 12 to 21 Dec.'; end if;
  insert into public.lcl_survey (user_id, answers) values (auth.uid(), p_answers)
  on conflict (user_id) do update set answers = excluded.answers, updated_at = now();
end $$;
create or replace function public.survey_mine() returns jsonb language sql stable security definer set search_path = public as $$
  select answers from public.lcl_survey where user_id = auth.uid();
$$;
create or replace function public.admin_survey() returns table (name text, answers jsonb, at timestamptz)
language sql stable security definer set search_path = public as $$
  select coalesce(p.full_name, 'Member'), s.answers, s.updated_at from public.lcl_survey s join public.profiles p on p.id = s.user_id
  where public.is_admin() order by s.updated_at desc;
$$;

grant execute on function public.my_wallet(), public.claim_bonus(), public.my_coin_log(), public.coins_board(), public.my_gifts(),
  public.claim_pools(), public.rewards_overview(), public.pool_fans(text), public.admin_pool_set(text, numeric, boolean),
  public.admin_pool_add(text, text, numeric, date, date, date, boolean, text), public.admin_pay_season(text, text[]), public.celebrate_today(),
  public.contest_status(text), public.reward_feed(), public.activity_stats(), public.my_notices(), public.notice_mark(bigint[], text),
  public.admin_notice_add(text, text, text, timestamptz), public.survey_submit(jsonb), public.survey_mine(), public.admin_survey() to authenticated;

select 'LCL upgrade installed ✓' as result;
