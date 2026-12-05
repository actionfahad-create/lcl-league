-- LCL S09 contest prizes: 3-player 2 coins, 5-player 3 coins, 10-player 5 coins (battles and private challenges).
-- Every contest needs at least 3 players: with fewer, no prize and paid entries are refunded. Safe to run again.
create or replace function public.fc_prize(sz int) returns int language sql immutable as $$
  select case sz when 3 then 2 when 5 then 3 when 10 then 5 else 0 end;
$$;

create or replace function public.create_challenge(p_match text, p_size int) returns text
language plpgsql security definer set search_path = public as $$
declare c bigint; k text; fee int := coalesce(public.fc_fee(p_match), 1);
begin
  if p_size not in (3, 5, 10) then raise exception 'Choose 3, 5 or 10 players.'; end if;
  if not public.fc_can_enter(p_match) then raise exception 'Save your team first. Contests close when the match locks.'; end if;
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
          select e.user_id, coalesce((select sum(round(coalesce((p_points ->> pl)::numeric, 0) *
                   case when pl = t.captain then 2 when pl = t.vice then 1.5 else 1 end, 1)) from unnest(t.players) pl), 0) pts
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
