-- New Supabase projects no longer grant table access to the API roles automatically.
-- Grant exactly what the app needs; row-level security still limits every user to their own rows.

-- Signed-in users (the app in the browser)
grant select, insert, update          on public.settings           to authenticated;
grant select, insert, update, delete  on public.expenses           to authenticated;
grant select, insert, update, delete  on public.push_subscriptions to authenticated;
grant select, insert                  on public.app_opens          to authenticated;
grant select                          on public.ingest_log         to authenticated;

-- Server functions (service role)
grant select, insert, update, delete on public.settings, public.expenses, public.push_subscriptions,
  public.app_opens, public.notify_log, public.ingest_log, public.ai_usage to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on function public.bump_ai_usage(uuid) to service_role;
