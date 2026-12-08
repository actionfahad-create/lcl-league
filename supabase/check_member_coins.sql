-- READ ONLY: shows every member whose name contains "sree" or "raj", with mobile, coins and recent coin history.
-- Nothing is changed. Edit the two names on the next line to check someone else.
with m as (
  select p.id, p.full_name, p.mobile, p.created_at, u.last_sign_in_at, coalesce(w.coins, 0) coins, w.last_bonus_at
  from public.profiles p left join auth.users u on u.id = p.id left join public.lcl_wallets w on w.user_id = p.id
  where p.full_name ilike '%sree%' or p.full_name ilike '%raj%'
)
select m.full_name, m.mobile, m.coins, to_char(m.created_at at time zone 'Asia/Dubai', 'DD Mon HH24:MI') joined,
       to_char(m.last_sign_in_at at time zone 'Asia/Dubai', 'DD Mon HH24:MI') last_login,
       (select string_agg(l.reason || ' ' || case when l.delta > 0 then '+' else '' end || l.delta || ' (' || to_char(l.created_at at time zone 'Asia/Dubai', 'DD Mon HH24:MI') || ')', ', ' order by l.id desc)
          from (select * from public.lcl_coin_log x where x.user_id = m.id order by x.id desc limit 12) l) recent_coins
from m order by m.coins desc;
