-- LCL automatic contest payouts. Every 10 minutes the database reads the website's scorecard file
-- (https://lcl-league.netlify.app/data/s09.json) and pays the winners of any finished match whose scorecard is up.
-- No admin sign-in needed any more. Safe to run again.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- payout logic without the admin check (only the database itself may call it)
create or replace function public.settle_core(p_match text, p_points jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int := 0; r record;
begin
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
revoke all on function public.settle_core(text, jsonb) from public, anon, authenticated;

-- the admin button keeps working, it just uses the same logic
create or replace function public.settle_contests(p_match text, p_points jsonb) returns int
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  return public.settle_core(p_match, p_points);
end $$;

create table if not exists public.lcl_auto (id int primary key default 1 check (id = 1), req bigint, last_run timestamptz, last_note text);
alter table public.lcl_auto enable row level security;
insert into public.lcl_auto (id) values (1) on conflict do nothing;

-- read the last downloaded scorecard file, pay out finished matches, then ask for a fresh copy
create or replace function public.lcl_auto_settle() returns text
language plpgsql security definer set search_path = public, extensions as $$
declare a public.lcl_auto; st int; body text; feed jsonb; r jsonb; pts jsonb; al record; mid text; pids text[]; n int := 0; note text := 'no file yet';
begin
  select * into a from public.lcl_auto where id = 1;
  if a.req is not null then
    select status_code, content into st, body from net._http_response where id = a.req;
    if st = 200 then
      feed := body::jsonb; note := 'ok';
      pids := array(select p ->> 'id' from jsonb_array_elements(feed -> 'teams') t, jsonb_array_elements(t -> 'players') p);
      for r in select * from jsonb_array_elements(coalesce(feed -> 'results', '[]')) loop
        pts := coalesce(r -> 'points', '{}');
        -- teams saved under an old player name still score after a name fix
        for al in select key, value #>> '{}' v from jsonb_each(coalesce(feed -> 'aliases', '{}')) loop
          if not pts ? al.key and pts ? al.v and not (al.key = any (pids)) then pts := pts || jsonb_build_object(al.key, pts -> al.v); end if;
        end loop;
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
  update public.lcl_auto set req = net.http_get('https://lcl-league.netlify.app/data/s09.json?t=' || extract(epoch from now())::bigint),
    last_run = now(), last_note = note || ' · ' || n || ' contest(s) settled' where id = 1;
  return note || ' · ' || n || ' contest(s) settled';
end $$;
revoke all on function public.lcl_auto_settle() from public, anon, authenticated;

-- every 10 minutes
select cron.schedule('lcl-auto-settle', '*/10 * * * *', 'select public.lcl_auto_settle()');
-- first run now (downloads the file; the next run 10 minutes later pays out)
select public.lcl_auto_settle();
