-- App owners: accounts that see owner-only tools (e.g. sample data).
create table if not exists public.app_admins (
  user_id    uuid primary key references auth.users on delete cascade,
  added_at   timestamptz not null default now()
);
alter table public.app_admins enable row level security;
-- People can only check whether they themselves are an owner; nobody can add themselves.
create policy "see own admin row" on public.app_admins for select to authenticated using (user_id = auth.uid());
grant select on public.app_admins to authenticated;
grant select, insert, update, delete on public.app_admins to service_role;

-- The first account that signed up is the app's owner.
insert into public.app_admins (user_id)
select id from auth.users order by created_at asc limit 1
on conflict do nothing;
