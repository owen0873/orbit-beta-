-- ORBIT migration 0003. Requires 0001.
-- A Stripe account may feed only ONE workspace at a time. Webhooks are routed by account id,
-- so two workspaces sharing an account would make routing ambiguous (and could leak data between workspaces).
create unique index if not exists connected_integrations_active_account_idx
  on public.connected_integrations(provider, external_account_id)
  where status = 'connected' and external_account_id is not null;
