-- LCL S09: from 6 Dec 2026 (IST) predictions, fantasy teams and contests lock 30 minutes before the scheduled start.
-- Earlier matches lock at the start. Safe to run again.
create or replace function public.lock_at(m text) returns timestamptz
language sql stable security definer set search_path = public as $$
  select starts_at - case when starts_at >= timestamptz '2026-12-06 00:00:00+05:30' then interval '30 minutes' else interval '0' end
  from public.prediction_matches where match_id = m;
$$;

create or replace function public.vote_allowed(m text, p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.prediction_matches
                 where match_id = m and open and now() < public.lock_at(m) and p in (team_a, team_b));
$$;

create or replace function public.fm_allowed(m text, pl text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.prediction_matches where match_id = m and open and now() < public.lock_at(m))
     and (select count(distinct x) from unnest(pl) x) = 6
     and not exists (select 1 from unnest(pl) x where char_length(x) > 80);
$$;

create or replace function public.fc_can_enter(m text) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and public.is_active()
     and exists (select 1 from public.prediction_matches where match_id = m and open and now() < public.lock_at(m))
     and exists (select 1 from public.fantasy_match_teams where match_id = m and user_id = auth.uid());
$$;
