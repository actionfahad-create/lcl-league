-- LCL daily automatic notifications (all fans). Safe to run again.
--  • 4:00 PM IST on match days: "Match night" with tonight's matches and times
--  • 12:00 PM IST daily: gold reminder to every fan with gold waiting in the mine (skipped if a "gold is ready" alert came today)
--  • 6:00 PM IST on birthday / anniversary days: last call for fans who have not opened LCL today
-- Each one is sent once per day per fan; the 5-minute job delivers them to phones.
create or replace function public.lcl_notify_daily() returns text
language plpgsql security definer set search_path = public as $$
declare ist timestamp := now() at time zone 'Asia/Kolkata'; today date := public.lcl_ist(); n int := 0; lst text; p public.lcl_pools; w record;
begin
  -- match night
  if extract(hour from ist) >= 16 then
    select string_agg(initcap(team_a) || ' vs ' || initcap(team_b) || ' · ' || to_char(starts_at at time zone 'Asia/Kolkata', 'FMHH12:MI AM') || ' IST (' || to_char(starts_at at time zone 'Asia/Dubai', 'FMHH12:MI AM') || ' UAE)', E'\n' order by starts_at)
      into lst from public.prediction_matches where public.lcl_ist(starts_at) = today and starts_at > now();
    if lst is not null then
      n := n + public.lcl_notify_many(array(select public.lcl_fans()), 'match', '🏏 Match night!',
        'Tonight:' || E'\n' || lst || E'\n' || 'Submit your predictions and pick your fantasy team before the lock!',
        'account.html?tab=predict', 'night:' || today);
    end if;
  end if;
  -- gold reminder
  if extract(hour from ist) >= 12 then
    for w in select wl.user_id, public.lcl_mined(wl.mine_from) g from public.lcl_wallets wl
             where wl.mine_from is not null and public.lcl_mined(wl.mine_from) >= 1 loop
      if exists (select 1 from public.notifications x where x.user_id = w.user_id and x.dedupe like 'goldfull:%' and x.created_at > now() - interval '20 hours') then continue; end if;
      n := n + coalesce((select 1 from (select public.lcl_notify(w.user_id, 'gold', '🪙 Don''t forget your gold!',
        'You have ' || public.lcl_c4(w.g) || ' gold waiting in your LCL mine. Open LCL and claim it to keep mining!',
        'account.html?tab=rewards', 'goldday:' || today) z) q where z is not null), 0);
    end loop;
  end if;
  -- birthday / anniversary last call
  if extract(hour from ist) >= 18 then
    for p in select * from public.lcl_pools where enabled and kind in ('birthday', 'anniversary') and start_day = today and end_day = today loop
      n := n + public.lcl_notify_many(array(select u from public.lcl_fans() u where not exists (select 1 from public.lcl_logins l where l.user_id = u and l.day = today)),
        'birthday', '⏳ Last call: ' || regexp_replace(p.title, '^\S+\s*', ''),
        'Open LCL before midnight (IST) to share the 🪙' || public.lcl_c4(p.amount) || ' celebration pool!', 'account.html?tab=rewards', 'pool-eve:' || p.id, 'high');
    end loop;
  end if;
  return n || ' daily notification(s)';
end $$;
revoke all on function public.lcl_notify_daily() from public, anon, authenticated;

select cron.unschedule('lcl-notify-daily') where exists (select 1 from cron.job where jobname = 'lcl-notify-daily');
select cron.schedule('lcl-notify-daily', '2-59/5 * * * *', 'select public.lcl_notify_daily()');
select 'Daily notifications scheduled ✓' as result;
