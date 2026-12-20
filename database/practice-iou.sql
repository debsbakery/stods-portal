-- Additive practice-only ledger. Run once in staging before testing.
begin;
create table public.practice_iou_days (
 van text not null check(van in ('kylie','lily')), day date not null,
 opening bigint not null check(opening>=0), issued bigint not null check(issued>=0),
 cash bigint not null check(cash>=0), card bigint not null check(card>=0),
 primary key(van,day));
alter table public.practice_iou_days enable row level security;
revoke all on public.practice_iou_days from public, anon, authenticated;
grant select,insert on public.practice_iou_days to service_role;
create function public.practice_iou_post(v text,d date,o bigint,i bigint,c bigint,k bigint) returns text
language plpgsql security invoker set search_path='' as $$
declare old public.practice_iou_days; lastday date; balance numeric;
begin
 perform pg_advisory_xact_lock(741231,case when v='kylie' then 1 else 2 end);
 select * into old from public.practice_iou_days where van=v and day=d;
 if found then
  if old.issued=i and old.cash=c and old.card=k and (o=0 or old.opening=o) then return 'Already imported'; end if;
  return 'Different figures already saved for this date';
 end if;
 select max(day),coalesce(sum(opening+issued-cash-card),0) into lastday,balance from public.practice_iou_days where van=v;
 if d<lastday then return 'Import in date order; earlier dates cannot be added after a later close'; end if;
 if lastday is not null and o<>0 then return 'Opening balance is first day only'; end if;
 if balance+o+i-c-k<0 then return 'Repayments exceed outstanding IOUs'; end if;
 insert into public.practice_iou_days values(v,d,o,i,c,k);return 'Imported';
end $$;
create function public.practice_iou_week(v text,s date) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('started',exists(select from public.practice_iou_days where van=v),
 'carry',coalesce((select sum(opening+issued-cash-card) from public.practice_iou_days where van=v and day<s),0),
 'days',coalesce((select jsonb_agg(to_jsonb(x) order by x.day) from public.practice_iou_days x where van=v and day between s and s+6),'[]'::jsonb)) $$;
revoke all on function public.practice_iou_week(text,date),public.practice_iou_post(text,date,bigint,bigint,bigint,bigint) from public,anon,authenticated;
grant execute on function public.practice_iou_week(text,date),public.practice_iou_post(text,date,bigint,bigint,bigint,bigint) to service_role;
commit;
