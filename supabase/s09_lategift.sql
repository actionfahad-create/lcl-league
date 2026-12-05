-- Late celebration gift: fans who didn't get Sanjay B's birthday gift on 5 Dec (including new joiners)
-- get it on 6 Dec. This is on top of 6 Dec's own celebration gift. Safe to run again.
create table if not exists public.lcl_late_gifts (cel_day date primary key, name text not null, until_day date not null);
alter table public.lcl_late_gifts enable row level security;
insert into public.lcl_late_gifts (cel_day, name, until_day) values ('2026-12-05', 'Sanjay B', '2026-12-06')
  on conflict (cel_day) do update set name = excluded.name, until_day = excluded.until_day;

create or replace function public.celebrate_today() returns int
language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Kolkata')::date; b text; a text; n int; k text; msg text; total int := 0; lg record;
begin
  if auth.uid() is null or not public.is_active() then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('cel:' || auth.uid()));
  -- 1) late gifts for a past celebration day the fan missed
  for lg in select * from public.lcl_late_gifts where d > cel_day and d <= until_day loop
    if not exists (select 1 from public.lcl_gifts where user_id = auth.uid() and cel_day = lg.cel_day) then
      n := 2 + floor(random() * 6)::int;
      msg := '🎂 Belated birthday wishes to ' || lg.name || '! 🎉 The whole LCL family is celebrating, and here is a gift for you to join the party. 🏏';
      insert into public.lcl_gifts (user_id, coins, kind, message, cel_day) values (auth.uid(), n, 'birthday', msg, lg.cel_day);
      perform public.coin_move(auth.uid(), n, 'birthday', null);
      total := total + n;
    end if;
  end loop;
  -- 2) today's celebration gift (once per day)
  select string_agg(name, ' & ' order by name) filter (where kind = 'bday'), string_agg(name, ' & ' order by name) filter (where kind = 'anniv')
    into b, a from public.lcl_celebrations where md = to_char(d, 'MM-DD');
  if (b is not null or a is not null) and not exists (select 1 from public.lcl_gifts where user_id = auth.uid() and cel_day = d) then
    n := 2 + floor(random() * 6)::int;
    k := case when b is not null then 'birthday' else 'anniversary' end;
    msg := concat_ws(' ',
      case when b is not null then '🎂 Today is ' || b || '''s birthday! Happy Birthday ' || b || '! 🎉' end,
      case when a is not null then '💍 Today is ' || a || '''s wedding anniversary! Happy Anniversary ' || a || '! ❤️' end,
      'The whole LCL family is celebrating, and here is a gift for you to join the party. 🏏');
    insert into public.lcl_gifts (user_id, coins, kind, message, cel_day) values (auth.uid(), n, k, msg, d);
    perform public.coin_move(auth.uid(), n, k, null);
    total := total + n;
  end if;
  return total;
end $$;
grant execute on function public.celebrate_today() to authenticated;
