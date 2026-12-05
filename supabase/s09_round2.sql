-- LCL contests round 2. Safe to run again.
--  1. Battles fill one at a time: the next 3/5/10-player contest only opens when the current one is full.
--  2. LCL Battle: everyone who joins any battle or challenge for a match is automatically in that match's
--     free LCL Battle (winner gets 2 gold coins). Today's entries are added too.
--  3. Contest results for everyone: all contests of matches that have started, with teams, for the results page.
--  4. Celebration gifts: on an LCL member's birthday or wedding anniversary, every fan who signs in that day (India date)
--     gets a random 2-7 gold coin gift from LCL with a celebration message. Admins can also gift 1-7 coins by hand.

-- 1. one contest at a time
drop function if exists public.contest_status(text);
create or replace function public.contest_status(p_match text)
returns table (size int, mine int, contests int, open_id bigint, open_filled int, fee int, in_open boolean, open_no int)
language sql stable security definer set search_path = public as $$
  with cnt as (select f.id, f.size, f.fee, (select count(*)::int from public.fantasy_contest_entries e where e.contest_id = f.id) n,
                      exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid()) me,
                      row_number() over (partition by f.size order by f.id)::int no
               from public.fantasy_contests f where f.match_id = p_match and f.code is null and f.size in (3, 5, 10)),
       op as (select distinct on (size) * from cnt where n < size order by size, id)
  select s,
         (select count(*)::int from cnt where cnt.size = s and me),
         (select count(*)::int from cnt where cnt.size = s),
         (select id from op where op.size = s),
         coalesce((select n from op where op.size = s), 0),
         coalesce((select fee from op where op.size = s), public.fc_fee(p_match), 1),
         coalesce((select me from op where op.size = s), false),
         (select no from op where op.size = s)
  from unnest(array[3, 5, 10]) s
  where auth.uid() is not null;
$$;

create or replace function public.join_contest(p_match text, p_size int) returns bigint
language plpgsql security definer set search_path = public as $$
declare c bigint; fee int; mine int; total int; me_in boolean; k int;
begin
  if p_size not in (3, 5, 10) then raise exception 'Choose a 3, 5 or 10 player contest.'; end if;
  if not public.fc_can_enter(p_match) then raise exception 'Save your team first (6 players, captain and vice-captain). Contests close when the match locks.'; end if;
  perform pg_advisory_xact_lock(hashtext(p_match || ':' || p_size));
  select count(*) into mine from public.fantasy_contest_entries e join public.fantasy_contests f on f.id = e.contest_id
    where f.match_id = p_match and f.size = p_size and f.code is null and e.user_id = auth.uid();
  if mine >= 4 then raise exception 'You can join up to 4 %-player contests per match.', p_size; end if;
  select f.id, f.fee, exists (select 1 from public.fantasy_contest_entries e where e.contest_id = f.id and e.user_id = auth.uid()),
         (select count(*) from public.fantasy_contests g where g.match_id = f.match_id and g.size = f.size and g.code is null and g.id <= f.id)
    into c, fee, me_in, k
    from public.fantasy_contests f
    where f.match_id = p_match and f.size = p_size and f.code is null
      and (select count(*) from public.fantasy_contest_entries e where e.contest_id = f.id) < f.size
    order by f.id limit 1;
  if c is not null and me_in then raise exception 'You are in %-player contest #% already. The next one opens when #% is full.', p_size, k, k; end if;
  if c is null then
    select count(*) into total from public.fantasy_contests where match_id = p_match and size = p_size and code is null;
    if total >= 10 then raise exception 'All 10 %-player contests for this match are full.', p_size; end if;
    fee := coalesce(public.fc_fee(p_match), 1);
    insert into public.fantasy_contests (match_id, size, created_by, fee) values (p_match, p_size, auth.uid(), fee) returning id into c;
  end if;
  if fee > 0 then perform public.coin_move(auth.uid(), -fee, 'contest', c); end if;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (c, auth.uid());
  return c;
end $$;

-- 2. LCL Battle (size 100 = the match's free LCL Battle)
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'public.fantasy_contests'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%size%' loop
    execute format('alter table public.fantasy_contests drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.fantasy_contests add constraint fc_size check (size in (2, 3, 5, 10, 100));
create unique index if not exists fantasy_contests_lcl on public.fantasy_contests(match_id) where size = 100;

create or replace function public.fc_prize(sz int) returns int language sql immutable as $$
  select case sz when 3 then 2 when 5 then 3 when 10 then 5 when 100 then 2 else 0 end;
$$;

create or replace function public.fc_lcl_join() returns trigger
language plpgsql security definer set search_path = public as $$
declare m text; sz int; lc bigint;
begin
  select match_id, size into m, sz from public.fantasy_contests where id = new.contest_id;
  if sz = 100 then return new; end if;
  insert into public.fantasy_contests (match_id, size, fee) values (m, 100, 0) on conflict (match_id) where size = 100 do nothing;
  select id into lc from public.fantasy_contests where match_id = m and size = 100;
  insert into public.fantasy_contest_entries (contest_id, user_id) values (lc, new.user_id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists fce_lcl on public.fantasy_contest_entries;
create trigger fce_lcl after insert on public.fantasy_contest_entries for each row execute function public.fc_lcl_join();

-- add everyone who already joined a battle/challenge (today's matches too)
insert into public.fantasy_contests (match_id, size, fee)
  select distinct f.match_id, 100, 0 from public.fantasy_contests f where f.size <> 100
  on conflict (match_id) where size = 100 do nothing;
insert into public.fantasy_contest_entries (contest_id, user_id)
  select distinct l.id, e.user_id from public.fantasy_contest_entries e
  join public.fantasy_contests f on f.id = e.contest_id and f.size <> 100
  join public.fantasy_contests l on l.match_id = f.match_id and l.size = 100
  on conflict do nothing;

-- 3. results for everyone: every contest of a started match (last 14 days), its members and their teams
create or replace function public.contest_board()
returns table (match_id text, contest_id bigint, size int, is_private boolean, no int, settled boolean, who text, name text, is_me boolean,
               players text[], subs text[], captain text, vice text)
language sql stable security definer set search_path = public as $$
  with fc as (select f.*, row_number() over (partition by f.match_id, f.size, f.code is null order by f.id)::int no
              from public.fantasy_contests f join public.prediction_matches m on m.match_id = f.match_id
              where now() >= m.starts_at and m.starts_at > now() - interval '14 days')
  select fc.match_id, fc.id, fc.size, fc.code is not null, fc.no, fc.settled_at is not null, md5(e.user_id::text),
         split_part(coalesce(p.full_name, 'Member'), ' ', 1), e.user_id = auth.uid(), t.players, t.subs, t.captain, t.vice
  from fc join public.fantasy_contest_entries e on e.contest_id = fc.id
  left join public.profiles p on p.id = e.user_id
  left join public.fantasy_match_teams t on t.match_id = fc.match_id and t.user_id = e.user_id
  where auth.uid() is not null and public.is_active()
  order by fc.match_id, fc.size, fc.id;
$$;

-- 4. admin gifts
create table if not exists public.lcl_gifts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  coins int not null check (coins between 1 and 7),
  kind text not null default 'gift',
  message text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  seen_at timestamptz
);
alter table public.lcl_gifts add column if not exists cel_day date;
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'public.lcl_gifts'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%coins%' loop
    execute format('alter table public.lcl_gifts drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.lcl_gifts add constraint lcl_gifts_coins check (coins between 1 and 7);
create unique index if not exists lcl_gifts_cel on public.lcl_gifts(user_id, cel_day) where cel_day is not null;
alter table public.lcl_gifts enable row level security;
drop policy if exists g_admin on public.lcl_gifts;
create policy g_admin on public.lcl_gifts for select to authenticated using (public.is_admin());

create or replace function public.admin_gift(p_user uuid, p_coins int, p_kind text, p_message text) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_coins not between 1 and 7 then raise exception 'Gift 1 to 7 coins.'; end if;
  if exists (select 1 from public.lcl_gifts where user_id = p_user and kind = p_kind and p_kind in ('birthday', 'anniversary') and created_at > now() - interval '300 days')
    then raise exception 'This member already got a % gift this year.', p_kind; end if;
  insert into public.lcl_gifts (user_id, coins, kind, message, created_by) values (p_user, p_coins, coalesce(p_kind, 'gift'), left(p_message, 500), auth.uid());
  select public.coin_move(p_user, p_coins, coalesce(p_kind, 'gift'), null) into n;
  return n;
end $$;

-- LCL members' birthdays & anniversaries (day and month only), same list as the website's home-page wishes
create table if not exists public.lcl_celebrations (md text not null, kind text not null check (kind in ('bday', 'anniv')), name text not null, primary key (md, kind, name));
alter table public.lcl_celebrations enable row level security;
delete from public.lcl_celebrations;
insert into public.lcl_celebrations (md, kind, name) values
  ('01-06','anniv','Mohammed Jaseel'),
  ('01-08','bday','Midlaj K'),
  ('01-09','bday','Fadil'),
  ('01-10','bday','Muhammed Ajmal Khan S'),
  ('01-11','bday','Alex P Kurian'),
  ('01-11','bday','Shiyas Noushad'),
  ('01-16','bday','Subin Raj'),
  ('01-21','bday','Jesin Jamal'),
  ('01-22','bday','Abhishek M S'),
  ('01-26','bday','Georgekutty Abraham'),
  ('01-28','bday','Amareesh A R'),
  ('02-02','bday','Fasal Firshin'),
  ('02-04','anniv','Shoukathali'),
  ('02-05','bday','Abhilash G S'),
  ('02-05','bday','Mohammed Jaseel'),
  ('02-14','bday','Mohammed Arshal'),
  ('02-17','bday','Murali'),
  ('02-23','bday','Sachin S'),
  ('02-26','bday','Draco'),
  ('03-02','bday','Gowri Ms'),
  ('03-04','bday','Akshaykumar'),
  ('03-05','bday','Ajay R'),
  ('03-09','anniv','Firoze Babu'),
  ('03-09','bday','Sufaid Abd'),
  ('03-11','bday','Abhijith Pb'),
  ('03-12','bday','Shabeeb'),
  ('03-17','bday','Muhammed Arif'),
  ('03-23','anniv','Abhilash G S'),
  ('03-23','bday','Lijo Kurien'),
  ('04-02','bday','Muhammed Rasim Mu'),
  ('04-03','bday','Vishnu Cv'),
  ('04-06','bday','Adithya S Pillai'),
  ('04-07','bday','Nihal Maxi'),
  ('04-08','bday','Ameer Suhail'),
  ('04-08','bday','Sajith S V'),
  ('04-09','bday','Firoze Babu'),
  ('04-11','bday','Aadarsh Mahesh'),
  ('04-13','anniv','Shabeeb'),
  ('04-21','bday','Fayaz Muhammed T F'),
  ('04-23','bday','Ajay'),
  ('04-23','bday','Nizamudheen'),
  ('05-01','anniv','Murali'),
  ('05-02','bday','Mohammed Shan'),
  ('05-08','bday','Akhil Joy'),
  ('05-10','bday','Kiran K K'),
  ('05-18','bday','Vishnu S'),
  ('05-20','bday','Muhammed Safreen'),
  ('05-30','bday','Mohammed Suhail'),
  ('06-02','anniv','Jabir Jabi Shastha'),
  ('06-05','bday','Bibin Benny'),
  ('06-05','bday','Vipin'),
  ('06-07','anniv','Muhammed Asif Ka'),
  ('06-07','bday','Shinas A'),
  ('06-10','bday','Nasnas N'),
  ('06-16','bday','Sharafudheen'),
  ('06-16','bday','Sreelal P V'),
  ('06-17','bday','Krishna'),
  ('06-17','bday','Mohammed Farih Cm'),
  ('06-17','bday','Muhammad Mushfik'),
  ('06-19','bday','Subaida'),
  ('06-24','bday','Muhammed Rahfan'),
  ('06-28','bday','Muhammed Azeem'),
  ('07-04','bday','Mohammed Fahad'),
  ('07-05','bday','Mufeeth Vk'),
  ('07-10','bday','Ahamed Irfan'),
  ('07-13','anniv','Sujith Kumar'),
  ('07-16','bday','Sreeraj R'),
  ('07-19','bday','Aji P Jose'),
  ('07-25','bday','Harikrishnan'),
  ('07-26','bday','Fahad Hameed'),
  ('07-29','bday','Neethish'),
  ('08-02','bday','Muhamed Shabir Kanakkassery'),
  ('08-03','bday','Muhammed Rafi'),
  ('08-06','bday','Hybi Anil'),
  ('08-07','bday','Adharsh'),
  ('08-07','bday','Mashood'),
  ('08-08','bday','Johns Joseph'),
  ('08-08','bday','Johns Joseph'),
  ('08-10','bday','Razy Muradh'),
  ('08-14','bday','Lino George'),
  ('08-17','anniv','Sreeraj R'),
  ('08-17','bday','Akhil V A'),
  ('08-22','bday','Ajay'),
  ('08-23','bday','Gokul Subhash'),
  ('08-26','bday','Churami'),
  ('08-27','bday','Sreeraj S'),
  ('08-28','bday','Dhananjay'),
  ('08-30','bday','Muhammed Shafi'),
  ('09-01','bday','Shameer Shameer'),
  ('09-02','bday','Thebseer'),
  ('09-10','anniv','Manya'),
  ('09-10','bday','Albin Mathew'),
  ('09-15','bday','Ashiq'),
  ('09-15','bday','Sherwin T Jacob'),
  ('09-16','bday','Jishnu'),
  ('09-16','bday','Mowglee'),
  ('09-20','bday','Muhammed Fayiz'),
  ('10-03','bday','Gourinadh'),
  ('10-06','bday','Ajmal'),
  ('10-06','bday','Akhil Mohan'),
  ('10-07','bday','Manya'),
  ('10-08','bday','Aakash'),
  ('10-10','bday','Huzain'),
  ('10-14','bday','Vishnu'),
  ('10-19','bday','Emil Bento'),
  ('10-21','bday','Anzar K'),
  ('10-23','anniv','Mowglee'),
  ('10-24','anniv','Sanjay B'),
  ('10-28','bday','Muhammed Ali N M'),
  ('10-28','bday','Muhammed Shibiili'),
  ('10-30','bday','Jabir Jabi Shastha'),
  ('10-31','anniv','Shameer Shameer'),
  ('11-02','bday','Anson Benny'),
  ('11-07','bday','Muhammed Fayiz'),
  ('11-09','bday','Muhammed Aslam'),
  ('11-11','anniv','Muhammed Azeem'),
  ('11-13','anniv','Ajay'),
  ('11-14','anniv','Lalan'),
  ('11-14','bday','Harisankar'),
  ('11-14','bday','Muhammed Anas'),
  ('11-14','bday','Muhammed Anas'),
  ('11-15','bday','Lalan'),
  ('11-16','bday','Madhav A J'),
  ('11-16','bday','Muhammed Asif Ka'),
  ('11-16','bday','Muhammed Mubashir'),
  ('11-18','bday','Neeraj K P'),
  ('11-21','bday','Shibili Ameen'),
  ('11-26','bday','Pradeep Kumar Ck'),
  ('11-28','bday','Mohammed Jasim K A'),
  ('11-30','anniv','Muhammed Shafi'),
  ('11-30','bday','Shoukathali'),
  ('12-05','bday','Sanjay B'),
  ('12-06','bday','Althaf Khan'),
  ('12-07','bday','Arjun Pratheep'),
  ('12-12','bday','Binshad'),
  ('12-21','bday','Aravind S'),
  ('12-22','anniv','Muhammed Nezar'),
  ('12-25','bday','Muhammed Nezar'),
  ('12-26','bday','Sujith Kumar'),
  ('12-27','anniv','Muhammed Rasim Mu'),
  ('12-28','anniv','Aji P Jose'),
  ('12-30','anniv','Fasal Firshin')
on conflict do nothing;

-- called when a fan opens their account: on a celebration day, gives a random 2-7 coin gift once per day
create or replace function public.celebrate_today() returns int
language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Kolkata')::date; b text; a text; n int; k text; msg text;
begin
  if auth.uid() is null or not public.is_active() then return 0; end if;
  select string_agg(name, ' & ' order by name) filter (where kind = 'bday'), string_agg(name, ' & ' order by name) filter (where kind = 'anniv')
    into b, a from public.lcl_celebrations where md = to_char(d, 'MM-DD');
  if b is null and a is null then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('cel:' || auth.uid()));
  if exists (select 1 from public.lcl_gifts where user_id = auth.uid() and cel_day = d) then return 0; end if;
  n := 2 + floor(random() * 6)::int;
  k := case when b is not null then 'birthday' else 'anniversary' end;
  msg := concat_ws(' ',
    case when b is not null then '🎂 Today is ' || b || '''s birthday! Happy Birthday ' || b || '! 🎉' end,
    case when a is not null then '💍 Today is ' || a || '''s wedding anniversary! Happy Anniversary ' || a || '! ❤️' end,
    'The whole LCL family is celebrating, and here is a gift for you to join the party. 🏏');
  insert into public.lcl_gifts (user_id, coins, kind, message, cel_day) values (auth.uid(), n, k, msg, d);
  perform public.coin_move(auth.uid(), n, k, null);
  return n;
end $$;

create or replace function public.my_gifts()
returns table (id bigint, coins int, kind text, message text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select g.id, g.coins, g.kind, g.message, g.created_at from public.lcl_gifts g
  where g.user_id = auth.uid() and g.seen_at is null order by g.id;
$$;
create or replace function public.gifts_seen(p_ids bigint[]) returns void
language sql security definer set search_path = public as $$
  update public.lcl_gifts set seen_at = now() where user_id = auth.uid() and id = any (p_ids);
$$;

grant execute on function public.contest_status(text), public.join_contest(text, int), public.contest_board(),
  public.admin_gift(uuid, int, text, text), public.my_gifts(), public.gifts_seen(bigint[]), public.celebrate_today() to authenticated;
