-- LCL contests: leave a contest that is not full yet (until the match locks). Full contests can't be left.
-- Paid entries are refunded; an empty contest is removed; leaving your last contest of a match also takes you out of its LCL Battle.
create or replace function public.leave_contest(p_contest bigint) returns int
language plpgsql security definer set search_path = public as $$
declare f public.fantasy_contests; n int; lc bigint;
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
  if not exists (select 1 from public.fantasy_contest_entries e join public.fantasy_contests g on g.id = e.contest_id
                 where g.match_id = f.match_id and g.size <> 100 and e.user_id = auth.uid()) then
    select id into lc from public.fantasy_contests where match_id = f.match_id and size = 100;
    delete from public.fantasy_contest_entries where contest_id = lc and user_id = auth.uid();
    if not exists (select 1 from public.fantasy_contest_entries where contest_id = lc) then delete from public.fantasy_contests where id = lc; end if;
  end if;
  return f.fee;
end $$;
grant execute on function public.leave_contest(bigint) to authenticated;
