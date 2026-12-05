-- LCL gold coin login bonus: claim 1 coin by tapping "Claim" once 10 hours have passed since the last claim.
-- The next 10 hours start from the moment of claiming. my_wallet no longer adds the bonus by itself. Safe to run again.
create or replace function public.my_wallet()
returns table (coins int, next_bonus_at timestamptz, welcome boolean, bonus int, diamonds int)
language plpgsql security definer set search_path = public as $$
declare w public.lcl_wallets; is_new boolean := false;
begin
  if auth.uid() is null or not public.is_active() then return; end if;
  perform pg_advisory_xact_lock(hashtext('wallet:' || auth.uid()));
  select * into w from public.lcl_wallets where user_id = auth.uid();
  if w.user_id is null then
    insert into public.lcl_wallets (user_id, coins, last_bonus_at) values (auth.uid(), 0, now());
    perform public.coin_move(auth.uid(), 10, 'welcome', null); is_new := true;
  end if;
  return query select x.coins, coalesce(x.last_bonus_at, now() - interval '10 hours') + interval '10 hours', is_new, 0, x.diamonds
    from public.lcl_wallets x where x.user_id = auth.uid();
end $$;

create or replace function public.claim_bonus()
returns table (coins int, next_bonus_at timestamptz, welcome boolean, bonus int, diamonds int)
language plpgsql security definer set search_path = public as $$
declare w public.lcl_wallets;
begin
  if auth.uid() is null or not public.is_active() then raise exception 'Please sign in again.'; end if;
  perform pg_advisory_xact_lock(hashtext('wallet:' || auth.uid()));
  select * into w from public.lcl_wallets where user_id = auth.uid();
  if w.user_id is null then return query select * from public.my_wallet(); return; end if;
  if w.last_bonus_at is not null and now() < w.last_bonus_at + interval '10 hours' then
    raise exception 'Your next free coin is ready at %.', to_char((w.last_bonus_at + interval '10 hours') at time zone 'Asia/Kolkata', 'HH12:MI AM') || ' IST';
  end if;
  update public.lcl_wallets set last_bonus_at = now() where user_id = auth.uid();
  perform public.coin_move(auth.uid(), 1, 'bonus', null);
  return query select x.coins, x.last_bonus_at + interval '10 hours', false, 1, x.diamonds from public.lcl_wallets x where x.user_id = auth.uid();
end $$;
grant execute on function public.my_wallet(), public.claim_bonus() to authenticated;
