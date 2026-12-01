-- Admin dashboard: one function that returns totals across all users.
-- Only people listed in app_admins can call it; it never returns anyone's
-- individual expenses, alerts or settings, only counts and sums.

create or replace function public.admin_metrics()
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  today date := (now() at time zone 'America/Toronto')::date;
  last_month_start date := (date_trunc('month', today) - interval '1 month')::date;
  last_month_end   date := (date_trunc('month', today) - interval '1 day')::date;
  out jsonb;
begin
  if not exists (select 1 from app_admins where user_id = auth.uid()) then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  with
  firsts as (select user_id, min(day) as first_day from app_opens group by user_id),
  cohort as (select * from firsts where first_day between today - 60 and today - 30),
  ob as (
    select data->'onboard' as o from settings
    where data ? 'onboard' and coalesce((data->'onboard'->>'existing')::boolean, false) = false
  ),
  lm as (  -- last full month, people with an income set who logged anything
    select s.user_id,
           (s.data->>'income')::numeric as income,
           coalesce((s.data->>'target')::numeric, 0) as target,
           sum(e.amount) as spent
    from settings s join expenses e on e.user_id = s.user_id
    where coalesce((s.data->>'income')::numeric, 0) > 0
      and e.date between last_month_start and last_month_end
      and e.id not like 'demo%'
    group by s.user_id, s.data
  )
  select jsonb_build_object(
    'asOf', now(),
    'today', today,
    'users', jsonb_build_object(
      'total',      (select count(*) from auth.users),
      'activeToday',(select count(*) from app_opens where day = today),
      'active7',    (select count(distinct user_id) from app_opens where day > today - 7),
      'active30',   (select count(distinct user_id) from app_opens where day > today - 30),
      'newLast30',  (select count(*) from firsts where first_day > today - 30)
    ),
    'daily', (
      select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'users', coalesce(c.n, 0)) order by d), '[]'::jsonb)
      from generate_series(today - 29, today, interval '1 day') d
      left join (select day, count(*) as n from app_opens where day > today - 30 group by day) c on c.day = d::date
    ),
    'monthly', (
      select coalesce(jsonb_agg(jsonb_build_object('month', m, 'users', n) order by m), '[]'::jsonb)
      from (select date_trunc('month', day)::date as m, count(distinct user_id) as n
            from app_opens where day >= (date_trunc('month', today) - interval '5 months')::date group by 1) x
    ),
    'retention', jsonb_build_object(
      'cohort', (select count(*) from cohort),
      'day30',  (select count(*) from cohort c where exists (
                   select 1 from app_opens a where a.user_id = c.user_id and a.day between c.first_day + 28 and c.first_day + 32)),
      'rolling30', (select count(*) from cohort c where exists (
                   select 1 from app_opens a where a.user_id = c.user_id and a.day >= c.first_day + 30))
    ),
    'sources', (
      select coalesce(jsonb_object_agg(source, n), '{}'::jsonb)
      from (select source, count(*) as n from expenses
            where date > today - 30 and id not like 'demo%' group by source) x
    ),
    'onboarding', jsonb_build_object(
      'started',  (select count(*) from ob),
      'income',   (select count(*) from ob where o ? 'income'),
      'skippedIncome', (select count(*) from ob where o ? 'skippedIncome' and not o ? 'income'),
      'cats',     (select count(*) from ob where o ? 'cats'),
      'limits',   (select count(*) from ob where o ? 'limits'),
      'capture',  (select count(*) from ob where o ? 'capture'),
      'push',     (select count(*) from ob where o ? 'push'),
      'done',     (select count(*) from ob where o ? 'done'),
      'hidden',   (select count(*) from ob where o ? 'hidden' and not o ? 'done')
    ),
    'alerts', (
      select jsonb_build_object(
        'total',   count(*),
        'saved',   count(*) filter (where coalesce((result->>'added')::int, 0) > 0),
        'skipped', count(*) filter (where result is not null and not result ? 'error' and coalesce((result->>'added')::int, 0) = 0),
        'failed',  count(*) filter (where result ? 'error'),
        'users',   count(distinct user_id))
      from ingest_log where received_at > now() - interval '30 days'
    ),
    'notifications', jsonb_build_object(
      'devices', (select count(*) from push_subscriptions),
      'users',   (select count(distinct user_id) from push_subscriptions),
      'sent30',  (select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb)
                  from (select kind, count(*) as n from notify_log
                        where sent_at > now() - interval '30 days' group by kind) x)
    ),
    'ai', jsonb_build_object(
      'today',   (select coalesce(sum(calls), 0) from ai_usage where day = today),
      'last30',  (select coalesce(sum(calls), 0) from ai_usage where day > today - 30),
      'maxPerUserDay', (select coalesce(max(calls), 0) from ai_usage where day > today - 30)
    ),
    'savings', jsonb_build_object(
      'month',  to_char(last_month_start, 'YYYY-MM'),
      'people', (select count(*) from lm),
      'hit',    (select count(*) from lm where income - spent >= target)
    )
  ) into out;
  return out;
end;
$$;

revoke all on function public.admin_metrics() from public, anon;
grant execute on function public.admin_metrics() to authenticated, service_role;
