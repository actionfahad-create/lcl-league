-- LCL S09 fantasy contests (free, for fun): 3-, 5- and 10-player battles per match, plus private challenges by code.
-- Every member with a saved team is also in the overall leaderboard automatically. Safe to run again.

create table if not exists public.fantasy_contests (
  id         bigint generated always as identity primary key,
  match_id   text not null references public.prediction_matches(match_id) on delete cascade,
  size       int  not null check (size in (2, 3, 5, 10)),
  code       text unique,                     -- set for private challenges
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists fantasy_contests_match on public.fantasy_contests(match_id, size);
create table if not exists public.fantasy_contest_entries (
  contest_id bigint not null references public.fantasy_contests(id) on delete cascade,
  user_id    uuid   not null references public.profiles(id) on delete cascade,
  joined_at  timestamptz not null default now(),
  primary key (contest_id, user_id)
);
alter table public.fantasy_contests enable row level security;
alter table public.fantasy_contest_entries enable row level security;
-- no direct table access: everything goes through the functions below
drop policy if exists fc_admin on public.fantasy_contests;
create policy fc_admin on public.fantasy_contests for select to authenticated using (public.is_admin());
drop policy if exists fce_admin on public.fantasy_contest_entries;
create policy fce_admin on public.fantasy_contest_entries for select to authenticated using (public.is_admin());

-- may this member enter contests for this match? (signed in, active, team saved, match not started)
create or replace function public.fc_can_enter(m text) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and public.is_active()
     and exists (select 1 from public.prediction_matches where match_id = m and open and now() < starts_at)
     and exists (select 1 from public.fantasy_match_teams where match_id = m and user_id = auth.uid());
$$;

-- Quick join: put me in the first public contest of this size that still has a free spot (or start a new one)
create or replace function public.join_contest(p_match text, p_size int) returns bigint
language plpgsql security definer set search_path = public as $$
declare c bigint;
begin
  if p_size not in (3, 5, 10) then raise exception 'Choose a 3, 5 or 10 player contest.'; end if;
  if not public.fc_can_enter(p_match) then raise exception 'Save your team first. Contests close when the match starts.'; end if;
  perform pg_advisory_xact_lock(hashtext(p_match || ':' || p_size));
  select e.contest_id into c from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
    where f.match_id = p_match and f.size = p_size and f.code is null and e.user_id = auth.uid() limit 1;
  if c is not null then raise exception 'You are already in a % player contest for this match.', p_size; end if;
  select f.id into c from public.fantasy_contests f
    where f.match_id = p_match and f.size = p_size and f.code is null
      and (select count(*) from public.fantasy_contest_entries e where e.contest_id = f.id) < f.size
    order by f.id limit 1;
  if c is null then insert into public.fantasy_contests (match_id, size, created_by) values (p_match, p_size, auth.uid()) returning id into c; end if;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (c, auth.uid());
  return c;
end $$;

-- Private challenge: create a contest with a share code (2, 3, 5 or 10 players), creator joins it
create or replace function public.create_challenge(p_match text, p_size int) returns text
language plpgsql security definer set search_path = public as $$
declare c bigint; k text;
begin
  if p_size not in (2, 3, 5, 10) then raise exception 'Choose 2, 3, 5 or 10 players.'; end if;
  if not public.fc_can_enter(p_match) then raise exception 'Save your team first. Contests close when the match starts.'; end if;
  if (select count(*) from public.fantasy_contests where match_id = p_match and created_by = auth.uid() and code is not null) >= 5 then raise exception 'You can create up to 5 challenges per match.'; end if;
  loop
    k := upper(substr(translate(md5(random()::text || clock_timestamp()::text), '01', 'XY'), 1, 6));
    exit when length(k) = 6 and not exists (select 1 from public.fantasy_contests where code = k);
  end loop;
  insert into public.fantasy_contests (match_id, size, code, created_by) values (p_match, p_size, k, auth.uid()) returning id into c;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (c, auth.uid());
  return k;
end $$;

-- Join a private challenge with its code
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
  insert into public.fantasy_contest_entries (contest_id, user_id) values (f.id, auth.uid());
  return f.match_id;
end $$;

-- What a match's contests look like right now (for the contest cards)
create or replace function public.contest_status(p_match text)
returns table (size int, joined boolean, contest_id bigint, filled int, contests int)
language sql stable security definer set search_path = public as $$
  with mine as (select f.size, f.id from public.fantasy_contests f join public.fantasy_contest_entries e on e.contest_id = f.id
                where f.match_id = p_match and f.code is null and e.user_id = auth.uid()),
       cnt as (select f.id, f.size, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id) n
               from public.fantasy_contests f where f.match_id = p_match and f.code is null)
  select s, exists (select 1 from mine where mine.size = s),
         coalesce((select id from mine where mine.size = s), (select id from cnt where cnt.size = s and n < s order by id limit 1)),
         coalesce((select n from cnt where cnt.id = (select id from mine where mine.size = s)), (select n from cnt where cnt.size = s and n < s order by id limit 1), 0),
         (select count(*)::int from cnt where cnt.size = s)
  from unnest(array[3, 5, 10]) s
  where auth.uid() is not null;
$$;

-- Contests I am in, with every member (first names; "who" matches games_fantasy so teams/points can be joined after the start)
create or replace function public.my_contests()
returns table (contest_id bigint, match_id text, size int, code text, is_private boolean, who text, name text, is_me boolean, members int)
language sql stable security definer set search_path = public as $$
  select f.id, f.match_id, f.size, f.code, f.code is not null, md5(e.user_id::text), split_part(coalesce(p.full_name, 'Member'), ' ', 1), e.user_id = auth.uid(),
         (select count(*)::int from public.fantasy_contest_entries x where x.contest_id = f.id)
  from public.fantasy_contests f
  join public.fantasy_contest_entries e on e.contest_id = f.id
  left join public.profiles p on p.id = e.user_id
  where f.id in (select contest_id from public.fantasy_contest_entries where user_id = auth.uid())
  order by f.id, e.joined_at;
$$;

grant execute on function public.join_contest(text, int), public.create_challenge(text, int), public.join_challenge(text),
  public.contest_status(text), public.my_contests() to authenticated;

-- Look up a challenge code (for invite links): which match, how full, who made it
create or replace function public.challenge_info(p_code text)
returns table (match_id text, size int, filled int, creator text)
language sql stable security definer set search_path = public as $$
  select f.match_id, f.size, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id),
         split_part(coalesce(p.full_name, 'Member'), ' ', 1)
  from public.fantasy_contests f left join public.profiles p on p.id = f.created_by
  where f.code = upper(trim(p_code)) and auth.uid() is not null;
$$;
grant execute on function public.challenge_info(text) to authenticated;
