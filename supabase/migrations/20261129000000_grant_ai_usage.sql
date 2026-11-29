-- The server functions call bump_ai_usage with the service role; the first
-- migration revoked execute from everyone, including that role.
grant execute on function public.bump_ai_usage(uuid) to service_role;
grant all on table public.ai_usage to service_role;
