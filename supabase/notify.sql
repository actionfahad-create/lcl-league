-- ════════════════════════════════════════════════════════════════════════════
-- LCL notifications: inbox, preferences, Web Push queue, automatic alerts, admin sending.
-- Safe to run again. Nothing here changes wallets, contests, predictions or teams.
-- ════════════════════════════════════════════════════════════════════════════

-- ───────────── 1. tables ─────────────
create table if not exists public.notification_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  match boolean not null default true, fantasy boolean not null default true, prediction boolean not null default true,
  gold boolean not null default true, birthday boolean not null default true, festival boolean not null default true,
  leaderboard boolean not null default true, tournament boolean not null default true, website boolean not null default true,
  push boolean not null default true,                       -- phone/desktop push on or off for this fan
  updated_at timestamptz not null default now());

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique, p256dh text not null, auth text not null,
  device text, platform text, permission text not null default 'granted',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  last_ok_at timestamptz, fails int not null default 0);
create index if not exists push_subscriptions_user on public.push_subscriptions(user_id);

create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  category text not null, title text not null, body text not null, url text,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  dedupe text, source text not null default 'auto',
  created_at timestamptz not null default now(), read_at timestamptz, deleted_at timestamptz,
  push_state text not null default 'pending' check (push_state in ('pending', 'sending', 'sent', 'skipped', 'failed')),
  pushed_at timestamptz,
  unique (user_id, dedupe));
create index if not exists notifications_user on public.notifications(user_id, id desc);
create index if not exists notifications_pending on public.notifications(id) where push_state in ('pending', 'sending');
create index if not exists notifications_source on public.notifications(source);

create table if not exists public.notification_delivery_logs (
  id bigint generated always as identity primary key,
  notification_id bigint references public.notifications(id) on delete cascade,
  subscription_id bigint, user_id uuid, status text not null, http_status int, error text,
  at timestamptz not null default now());
create index if not exists ndl_at on public.notification_delivery_logs(at desc);

create table if not exists public.scheduled_notifications (
  id bigint generated always as identity primary key,
  title text not null, body text not null, category text not null default 'tournament',
  audience text not null default 'all', target_ids uuid[], url text,
  priority text not null default 'normal', popup boolean not null default false,
  send_at timestamptz not null, status text not null default 'scheduled' check (status in ('scheduled', 'sent', 'cancelled')),
  created_by uuid references public.profiles(id) on delete set null, created_at timestamptz not null default now(),
  sent_at timestamptz, recipients int, source text);

create table if not exists public.notification_templates (
  id text primary key, category text not null, title text not null, body text not null, url text, sort int not null default 0);

-- Web Push key pair: created inside Supabase by the lcl-push function on its first run; the private key never leaves the server
create table if not exists public.lcl_push_keys (id int primary key default 1 check (id = 1), public_key text not null, private_key text not null, created_at timestamptz not null default now());
alter table public.lcl_push_keys enable row level security;   -- no policies: only the service role can read it
create or replace function public.push_public_key() returns text language sql stable security definer set search_path = public as $$
  select public_key from public.lcl_push_keys where id = 1;
$$;
grant execute on function public.push_public_key() to anon, authenticated;

create table if not exists public.lcl_rank_snap (
  user_id uuid primary key references public.profiles(id) on delete cascade, rank int not null, pts numeric not null, at timestamptz not null default now());

-- ───────────── 2. row level security: fans see only their own private data ─────────────
alter table public.notification_preferences enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_delivery_logs enable row level security;
alter table public.scheduled_notifications enable row level security;
alter table public.notification_templates enable row level security;
alter table public.lcl_rank_snap enable row level security;
drop policy if exists np_own on public.notification_preferences;
create policy np_own on public.notification_preferences for select to authenticated using (user_id = auth.uid());
drop policy if exists ps_own on public.push_subscriptions;
create policy ps_own on public.push_subscriptions for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists n_own on public.notifications;
create policy n_own on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists ndl_admin on public.notification_delivery_logs;
create policy ndl_admin on public.notification_delivery_logs for select to authenticated using (public.is_admin());
drop policy if exists sn_admin on public.scheduled_notifications;
create policy sn_admin on public.scheduled_notifications for select to authenticated using (public.is_admin());
drop policy if exists nt_read on public.notification_templates;
create policy nt_read on public.notification_templates for select to authenticated using (true);
-- all writes go through the functions below

-- live updates of the bell while the site is open
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- ───────────── 3. core helpers (server only) ─────────────
create or replace function public.lcl_pref_ok(u uuid, cat text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select case cat when 'match' then match when 'fantasy' then fantasy when 'prediction' then prediction
      when 'gold' then gold when 'birthday' then birthday when 'festival' then festival when 'leaderboard' then leaderboard
      when 'tournament' then tournament when 'website' then website else true end
    from public.notification_preferences where user_id = u), true);
$$;

-- one notification for one fan; returns null when the fan turned the category off or already has it (same dedupe key)
create or replace function public.lcl_notify(u uuid, cat text, t text, b text, link text default null, key text default null,
  prio text default 'normal', push boolean default true, src text default 'auto') returns bigint
language plpgsql security definer set search_path = public as $$
declare k bigint;
begin
  if u is null or not exists (select 1 from public.profiles where id = u and not coalesce(blocked, false)) then return null; end if;
  if not public.lcl_pref_ok(u, cat) then return null; end if;
  insert into public.notifications (user_id, category, title, body, url, dedupe, priority, push_state, source)
  values (u, cat, left(t, 120), left(b, 600), link, key, coalesce(prio, 'normal'), case when push then 'pending' else 'skipped' end, coalesce(src, 'auto'))
  on conflict (user_id, dedupe) do nothing returning id into k;
  return k;
end $$;

-- every active fan
create or replace function public.lcl_fans() returns setof uuid language sql stable security definer set search_path = public as $$
  select id from public.profiles where not coalesce(blocked, false);
$$;

-- admin audiences
create or replace function public.lcl_audience(aud text, ids uuid[]) returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct u from (
    select f as u from public.lcl_fans() f where aud = 'all'
    union all select unnest(ids) where aud = 'selected'
    union all select user_id from public.fantasy_match_teams where aud = 'fantasy' and updated_at > now() - interval '30 days'
    union all select user_id from public.predictions where aud = 'prediction' and updated_at > now() - interval '30 days'
    union all select e.user_id from public.fantasy_contest_entries e where aud = 'contest' and e.joined_at > now() - interval '30 days'
    union all select l.user_id from public.lcl_logins l join public.lcl_pools p on p.enabled and p.kind not in ('template', 'leaderboard')
      and l.day between p.start_day and p.end_day where aud = 'reward' and coalesce(p.pay_day, p.end_day) >= public.lcl_ist() - 1
    union all select user_id from public.push_subscriptions where aud = 'push'
  ) x where u in (select public.lcl_fans());
$$;

create or replace function public.lcl_notify_many(us uuid[], cat text, t text, b text, link text, key text,
  prio text default 'normal', push boolean default true, src text default 'auto') returns int
language plpgsql security definer set search_path = public as $$
declare u uuid; n int := 0;
begin
  foreach u in array coalesce(us, '{}') loop
    if public.lcl_notify(u, cat, t, b, link, key, prio, push, src) is not null then n := n + 1; end if;
  end loop;
  return n;
end $$;

create or replace function public.lcl_mtitle(mid text) returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(initcap(team_a) || ' vs ' || initcap(team_b), ' vs '),
                  trim(regexp_replace(title, '\m(LCL\s+)?(S0?\d+|Season\s*\d+)\M\s*[·:\-–]?\s*', '', 'gi')))
  from public.prediction_matches where match_id = mid;
$$;
create or replace function public.lcl_ist_time(t timestamptz) returns text language sql stable as $$
  select to_char(t at time zone 'Asia/Kolkata', 'FMHH12:MI AM') || ' IST';
$$;
create or replace function public.lcl_c4(x numeric) returns text language sql immutable as $$ select to_char(coalesce(x, 0), 'FM999990.0000') $$;

-- ───────────── 4. instant alerts from database events ─────────────
-- coins: prizes, refunds, gifts, rewards, mining claims
create or replace function public.lcl_n_coin() returns trigger
language plpgsql security definer set search_path = public as $$
declare mt text;
begin
  if new.delta <= 0 then return new; end if;
  if new.contest_id is not null then
    select public.lcl_mtitle(f.match_id) into mt from public.fantasy_contests f where f.id = new.contest_id;
  end if;
  case new.reason
    when 'win' then perform public.lcl_notify(new.user_id, 'fantasy', '🏆 Congratulations, Legend!',
      'You won 🪙' || public.lcl_c4(new.delta) || ' gold in your ' || coalesce(mt, 'fantasy') || ' battle. Your wallet has been credited.',
      'account.html?tab=rewards', 'win:' || new.id, 'high');
    when 'refund' then perform public.lcl_notify(new.user_id, 'fantasy', '↩️ Contest entry refunded',
      'Your ' || coalesce(mt, 'fantasy') || ' battle did not have enough fans, so your 🪙' || public.lcl_c4(new.delta) || ' entry came back to your wallet.',
      'account.html?tab=fantasy', 'refund:' || new.id);
    when 'mining' then perform public.lcl_notify(new.user_id, 'gold', '⛏ Gold claimed!',
      '+' || public.lcl_c4(new.delta) || ' gold added to your wallet. Your mine has started again.', 'account.html?tab=rewards', 'claim:' || new.id, 'low', false);
    when 'birthday', 'anniversary' then perform public.lcl_notify(new.user_id, 'birthday', '🎁 Your celebration reward is here',
      '🪙' || public.lcl_c4(new.delta) || ' gold from the ' || new.reason || ' pool is now in your wallet.', 'account.html?tab=rewards', 'rw:' || new.id, 'normal', false);
    when 'christmas', 'newyear', 'event' then perform public.lcl_notify(new.user_id, 'festival', '🎁 Festival reward credited',
      '🪙' || public.lcl_c4(new.delta) || ' gold from the ' || case new.reason when 'christmas' then 'Christmas' when 'newyear' then 'New Year' else 'event' end || ' pool is now in your wallet.',
      'account.html?tab=rewards', 'rw:' || new.id, 'normal', false);
    when 'gift', 'compensation' then perform public.lcl_notify(new.user_id, 'tournament', '🎁 A gift from LCL!',
      '🪙' || public.lcl_c4(new.delta) || ' gold has been added to your wallet.', 'account.html?tab=rewards', 'rw:' || new.id, 'high');
    when 'leaderboard' then perform public.lcl_notify(new.user_id, 'leaderboard', '💰 Leaderboard prize credited!',
      'Your final leaderboard reward of 🪙' || public.lcl_c4(new.delta) || ' gold is in your wallet.', 'account.html?tab=rewards', 'rw:' || new.id, 'high');
    else null;
  end case;
  return new;
exception when others then return new;   -- a notification problem must never block a coin movement
end $$;
drop trigger if exists lcl_n_coin on public.lcl_coin_log;
create trigger lcl_n_coin after insert on public.lcl_coin_log for each row execute function public.lcl_n_coin();

-- contests: joined, ready (2 fans), almost full, full, another fan joined (inbox only)
create or replace function public.lcl_n_entry() returns trigger
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; mt text; fans int; teams int; first_team boolean; who text; u uuid;
begin
  select * into f from public.fantasy_contests where id = new.contest_id; if not found then return new; end if;
  mt := coalesce(public.lcl_mtitle(f.match_id), 'your match');
  select count(distinct user_id), count(*) into fans, teams from public.fantasy_contest_entries where contest_id = f.id;
  first_team := (select count(*) from public.fantasy_contest_entries where contest_id = f.id and user_id = new.user_id) = 1;
  perform public.lcl_notify(new.user_id, 'fantasy', '✅ You joined the ' || mt || ' battle',
    'Your team is in a ' || f.size || '-entry battle. We''ll tell you when it is ready and when results are out.', 'account.html?tab=fantasy',
    'join:' || f.id, 'low', false);
  if not first_team then return new; end if;
  select split_part(coalesce(full_name, 'A fan'), ' ', 1) into who from public.profiles where id = new.user_id;
  for u in select distinct user_id from public.fantasy_contest_entries where contest_id = f.id and user_id <> new.user_id loop
    perform public.lcl_notify(u, 'fantasy', '👥 ' || who || ' joined your battle', mt || ' · ' || teams || ' of ' || f.size || ' entries filled.',
      'account.html?tab=fantasy', 'joined:' || f.id || ':' || new.user_id, 'low', false);
  end loop;
  if fans = 2 then
    perform public.lcl_notify_many(array(select distinct user_id from public.fantasy_contest_entries where contest_id = f.id), 'fantasy',
      '🔥 Your contest is ready!', 'Your ' || mt || ' battle now has the required number of fans. It will go ahead as scheduled.',
      'account.html?tab=fantasy', 'ready:' || f.id);
  end if;
  if f.size >= 5 and teams = f.size - 1 then
    perform public.lcl_notify_many(array(select distinct user_id from public.fantasy_contest_entries where contest_id = f.id), 'fantasy',
      '⏳ Contest almost full', mt || ' · only 1 place left in your ' || f.size || '-entry battle.', 'account.html?tab=fantasy', 'almost:' || f.id, 'low');
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists lcl_n_entry on public.fantasy_contest_entries;
create trigger lcl_n_entry after insert on public.fantasy_contest_entries for each row execute function public.lcl_n_entry();

-- first visit of the day inside a reward window = eligible
create or replace function public.lcl_n_login() returns trigger
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  for p in select * from public.lcl_pools where enabled and kind not in ('template', 'leaderboard') and new.day between start_day and end_day loop
    perform public.lcl_notify(new.user_id, case when p.kind in ('birthday', 'anniversary') then 'birthday' else 'festival' end,
      '✅ You are eligible!', p.title || ' — your entry is confirmed. Your share arrives from ' || to_char(p.pay_day, 'FMDD Mon') || '.',
      'account.html?tab=rewards', 'elig:' || p.id, 'low', false);
  end loop;
  return new;
exception when others then return new;
end $$;
drop trigger if exists lcl_n_login on public.lcl_logins;
create trigger lcl_n_login after insert on public.lcl_logins for each row execute function public.lcl_n_login();

-- ───────────── 5. leaderboard (same maths as the website: rules.predict from the scorecard file) ─────────────
create or replace function public.lcl_pred_board(feed jsonb) returns table (user_id uuid, pts numeric, best numeric, rnk int, n int)
language sql stable security definer set search_path = public as $$
  with ru as (select coalesce((feed #>> '{rules,predict,winner}')::numeric, 3) w, coalesce((feed #>> '{rules,predict,potm}')::numeric, 5) pm,
                     coalesce((feed #>> '{rules,predict,top_bat}')::numeric, 4) tb, coalesce((feed #>> '{rules,predict,top_bowl}')::numeric, 4) tw),
  al as (select key k, value #>> '{}' v from jsonb_each(coalesce(feed -> 'aliases', '{}'))),
  res as (select distinct on (mid) mid, r from jsonb_array_elements(coalesce(feed -> 'results', '[]')) r, jsonb_array_elements_text(coalesce(r -> 'ids', '[]')) mid),
  sc as (
    select p.user_id,
      (case when p.pick = res.r ->> 'winner' then ru.w else 0 end)
      + (case when coalesce((select v from al where k = p.potm), p.potm) = res.r ->> 'potm' then ru.pm else 0 end)
      + (case when coalesce(res.r -> 'top_bat', '[]') ? coalesce((select v from al where k = p.top_bat), p.top_bat, '') then ru.tb else 0 end)
      + (case when coalesce(res.r -> 'top_bowl', '[]') ? coalesce((select v from al where k = p.top_bowl), p.top_bowl, '') then ru.tw else 0 end) as p
    from public.predictions p join res on res.mid = p.match_id join public.profiles pr on pr.id = p.user_id and not coalesce(pr.blocked, false), ru),
  t as (select user_id, sum(p) pts, max(p) best from sc group by user_id)
  select user_id, pts, best, (rank() over (order by pts desc, best desc))::int, (count(*) over ())::int from t;
$$;

-- ───────────── 6. the automatic scheduler (every 5 minutes) ─────────────
create or replace function public.lcl_notify_tick() returns text
language plpgsql security definer set search_path = public, extensions as $$
declare m record; f record; p record; s record; r jsonb; feed jsonb; mid text; mt text; n int := 0; k int; ist_h int := extract(hour from now() at time zone 'Asia/Kolkata');
  today date := public.lcl_ist(); pool numeric; pl public.lcl_pools; tot numeric; share numeric; v jsonb; pr record; miss text[]; sv_open timestamptz := '2027-01-02 00:00+05:30'; sv_end timestamptz := '2027-01-12 00:00+05:30'; first_run boolean := not exists (select 1 from public.lcl_rank_snap);
begin
  -- today's birthday / anniversary pools
  begin perform public.lcl_cel_pools(); exception when others then null; end;

  -- matches around now
  for m in select pm.*, public.lock_at(pm.match_id) lk, public.lcl_mtitle(pm.match_id) tt from public.prediction_matches pm
           where pm.starts_at between now() - interval '3 hours' and now() + interval '24 hours' loop
    -- predictions open (once, within the day before)
    if coalesce(m.open, true) and now() < m.lk then
      n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'prediction', '🗳️ Predictions open: ' || m.tt,
        'Pick the winner, Player of the Match, top run scorer and top wicket taker before ' || public.lcl_ist_time(m.lk) || '.',
        'account.html?tab=predict', 'popen:' || m.match_id, 'low');
    end if;
    -- 15 minutes before the prediction lock: only fans who have not predicted
    if now() >= m.lk - interval '20 minutes' and now() < m.lk then
      n := n + public.lcl_notify_many(array(select u from public.lcl_fans() u where not exists (select 1 from public.predictions x where x.user_id = u and x.match_id = m.match_id)),
        'prediction', '⏰ Prediction closing soon!', m.tt || ' · only ' || greatest(1, ceil(extract(epoch from m.lk - now()) / 60))::int || ' minutes left. Submit your prediction before the deadline.',
        'account.html?tab=predict', 'pclose:' || m.match_id, 'high');
      -- fantasy players: check your team before it locks
      n := n + public.lcl_notify_many(array(select distinct user_id from public.fantasy_match_teams where match_id = m.match_id), 'fantasy',
        '🏏 Your fantasy battle is ready!', m.tt || ' · teams lock at ' || public.lcl_ist_time(m.lk) || '. Check your selected players before the contest locks!',
        'account.html?tab=fantasy', 'fsoon:' || m.match_id);
    end if;
    -- match in 30 minutes (push) and 10 minutes (bell only, avoids double alerts)
    if now() >= m.starts_at - interval '35 minutes' and now() < m.starts_at - interval '20 minutes' then
      n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'match', '🏏 Match starting soon!',
        initcap(m.team_a) || ' vs ' || initcap(m.team_b) || ' begins in 30 minutes (' || public.lcl_ist_time(m.starts_at) || '). Get ready for another exciting battle!',
        'index.html', 'm30:' || m.match_id);
    end if;
    if now() >= m.starts_at - interval '12 minutes' and now() < m.starts_at then
      n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'match', '🏏 10 minutes to go', m.tt || ' starts at ' || public.lcl_ist_time(m.starts_at) || '.',
        'index.html', 'm10:' || m.match_id, 'low', false);
    end if;
    if now() >= m.starts_at and now() < m.starts_at + interval '40 minutes' then
      n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'match', '🟢 Match started', m.tt || ' is under way. Good luck to your teams!',
        'index.html', 'mstart:' || m.match_id, 'low', false);
    end if;
    -- after the lock: predictions visible to everyone, contests locked / adjusted
    if now() >= m.lk and now() < m.lk + interval '3 hours' then
      if exists (select 1 from public.predictions where match_id = m.match_id) then
        n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'prediction', '🔓 Predictions unlocked!',
          'All fan predictions for ' || m.tt || ' are now visible. See who predicted which team and players!', 'account.html?tab=predict', 'punlock:' || m.match_id);
      end if;
      for f in select c.*, (select count(*) from public.fantasy_contest_entries e where e.contest_id = c.id) teams,
                      (select count(distinct e.user_id) from public.fantasy_contest_entries e where e.contest_id = c.id) fans
               from public.fantasy_contests c where c.match_id = m.match_id loop
        if f.fans >= 2 and f.teams < f.size and f.size < 100 then
          n := n + public.lcl_notify_many(array(select distinct user_id from public.fantasy_contest_entries where contest_id = f.id), 'fantasy', '🏆 Contest updated!',
            'Your ' || f.size || '-entry ' || m.tt || ' battle has been adjusted to a ' || f.teams || '-entry battle. The prize pool has been recalculated and your entry remains active.',
            'account.html?tab=fantasy', 'flex:' || f.id);
        elsif f.fans >= 2 then
          n := n + public.lcl_notify_many(array(select distinct user_id from public.fantasy_contest_entries where contest_id = f.id), 'fantasy', '🔒 Contest locked',
            'Your ' || m.tt || ' battle is locked. Points update after the match.', 'account.html?tab=fantasy', 'flock:' || f.id, 'low', false);
        end if;
      end loop;
    end if;
  end loop;

  -- results, prediction points, substitutes and leaderboard from the scorecard file the auto-settle job downloads
  begin
    select content::jsonb into feed from net._http_response where id = (select req from public.lcl_auto where id = 1) and status_code = 200;
  exception when others then feed := null; end;
  if feed is not null then
    for r in select x from jsonb_array_elements(coalesce(feed -> 'results', '[]')) x loop
      select pm.match_id, pm.starts_at into m from public.prediction_matches pm
        where pm.match_id in (select jsonb_array_elements_text(coalesce(r -> 'ids', '[]'))) order by pm.match_id limit 1;
      if m.match_id is null or m.starts_at < now() - interval '3 days' then continue; end if;
      mid := m.match_id; mt := initcap(r ->> 'a') || ' vs ' || initcap(r ->> 'b');
      n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'match', '🏁 Result: ' || mt,
        replace(replace(coalesce(r ->> 'text', 'Match finished'), coalesce(r ->> 'a', '~'), initcap(r ->> 'a')), coalesce(r ->> 'b', '~'), initcap(r ->> 'b')) || '. Points table updated.', 'index.html', 'res:' || coalesce(r ->> 'match', mid), 'normal', not first_run);
      -- each predictor's points
      for pr in select x.user_id, x.pick, coalesce((feed -> 'aliases') ->> x.potm, x.potm) potm, coalesce((feed -> 'aliases') ->> x.top_bat, x.top_bat) top_bat,
                       coalesce((feed -> 'aliases') ->> x.top_bowl, x.top_bowl) top_bowl from public.predictions x
                where x.match_id in (select jsonb_array_elements_text(r -> 'ids')) loop
        k := (case when pr.pick = r ->> 'winner' then coalesce((feed #>> '{rules,predict,winner}')::int, 3) else 0 end)
           + (case when pr.potm = r ->> 'potm' then coalesce((feed #>> '{rules,predict,potm}')::int, 5) else 0 end)
           + (case when coalesce(r -> 'top_bat', '[]') ? coalesce(pr.top_bat, '') then coalesce((feed #>> '{rules,predict,top_bat}')::int, 4) else 0 end)
           + (case when coalesce(r -> 'top_bowl', '[]') ? coalesce(pr.top_bowl, '') then coalesce((feed #>> '{rules,predict,top_bowl}')::int, 4) else 0 end);
        n := n + coalesce((select 1 from (select public.lcl_notify(pr.user_id, 'prediction', '🎯 Prediction results: ' || mt,
          'Winner ' || case when pr.pick = r ->> 'winner' then '✓' else '✗' end || ' · you scored ' || k || ' point' || case when k = 1 then '' else 's' end || '. Check the leaderboard!',
          'account.html?tab=board', 'ppts:' || mid, 'normal', not first_run) z) q where z is not null), 0);
      end loop;
      -- team-specific substitutes that came in
      for f in select t.user_id, t.team_no, t.players, t.subs from public.fantasy_match_teams t
               where t.match_id in (select jsonb_array_elements_text(r -> 'ids')) and cardinality(coalesce(t.subs, '{}')) > 0 loop
        miss := array(select x from unnest(f.players) x where not coalesce(r -> 'points', '{}') ? coalesce((feed -> 'aliases') ->> x, x) and not coalesce(r -> 'points', '{}') ? x);
        if cardinality(miss) > 0 then
          perform public.lcl_notify(f.user_id, 'fantasy', '🔄 Fantasy team updated!',
            'A selected player was not in the official Playing XI for ' || mt || '. Your team-specific substitute was activated automatically.',
            'account.html?tab=fantasy', 'sub:' || mid || ':' || coalesce(f.team_no, 1), 'normal', not first_run);
        end if;
      end loop;
    end loop;

    -- leaderboard moves (first run only records positions)
    select coalesce((select amount from public.lcl_pools where kind = 'leaderboard' and enabled order by created_at desc limit 1), 200) into pool;
    if exists (select 1 from public.lcl_rank_snap) then
      for p in select b.*, rs.rank old from public.lcl_pred_board(feed) b left join public.lcl_rank_snap rs on rs.user_id = b.user_id loop
        if p.old is null or p.old = p.rnk then continue; end if;
        share := floor(pool * (p.n - p.rnk + 1) / (p.n * (p.n + 1) / 2.0) * 10000) / 10000;
        perform public.lcl_notify(p.user_id, 'leaderboard',
          case when p.rnk = 1 then '👑 You are No. 1!' when p.rnk <= 10 and p.old > 10 then '🔟 You entered the Top 10!'
               when p.rnk < p.old then '🏆 You moved up!' else '📉 Your rank changed' end,
          'Predictions leaderboard: now #' || p.rnk || ' of ' || p.n || ' (was #' || p.old || ') with ' || regexp_replace(round(p.pts, 1)::text, '\.0$', '') || ' points. '
          || 'Projected season prize: 🪙' || public.lcl_c4(share) || ' (estimate until the final).',
          'account.html?tab=board', 'rank:' || p.rnk || ':' || p.pts, case when p.rnk < p.old then 'normal' else 'low' end);
      end loop;
    end if;
    insert into public.lcl_rank_snap (user_id, rank, pts) select user_id, rnk, pts from public.lcl_pred_board(feed)
    on conflict (user_id) do update set rank = excluded.rank, pts = excluded.pts, at = now();
  end if;

  -- gold storage full: once per full mine (a claim resets mine_from, so the next full mine alerts again)
  for p in select user_id, mine_from from public.lcl_wallets where mine_from is not null and public.lcl_mined(mine_from) >= 10 loop
    n := n + coalesce((select 1 from (select public.lcl_notify(p.user_id, 'gold', '🪙 Your gold is ready!',
      'Your LCL Gold Mining storage is full. 10.0000 Gold Coins are waiting! Open LCL and claim your reward.',
      'account.html?tab=rewards', 'goldfull:' || extract(epoch from p.mine_from)::bigint, 'normal') z) q where z is not null), 0);
  end loop;

  -- reward pools (8 AM–10 PM IST only)
  if ist_h between 8 and 21 then
    for pl in select * from public.lcl_pools where enabled and kind not in ('template', 'leaderboard') and start_day is not null loop
      -- event begins
      if today between pl.start_day and pl.end_day then
        n := n + public.lcl_notify_many(array(select public.lcl_fans()), case when pl.kind in ('birthday', 'anniversary') then 'birthday' else 'festival' end,
          case when pl.kind = 'birthday' then '🎉 TODAY IS ' || upper(regexp_replace(pl.title, '^🎂\s*', '')) || '!'
               when pl.kind = 'anniversary' then '💍 ' || regexp_replace(pl.title, '^💍\s*', '') || '!'
               when pl.kind = 'christmas' then '🎄 LCL Christmas gift!' when pl.kind = 'newyear' then '🎆 LCL New Year celebration!' else '🎁 ' || pl.title end,
          case when pl.start_day = pl.end_day then 'Let''s celebrate together! A special pool of 🪙' || public.lcl_c4(pl.amount) || ' gold is shared equally by every fan who logs in today. Your share arrives tomorrow.'
               else 'A special reward is waiting! Log in between ' || to_char(pl.start_day, 'FMDD Mon') || ' and ' || to_char(pl.end_day, 'FMDD Mon') || ' to become eligible. 🪙'
                    || public.lcl_c4(pl.amount) || ' gold will be shared among eligible fans from ' || to_char(pl.pay_day, 'FMDD Mon') || '.' end,
          'account.html?tab=rewards', 'pool-open:' || pl.id);
      end if;
      -- last day reminder (multi-day events) for fans not yet eligible
      if pl.end_day > pl.start_day and today = pl.end_day and ist_h >= 12 then
        n := n + public.lcl_notify_many(array(select u from public.lcl_fans() u where not exists (select 1 from public.lcl_logins l where l.user_id = u and l.day between pl.start_day and pl.end_day)),
          'festival', '⏳ Last day to qualify!', pl.title || ': log in today to share 🪙' || public.lcl_c4(pl.amount) || ' gold.', 'account.html?tab=rewards', 'pool-last:' || pl.id, 'high');
      end if;
      -- distribution day: each eligible fan who has not collected yet
      if pl.pay_day is not null and today between pl.pay_day and pl.pay_day + 3 then
        select sum(e.entries) into tot from public.lcl_pool_entries(pl) e;
        for s in select e.user_id, e.entries from public.lcl_pool_entries(pl) e
                 where not exists (select 1 from public.lcl_pool_claims c where c.pool_id = pl.id and c.user_id = e.user_id) loop
          n := n + coalesce((select 1 from (select public.lcl_notify(s.user_id, case when pl.kind in ('birthday', 'anniversary') then 'birthday' else 'festival' end,
            '🎁 Your reward is ready!', pl.title || ' — your share of 🪙' || public.lcl_c4(floor(pl.amount * s.entries / nullif(tot, 0) * 10000) / 10000)
            || ' gold is waiting. Open LCL to collect it.', 'account.html?tab=rewards', 'pool-pay:' || pl.id, 'high') z) q where z is not null), 0);
        end loop;
      end if;
    end loop;
  end if;

  -- website survey (2–11 Jan): opening, middle reminder, final day — never after a fan submits
  if now() >= sv_open and now() < sv_end and ist_h between 10 and 20 then
    n := n + public.lcl_notify_many(array(select u from public.lcl_fans() u where not exists (select 1 from public.lcl_survey sv where sv.user_id = u)), 'website',
      case when today = (sv_end at time zone 'Asia/Kolkata')::date - 1 then '⭐ Last day for the survey!' else '⭐ Your opinion matters!' end,
      'Help us improve Legendary Cricket League: rate the website design, fantasy, predictions, auction, performance and overall experience, and share your suggestions.',
      'account.html?survey=1',
      case when today = (sv_end at time zone 'Asia/Kolkata')::date - 1 then 'sv-last' when today >= (sv_open at time zone 'Asia/Kolkata')::date + 4 then 'sv-rem' else 'sv-open' end);
  end if;

  -- Top 4 picks: closing reminder (6 h) and visible to all after the lock
  select value into v from public.app_settings where key = 'top4';
  if v is not null and (v ->> 'lock_at') is not null then
    if coalesce((v ->> 'open')::boolean, false) and now() >= (v ->> 'lock_at')::timestamptz - interval '6 hours' and now() < (v ->> 'lock_at')::timestamptz then
      n := n + public.lcl_notify_many(array(select u from public.lcl_fans() u where not exists (select 1 from public.top4_picks t where t.user_id = u and t.season = v ->> 'season')),
        'prediction', '⏰ Top 4 picks close soon!', 'Choose your Top 4 teams before ' || public.lcl_ist_time((v ->> 'lock_at')::timestamptz) || '.',
        'account.html?tab=top4', 't4close:' || coalesce(v ->> 'lock_at', ''), 'high');
    end if;
    if now() >= (v ->> 'lock_at')::timestamptz and now() < (v ->> 'lock_at')::timestamptz + interval '1 day' and exists (select 1 from public.top4_picks) then
      n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'prediction', '🔓 Top 4 picks unlocked!',
        'Everyone''s Top 4 picks are now visible.', 'account.html?tab=top4', 't4open:' || coalesce(v ->> 'lock_at', ''));
    end if;
  end if;

  -- admin scheduled notifications that are due
  for s in select * from public.scheduled_notifications where status = 'scheduled' and send_at <= now() order by send_at loop
    k := public.lcl_notify_many(array(select public.lcl_audience(s.audience, s.target_ids)), s.category, s.title, s.body, s.url,
      coalesce(s.source, 'sched') || ':' || s.id, s.priority, true, coalesce(s.source, 'sched') || ':' || s.id);
    if s.popup then insert into public.lcl_notices (kind, title, body, ends_at) values (s.category, s.title, s.body, now() + interval '7 days'); end if;
    update public.scheduled_notifications set status = 'sent', sent_at = now(), recipients = k where id = s.id;
    n := n + k;
  end loop;

  -- deliver anything waiting
  if exists (select 1 from public.notifications where push_state = 'pending') then
    perform net.http_post(url := 'https://irowyqudtcthbgjciguy.supabase.co/functions/v1/lcl-push', body := '{}'::jsonb,
      headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 60000);
  end if;
  return n || ' new notification(s)';
end $$;
revoke all on function public.lcl_notify_tick() from public, anon, authenticated;

-- ───────────── 7. push queue for the lcl-push edge function (service role only) ─────────────
create or replace function public.push_claim(p_limit int default 100) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o jsonb;
begin
  update public.notifications set push_state = 'pending' where push_state = 'sending' and coalesce(pushed_at, created_at) < now() - interval '10 minutes';
  update public.notifications set push_state = 'skipped' where push_state = 'pending' and created_at < now() - interval '1 day';
  update public.notifications n set push_state = 'skipped' where push_state = 'pending'
    and (not exists (select 1 from public.push_subscriptions s where s.user_id = n.user_id)
         or exists (select 1 from public.notification_preferences p where p.user_id = n.user_id and not p.push));
  with c as (select id from public.notifications where push_state = 'pending' order by id limit p_limit for update skip locked),
  u as (update public.notifications n set push_state = 'sending', pushed_at = now() from c where n.id = c.id returning n.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'title', u.title, 'body', u.body, 'url', u.url, 'category', u.category, 'priority', u.priority,
    'subs', (select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) from public.push_subscriptions s where s.user_id = u.user_id))), '[]')
  into o from u;
  return o;
end $$;

create or replace function public.push_done(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.notification_delivery_logs (notification_id, subscription_id, user_id, status, http_status, error)
  select (x ->> 'n')::bigint, (x ->> 's')::bigint, n.user_id, case when (x ->> 'ok')::boolean then 'delivered' else 'failed' end, nullif(x ->> 'code', '')::int, left(x ->> 'err', 300)
  from jsonb_array_elements(p) x join public.notifications n on n.id = (x ->> 'n')::bigint;
  update public.push_subscriptions set last_ok_at = now(), fails = 0, updated_at = now()
  where id in (select (x ->> 's')::bigint from jsonb_array_elements(p) x where (x ->> 'ok')::boolean);
  update public.push_subscriptions set fails = fails + 1, updated_at = now()
  where id in (select (x ->> 's')::bigint from jsonb_array_elements(p) x where not (x ->> 'ok')::boolean);
  -- expired or removed devices
  delete from public.push_subscriptions where fails >= 5
     or id in (select (x ->> 's')::bigint from jsonb_array_elements(p) x where (x ->> 'code') in ('404', '410'));
  update public.notifications n set push_state = case when exists (select 1 from jsonb_array_elements(p) x where (x ->> 'n')::bigint = n.id and (x ->> 'ok')::boolean) then 'sent' else 'failed' end,
    pushed_at = now()
  where n.id in (select (x ->> 'n')::bigint from jsonb_array_elements(p) x);
end $$;
revoke all on function public.push_claim(int) from public, anon, authenticated;
revoke all on function public.push_done(jsonb) from public, anon, authenticated;
grant execute on function public.push_claim(int) to service_role;
grant execute on function public.push_done(jsonb) to service_role;
do $$ declare f text; begin
  foreach f in array array['lcl_notify(uuid,text,text,text,text,text,text,boolean,text)', 'lcl_notify_many(uuid[],text,text,text,text,text,text,boolean,text)',
    'lcl_audience(text,uuid[])', 'lcl_fans()', 'lcl_pred_board(jsonb)', 'lcl_pref_ok(uuid,text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop; end $$;

-- ───────────── 8. what fans call from the website ─────────────
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_device text, p_platform text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_active() then raise exception 'Please sign in again.'; end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then raise exception 'Invalid device address.'; end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, device, platform)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_device, 200), left(p_platform, 40))
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device,
    platform = excluded.platform, permission = 'granted', fails = 0, updated_at = now();
  insert into public.notification_preferences (user_id) values (auth.uid()) on conflict (user_id) do nothing;
end $$;
create or replace function public.push_unsubscribe(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;
create or replace function public.my_devices() returns table (id bigint, device text, platform text, created_at timestamptz, last_ok_at timestamptz, mine boolean)
language sql stable security definer set search_path = public as $$
  select id, device, platform, created_at, last_ok_at, true from public.push_subscriptions where user_id = auth.uid() order by created_at;
$$;

create or replace function public.my_notifications(p_limit int default 60) returns table (id bigint, category text, title text, body text, url text, priority text, created_at timestamptz, read boolean)
language sql stable security definer set search_path = public as $$
  select id, category, title, body, url, priority, created_at, read_at is not null from public.notifications
  where user_id = auth.uid() and deleted_at is null order by id desc limit least(coalesce(p_limit, 60), 300);
$$;
create or replace function public.notif_unread() returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from public.notifications where user_id = auth.uid() and deleted_at is null and read_at is null;
$$;
create or replace function public.notif_mark(p_ids bigint[], p_action text) returns void
language sql security definer set search_path = public as $$
  update public.notifications set
    read_at = case when p_action = 'read' then coalesce(read_at, now()) when p_action = 'unread' then null else read_at end,
    deleted_at = case when p_action = 'delete' then now() else deleted_at end
  where user_id = auth.uid() and (p_ids is null or id = any (p_ids)) and p_action in ('read', 'unread', 'delete');
$$;

create or replace function public.my_notif_prefs() returns jsonb language plpgsql security definer set search_path = public as $$
declare j jsonb;
begin
  if auth.uid() is null then return null; end if;
  insert into public.notification_preferences (user_id) values (auth.uid()) on conflict do nothing;
  select to_jsonb(p) - 'user_id' - 'updated_at' into j from public.notification_preferences p where user_id = auth.uid();
  return j;
end $$;
create or replace function public.set_notif_prefs(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_active() then raise exception 'Please sign in again.'; end if;
  insert into public.notification_preferences (user_id) values (auth.uid()) on conflict do nothing;
  update public.notification_preferences set
    match = coalesce((p ->> 'match')::boolean, match), fantasy = coalesce((p ->> 'fantasy')::boolean, fantasy),
    prediction = coalesce((p ->> 'prediction')::boolean, prediction), gold = coalesce((p ->> 'gold')::boolean, gold),
    birthday = coalesce((p ->> 'birthday')::boolean, birthday), festival = coalesce((p ->> 'festival')::boolean, festival),
    leaderboard = coalesce((p ->> 'leaderboard')::boolean, leaderboard), tournament = coalesce((p ->> 'tournament')::boolean, tournament),
    website = coalesce((p ->> 'website')::boolean, website), push = coalesce((p ->> 'push')::boolean, push), updated_at = now()
  where user_id = auth.uid();
  return public.my_notif_prefs();
end $$;

-- "Send me a test" button (max one per minute)
create or replace function public.push_test() returns bigint language plpgsql security definer set search_path = public as $$
declare k bigint;
begin
  if not public.is_active() then raise exception 'Please sign in again.'; end if;
  insert into public.notifications (user_id, category, title, body, url, dedupe, priority, source)
  values (auth.uid(), 'website', '🔔 Notifications are working!', 'This is a test from Legendary Cricket League. You will get match, fantasy, prediction and reward alerts here.',
    'account.html?tab=alerts', 'test:' || to_char(now(), 'YYYYMMDDHH24MI'), 'high', 'test')
  on conflict (user_id, dedupe) do nothing returning id into k;
  return k;
end $$;

-- ───────────── 9. admin ─────────────
create or replace function public.admin_notify_send(p_title text, p_body text, p_category text, p_audience text, p_users uuid[],
  p_url text, p_priority text, p_send_at timestamptz, p_popup boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k int; sid bigint; src text := 'admin:' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS');
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if coalesce(trim(p_title), '') = '' or coalesce(trim(p_body), '') = '' then raise exception 'Write a title and a message.'; end if;
  if p_category not in ('match', 'fantasy', 'prediction', 'gold', 'birthday', 'festival', 'leaderboard', 'tournament', 'website') then raise exception 'Unknown category.'; end if;
  if p_audience not in ('all', 'selected', 'fantasy', 'prediction', 'contest', 'reward', 'push') then raise exception 'Unknown audience.'; end if;
  if p_audience = 'selected' and cardinality(coalesce(p_users, '{}')) = 0 then raise exception 'Choose at least one fan.'; end if;
  if p_send_at is not null and p_send_at > now() + interval '1 minute' then
    insert into public.scheduled_notifications (title, body, category, audience, target_ids, url, priority, popup, send_at, created_by, source)
    values (left(p_title, 120), left(p_body, 600), p_category, p_audience, p_users, nullif(p_url, ''), coalesce(p_priority, 'normal'), coalesce(p_popup, false), p_send_at, auth.uid(), 'admin')
    returning id into sid;
    insert into public.admin_log (admin_id, action, detail) values (auth.uid(), 'notify_schedule', jsonb_build_object('id', sid, 'title', p_title, 'at', p_send_at));
    return jsonb_build_object('scheduled', sid, 'at', p_send_at);
  end if;
  k := public.lcl_notify_many(array(select public.lcl_audience(p_audience, p_users)), p_category, p_title, p_body, nullif(p_url, ''), src, coalesce(p_priority, 'normal'), true, src);
  if coalesce(p_popup, false) then insert into public.lcl_notices (kind, title, body, ends_at) values (p_category, left(p_title, 120), left(p_body, 2000), now() + interval '7 days'); end if;
  insert into public.admin_log (admin_id, action, detail) values (auth.uid(), 'notify_send', jsonb_build_object('source', src, 'title', p_title, 'recipients', k));
  return jsonb_build_object('sent', k, 'source', src);
end $$;

create or replace function public.admin_notify_cancel(p_id bigint) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  update public.scheduled_notifications set status = 'cancelled' where id = p_id and status = 'scheduled';
end $$;

-- maintenance: stored for the website banner + three alerts (3 h before, start, end)
create or replace function public.admin_maintenance(p_start timestamptz, p_end timestamptz, p_message text, p_services text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare msg text := coalesce(nullif(trim(p_message), ''), 'Our website will undergo scheduled maintenance. Some features may be temporarily unavailable. We appreciate your patience.');
  svc text := nullif(trim(p_services), '');
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_end <= p_start then raise exception 'The end time must be after the start time.'; end if;
  update public.scheduled_notifications set status = 'cancelled' where source = 'maint' and status = 'scheduled';
  insert into public.app_settings (key, value, updated_at) values ('maintenance', jsonb_build_object('from', p_start, 'to', p_end, 'title', '⚙ LCL maintenance notice',
    'message', msg, 'services', svc, 'cancelled', false, 'notice_hours', 12), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  if p_start - interval '3 hours' > now() then
    insert into public.scheduled_notifications (title, body, category, audience, priority, popup, send_at, created_by, source, url)
    values ('⚙ LCL maintenance notice', msg || ' ' || to_char(p_start at time zone 'Asia/Kolkata', 'FMDD Mon, FMHH12:MI AM') || ' – ' || to_char(p_end at time zone 'Asia/Kolkata', 'FMHH12:MI AM') || ' IST.'
      || coalesce(' Affected: ' || svc || '.', ''), 'website', 'all', 'high', true, p_start - interval '3 hours', auth.uid(), 'maint', 'index.html');
  end if;
  insert into public.scheduled_notifications (title, body, category, audience, priority, send_at, created_by, source, url)
  values ('⚙ Maintenance has started', 'Some features may be unavailable until ' || public.lcl_ist_time(p_end) || '.' || coalesce(' Affected: ' || svc || '.', ''), 'website', 'all', 'normal', greatest(p_start, now()), auth.uid(), 'maint', 'index.html'),
         ('✅ Maintenance complete', 'Legendary Cricket League is fully back. Thank you for your patience!', 'website', 'all', 'normal', p_end, auth.uid(), 'maint', 'index.html');
  return jsonb_build_object('from', p_start, 'to', p_end);
end $$;
create or replace function public.admin_maintenance_cancel() returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  update public.scheduled_notifications set status = 'cancelled' where source = 'maint' and status = 'scheduled';
  update public.app_settings set value = value || '{"cancelled": true}'::jsonb, updated_at = now() where key = 'maintenance';
end $$;
-- the banner on every page reads this (no sign-in needed)
create or replace function public.maintenance_info() returns jsonb language sql stable security definer set search_path = public as $$
  select value from public.app_settings where key = 'maintenance';
$$;
grant execute on function public.maintenance_info() to anon, authenticated;

create or replace function public.admin_notify_overview() returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  return jsonb_build_object(
    'totals', (select jsonb_build_object('created', count(*), 'pushed', count(*) filter (where push_state = 'sent'), 'failed', count(*) filter (where push_state = 'failed'),
        'waiting', count(*) filter (where push_state in ('pending', 'sending')), 'today', count(*) filter (where created_at > now() - interval '1 day')) from public.notifications),
    'deliveries', (select jsonb_build_object('ok', count(*) filter (where status = 'delivered'), 'failed', count(*) filter (where status = 'failed')) from public.notification_delivery_logs),
    'scheduled', (select coalesce(jsonb_agg(to_jsonb(s) order by s.send_at desc), '[]') from (select id, title, category, audience, send_at, status, recipients, source from public.scheduled_notifications order by send_at desc limit 30) s),
    'batches', (select coalesce(jsonb_agg(b order by b.at desc), '[]') from (
        select n.source, min(n.title) title, min(n.category) category, min(n.created_at) at, count(*) recipients,
          count(*) filter (where n.push_state = 'sent') pushed, count(*) filter (where n.read_at is not null) opened,
          (select count(*) from public.notification_delivery_logs l join public.notifications z on z.id = l.notification_id where z.source = n.source and l.status = 'failed') failed
        from public.notifications n where n.source like 'admin:%' or n.source like 'sched:%' or n.source like 'maint:%' group by n.source order by min(n.created_at) desc limit 30) b),
    'recent_auto', (select coalesce(jsonb_agg(a), '[]') from (select category, title, count(*) n, max(created_at) at from public.notifications where source = 'auto' and created_at > now() - interval '3 days'
        group by category, title order by max(created_at) desc limit 25) a),
    'fans', (select coalesce(jsonb_agg(f order by f.devices desc, f.name), '[]') from (
        select p.id, coalesce(p.full_name, 'Member') name, (select count(*) from public.push_subscriptions s where s.user_id = p.id) devices,
          (select string_agg(distinct coalesce(s.platform, '?'), ', ') from public.push_subscriptions s where s.user_id = p.id) platforms,
          (select max(s.last_ok_at) from public.push_subscriptions s where s.user_id = p.id) last_ok,
          coalesce((select push from public.notification_preferences q where q.user_id = p.id), true) push_on
        from public.profiles p where not coalesce(p.blocked, false)) f),
    'maintenance', (select value from public.app_settings where key = 'maintenance'));
end $$;

-- ───────────── 10. templates for the admin form ─────────────
insert into public.notification_templates (id, category, title, body, url, sort) values
 ('match-soon', 'match', '🏏 MATCH STARTING SOON!', 'Mumbai Indians vs Lucknow Super Giants begins in 30 minutes. Get ready for another exciting battle!', 'index.html', 1),
 ('fantasy-ready', 'fantasy', '🏏 YOUR FANTASY BATTLE IS READY!', 'Your contest starts in 30 minutes. Check your selected players before the contest locks!', 'account.html?tab=fantasy', 2),
 ('pred-close', 'prediction', '⏰ PREDICTION CLOSING SOON!', 'Only 15 minutes remaining! Submit your prediction before the deadline.', 'account.html?tab=predict', 3),
 ('gold-ready', 'gold', '🪙 YOUR GOLD IS READY!', 'Your LCL Gold Mining storage is full. 10.0000 Gold Coins are waiting! Open LCL and claim your reward.', 'account.html?tab=rewards', 4),
 ('xmas', 'festival', '🎄 LCL CHRISTMAS GIFT!', 'A special Christmas reward is waiting! Log in between 18 and 24 December to become eligible. 50 Gold Coins will be shared among eligible fans.', 'account.html?tab=rewards', 5),
 ('newyear', 'festival', '🎆 LCL NEW YEAR CELEBRATION!', 'Start the New Year with a special gift! 30 Gold Coins will be shared among eligible LCL fans. Log in before 31 December to secure your eligibility.', 'account.html?tab=rewards', 6),
 ('update', 'website', '🚀 NEW ON LCL', 'We just released new features on the LCL website. Take a look!', 'index.html', 7),
 ('maint', 'website', '⚙ LCL MAINTENANCE NOTICE', 'Our website will undergo scheduled maintenance. Some features may be temporarily unavailable. We appreciate your patience.', 'index.html', 8),
 ('survey', 'website', '⭐ YOUR OPINION MATTERS!', 'Help us improve Legendary Cricket League. Rate your experience and share your suggestions.', 'account.html?survey=1', 9)
on conflict (id) do update set category = excluded.category, title = excluded.title, body = excluded.body, url = excluded.url, sort = excluded.sort;

-- general announcements carry no season number
update public.lcl_notices set title = trim(regexp_replace(title, '\s*\m(Season\s*\d+|S0?\d+)\M\s*', ' ', 'gi')) where title ~* '\m(Season\s*\d+|S0?\d+)\M';

-- ───────────── 11. run every 5 minutes ─────────────
select cron.unschedule('lcl-notify') where exists (select 1 from cron.job where jobname = 'lcl-notify');
select cron.schedule('lcl-notify', '*/5 * * * *', 'select public.lcl_notify_tick()');

select 'Notifications installed ✓' as result;
