-- BLOOM 0007: teams, invitations, workspace and account management.
-- Run once in the Supabase SQL editor, after 0006. Running it again is harmless.
--
--   * invite people to a workspace with a private link (BLOOM sends no email: the person who invites copies the link)
--   * change roles, remove people, leave a workspace, hand a workspace over to someone else
--   * rename or delete a workspace, delete your own account
--   * close a gap: signed-in browsers could write to workspace_members / workspaces directly. Every change now goes
--     through the functions below, which check who is allowed to do what.
--   * remember when a connection started failing, so access that stays revoked is cleaned up (see svc_purge_revoked)

-- ============================================================ ownership is clean and stays clean
-- Every workspace has its owner as an 'owner' member, and nobody else holds that role.
insert into public.workspace_members(workspace_id, user_id, role)
  select w.id, w.owner_id, 'owner' from public.workspaces w
  on conflict (workspace_id, user_id) do update set role = 'owner';
update public.workspace_members m set role = 'admin'
  from public.workspaces w where w.id = m.workspace_id and m.role = 'owner' and m.user_id <> w.owner_id;
create unique index if not exists workspace_members_one_owner on public.workspace_members (workspace_id) where role = 'owner';

-- ============================================================ no direct writes from browsers
-- Reading stays as it was (members see their own workspaces). Writing goes through the api_* functions only.
drop policy if exists wm_write on public.workspace_members;
drop policy if exists ws_insert on public.workspaces;
drop policy if exists ws_update on public.workspaces;
drop policy if exists ws_delete on public.workspaces;
revoke insert, update, delete, truncate on public.workspaces, public.workspace_members from anon, authenticated;

-- ============================================================ invitations
create table if not exists public.workspace_invites (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email        text not null check (email = lower(email) and length(email) <= 254),
  role         text not null check (role in ('admin', 'member', 'viewer')),
  token_hash   text not null unique,               -- sha-256 of the private link's token; the token itself is shown once and never stored
  invited_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '14 days',
  accepted_at  timestamptz,
  accepted_by  uuid references auth.users(id) on delete set null,
  revoked_at   timestamptz
);
create index if not exists workspace_invites_ws_idx on public.workspace_invites (workspace_id, created_at desc);
alter table public.workspace_invites enable row level security;   -- no policies on purpose: only the functions below touch it
revoke all on public.workspace_invites from anon, authenticated;

-- ============================================================ helpers
-- The signed-in person's own email, lower-cased (null when not signed in).
create or replace function public.orbit_email() returns text
language sql stable security definer set search_path = public as $$
  select lower(u.email) from auth.users u where u.id = auth.uid() $$;

create or replace function public.orbit_token_hash(p_token text) returns text
language sql immutable as $$ select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') $$;

-- ============================================================ the team
create or replace function public.api_list_members(p_ws uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_out jsonb;
begin
  perform public.orbit_require(p_ws);
  select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', u.email, 'role', m.role, 'joined_at', m.created_at, 'is_you', m.user_id = auth.uid())
           order by case m.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end, m.created_at), '[]'::jsonb)
    into v_out from workspace_members m join auth.users u on u.id = m.user_id where m.workspace_id = p_ws;
  return v_out;
end $$;

create or replace function public.api_list_invites(p_ws uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_out jsonb;
begin
  perform public.orbit_require(p_ws, array['owner', 'admin']);
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email, 'role', i.role, 'created_at', i.created_at, 'expires_at', i.expires_at, 'expired', i.expires_at <= now())
           order by i.created_at desc), '[]'::jsonb)
    into v_out from workspace_invites i where i.workspace_id = p_ws and i.accepted_at is null and i.revoked_at is null;
  return v_out;
end $$;

-- Makes a private link for one email address. The token comes back once, here, and is never stored in the clear.
-- Owners can invite admins, members and viewers; admins can invite members and viewers.
create or replace function public.api_create_invite(p_ws uuid, p_email text, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']);
  v_mine text; v_email text := lower(btrim(coalesce(p_email, ''))); v_uid uuid; v_token text; v_id uuid; v_exp timestamptz := now() + interval '14 days';
begin
  select role into v_mine from workspace_members where workspace_id = p_ws and user_id = auth.uid();
  if v_demo then raise exception 'Demo workspaces are only for you, so there is nobody to invite.' using errcode = 'OR409'; end if;
  if p_role is null or p_role not in ('admin', 'member', 'viewer') then raise exception 'Choose a role: admin, member or viewer.' using errcode = 'OR422'; end if;
  if p_role = 'admin' and v_mine <> 'owner' then raise exception 'Only the owner can invite an admin.' using errcode = 'OR403'; end if;
  if length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That doesn''t look like an email address.' using errcode = 'OR422'; end if;

  select id into v_uid from auth.users where lower(email) = v_email;
  if v_uid is not null and exists (select 1 from workspace_members where workspace_id = p_ws and user_id = v_uid) then
    raise exception 'That person is already in this workspace.' using errcode = 'OR409';
  end if;
  if v_mine <> 'owner' and exists (select 1 from workspace_invites where workspace_id = p_ws and email = v_email and role = 'admin' and accepted_at is null and revoked_at is null and expires_at > now()) then
    raise exception 'The owner has already invited that address as an admin.' using errcode = 'OR403';
  end if;
  if (select count(*) from workspace_members where workspace_id = p_ws)
     + (select count(*) from workspace_invites where workspace_id = p_ws and accepted_at is null and revoked_at is null and expires_at > now() and email <> v_email) >= 50 then
    raise exception 'A workspace can have 50 people, counting open invitations. Remove someone or cancel an invitation first.' using errcode = 'OR409';
  end if;

  -- a new link replaces any open one for the same address
  update workspace_invites set revoked_at = now() where workspace_id = p_ws and email = v_email and accepted_at is null and revoked_at is null;
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into workspace_invites(workspace_id, email, role, token_hash, invited_by, expires_at)
    values (p_ws, v_email, p_role, public.orbit_token_hash(v_token), auth.uid(), v_exp) returning id into v_id;
  return jsonb_build_object('id', v_id, 'email', v_email, 'role', p_role, 'expires_at', v_exp, 'token', v_token);
end $$;

create or replace function public.api_revoke_invite(p_ws uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']); v_mine text;
begin
  select role into v_mine from workspace_members where workspace_id = p_ws and user_id = auth.uid();
  update workspace_invites set revoked_at = now()
   where id = p_id and workspace_id = p_ws and accepted_at is null and revoked_at is null and (role <> 'admin' or v_mine = 'owner');
  if not found then raise exception 'Invitation not found' using errcode = 'OR404'; end if;
end $$;

-- What an invitation is for, shown to the person it was sent to once they are signed in.
create or replace function public.api_invite_preview(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r record;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = 'OR401'; end if;
  select i.email, i.role, i.workspace_id, w.name as workspace_name, u.email as invited_by
    into r from workspace_invites i join workspaces w on w.id = i.workspace_id left join auth.users u on u.id = i.invited_by
   where i.token_hash = public.orbit_token_hash(p_token) and i.accepted_at is null and i.revoked_at is null and i.expires_at > now();
  if not found then raise exception 'This invitation isn''t valid any more. Ask whoever sent it for a new link.' using errcode = 'OR404'; end if;
  return jsonb_build_object('workspace_name', r.workspace_name, 'role', r.role, 'invited_by', r.invited_by,
    'invited_email', regexp_replace(r.email, '^(.).*(@.*)$', '\1***\2'),
    'matches_you', r.email = public.orbit_email(),
    'already_member', exists (select 1 from workspace_members where workspace_id = r.workspace_id and user_id = auth.uid()));
end $$;

create or replace function public.api_accept_invite(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r workspace_invites; v_has text; w record;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = 'OR401'; end if;
  select * into r from workspace_invites
   where token_hash = public.orbit_token_hash(p_token) and accepted_at is null and revoked_at is null and expires_at > now() for update;
  if not found then raise exception 'This invitation isn''t valid any more. Ask whoever sent it for a new link.' using errcode = 'OR404'; end if;
  if public.orbit_email() is distinct from r.email then
    raise exception 'This invitation was sent to a different email address. Sign in with the address it was sent to.' using errcode = 'OR403';
  end if;
  select role into v_has from workspace_members where workspace_id = r.workspace_id and user_id = auth.uid();
  if v_has is null then
    if (select count(*) from workspace_members where workspace_id = r.workspace_id) >= 50 then
      raise exception 'This workspace is full (50 people). Ask the owner to make room.' using errcode = 'OR409';
    end if;
    insert into workspace_members(workspace_id, user_id, role) values (r.workspace_id, auth.uid(), r.role);
  end if;   -- someone who is already in keeps their role: an invitation never lowers it
  update workspace_invites set accepted_at = now(), accepted_by = auth.uid() where id = r.id;
  select id, name, is_demo, created_at into w from workspaces where id = r.workspace_id;
  return jsonb_build_object('id', w.id, 'name', w.name, 'is_demo', w.is_demo, 'created_at', w.created_at, 'role', coalesce(v_has, r.role));
end $$;

-- Owners may set anyone (but themselves) to admin, member or viewer. Admins may switch members and viewers between those two.
create or replace function public.api_set_member_role(p_ws uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']); v_mine text; v_theirs text;
begin
  select role into v_mine from workspace_members where workspace_id = p_ws and user_id = auth.uid();
  if p_role is null or p_role not in ('admin', 'member', 'viewer') then
    raise exception 'Choose admin, member or viewer. To hand the workspace over, use Transfer ownership.' using errcode = 'OR422'; end if;
  if p_user = auth.uid() then raise exception 'You can''t change your own role.' using errcode = 'OR403'; end if;
  select role into v_theirs from workspace_members where workspace_id = p_ws and user_id = p_user;
  if not found then raise exception 'That person isn''t in this workspace.' using errcode = 'OR404'; end if;
  if v_theirs = 'owner' then raise exception 'The owner''s role can''t be changed. Transfer ownership instead.' using errcode = 'OR403'; end if;
  if v_mine <> 'owner' and (v_theirs = 'admin' or p_role = 'admin') then raise exception 'Only the owner can change admins.' using errcode = 'OR403'; end if;
  update workspace_members set role = p_role where workspace_id = p_ws and user_id = p_user;
end $$;

create or replace function public.api_remove_member(p_ws uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']); v_mine text; v_theirs text;
begin
  select role into v_mine from workspace_members where workspace_id = p_ws and user_id = auth.uid();
  if p_user = auth.uid() then raise exception 'To leave a workspace, use Leave workspace.' using errcode = 'OR409'; end if;
  select role into v_theirs from workspace_members where workspace_id = p_ws and user_id = p_user;
  if not found then raise exception 'That person isn''t in this workspace.' using errcode = 'OR404'; end if;
  if v_theirs = 'owner' then raise exception 'The owner can''t be removed. Transfer ownership first.' using errcode = 'OR403'; end if;
  if v_mine <> 'owner' and v_theirs = 'admin' then raise exception 'Only the owner can remove an admin.' using errcode = 'OR403'; end if;
  delete from workspace_members where workspace_id = p_ws and user_id = p_user;
end $$;

create or replace function public.api_leave_workspace(p_ws uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws); v_mine text;
begin
  select role into v_mine from workspace_members where workspace_id = p_ws and user_id = auth.uid();
  if v_mine = 'owner' then raise exception 'The owner can''t leave. Transfer ownership first, or delete the workspace.' using errcode = 'OR409'; end if;
  delete from workspace_members where workspace_id = p_ws and user_id = auth.uid();
end $$;

-- The new owner must already be a member. The previous owner becomes an admin.
create or replace function public.api_transfer_ownership(p_ws uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner']);
begin
  if v_demo then raise exception 'Demo workspaces can''t be handed over.' using errcode = 'OR409'; end if;
  if p_user = auth.uid() then raise exception 'You already own this workspace.' using errcode = 'OR422'; end if;
  perform 1 from workspace_members where workspace_id = p_ws and user_id = p_user;
  if not found then raise exception 'That person isn''t in this workspace.' using errcode = 'OR404'; end if;
  if (select count(*) from workspaces where owner_id = p_user) >= 20 then
    raise exception 'That person already owns the most workspaces BLOOM allows (20).' using errcode = 'OR409'; end if;
  update workspace_members set role = 'admin' where workspace_id = p_ws and user_id = auth.uid();
  update workspace_members set role = 'owner' where workspace_id = p_ws and user_id = p_user;
  update workspaces set owner_id = p_user where id = p_ws;
end $$;

-- ============================================================ the workspace itself
create or replace function public.api_rename_workspace(p_ws uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']); v_name text := btrim(coalesce(p_name, ''));
begin
  if length(v_name) < 1 or length(v_name) > 120 then raise exception 'Workspace name must be 1-120 characters' using errcode = 'OR422'; end if;
  update workspaces set name = v_name where id = p_ws;
  return public.api_workspace(p_ws);
end $$;

-- Owners only. Connections must be disconnected first (through the BLOOM server, which also cuts off BLOOM's access at
-- the provider): deleting the rows alone would leave the provider still trusting the stored credentials.
create or replace function public.api_delete_workspace(p_ws uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner']);
begin
  if not v_demo and exists (select 1 from connected_integrations where workspace_id = p_ws and status <> 'disconnected') then
    raise exception 'Disconnect this workspace''s connections first, so BLOOM''s access to those services is cut off.' using errcode = 'OR409';
  end if;
  delete from workspaces where id = p_ws;
end $$;

-- ============================================================ your account
-- Deleting an account removes the person, their memberships and their demo workspaces. Workspaces they still own
-- have to be deleted or handed over first, so nobody's team data disappears by accident.
create or replace function public.api_delete_account(p_confirm_email text) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_owned int;
begin
  if v_uid is null then raise exception 'Not signed in' using errcode = 'OR401'; end if;
  if lower(btrim(coalesce(p_confirm_email, ''))) is distinct from public.orbit_email() then
    raise exception 'Type your account email exactly to confirm.' using errcode = 'OR422'; end if;
  delete from workspaces where owner_id = v_uid and is_demo;
  select count(*) into v_owned from workspaces where owner_id = v_uid;
  if v_owned > 0 then
    raise exception 'You still own % workspace%. Delete % or hand % over to someone else first.', v_owned, case when v_owned = 1 then '' else 's' end,
      case when v_owned = 1 then 'it' else 'them' end, case when v_owned = 1 then 'it' else 'them' end using errcode = 'OR409';
  end if;
  delete from auth.users where id = v_uid;
end $$;

-- ============================================================ access that stays revoked
-- When a connection starts failing (access removed at the provider, or a token that no longer works) remember when,
-- and forget it again once the connection is healthy.
alter table public.connected_integrations add column if not exists error_since timestamptz;
update public.connected_integrations set error_since = coalesce(updated_at, now()) where status = 'error' and error_since is null;

create or replace function public.trg_integration_error_since() returns trigger
language plpgsql as $$
begin
  if new.status = 'error' then
    if tg_op = 'INSERT' or old.status is distinct from 'error' or new.error_since is null then new.error_since := now(); end if;
  else
    new.error_since := null;
  end if;
  return new;
end $$;
drop trigger if exists connected_integrations_error_since on public.connected_integrations;
create trigger connected_integrations_error_since before insert or update on public.connected_integrations
  for each row execute function public.trg_integration_error_since();

-- Google's rules ask for YouTube data to be deleted within 30 days of access being revoked. If a YouTube connection has
-- been failing for `p_days` days (the daily job calls this with 25), what it imported is deleted. Reconnecting before
-- then keeps everything, and a later reconnect imports it all again.
create or replace function public.svc_purge_revoked(p_days int default 25) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select id, workspace_id from connected_integrations
            where provider = 'youtube' and status = 'error' and error_since < now() - make_interval(days => greatest(p_days, 1)) loop
    perform public.svc_disconnect(r.workspace_id, r.id, true);
    n := n + 1;
  end loop;
  return jsonb_build_object('youtube_purged', n);
end $$;

-- An invitation names someone who may never join. Once it has been used, cancelled or has expired, the record is kept for
-- `p_days` days (so recent history is clear) and then deleted. The daily job calls this with 30.
create or replace function public.svc_purge_old_invites(p_days int default 30) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from public.workspace_invites
   where coalesce(accepted_at, revoked_at, expires_at) < now() - make_interval(days => greatest(p_days, 1));
  get diagnostics n = row_count;
  return n;
end $$;

-- Same list as before, plus when each failing connection started failing (the page shows the YouTube deadline from it).
create or replace function public.api_integrations(p_ws uuid) returns jsonb
language plpgsql stable as $$
declare v_out jsonb;
begin
  perform public.orbit_require(p_ws);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', i.id, 'provider', i.provider, 'status', i.status, 'method', i.method, 'display_name', i.display_name,
      'external_account_id', i.external_account_id, 'last_synced_at', i.last_synced_at, 'last_error', i.last_error,
      'expires_at', i.expires_at, 'created_at', i.created_at, 'settings', i.settings, 'error_since', i.error_since,
      'needs_continue', coalesce(i.sync_cursor->>'done', 'true') = 'false',
      'progress', i.sync_cursor->'progress',
      'syncing', exists(select 1 from public.sync_runs r where r.integration_id = i.id and r.status = 'running' and r.started_at > now() - interval '10 minutes'),
      'last_run', (select jsonb_build_object('status', r.status, 'kind', r.kind, 'started_at', r.started_at, 'finished_at', r.finished_at, 'stats', r.stats, 'error', r.error)
                     from public.sync_runs r where r.integration_id = i.id and r.status <> 'running' order by r.started_at desc limit 1)
    ) order by i.created_at), '[]'::jsonb)
    into v_out from public.connected_integrations i where i.workspace_id = p_ws and i.status <> 'disconnected';
  return v_out;
end $$;

-- ============================================================ health
-- A read-only snapshot for the public /api/health page: it exists only once this script has been run, when the daily job
-- last synced anything, and whether any YouTube clean-up is overdue (more than 28 days, two short of Google's 30).
-- It holds no customer data: one timestamp and one yes/no.
create or replace function public.svc_health() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'migration', 7,
    'last_sync_at', (select max(last_synced_at) from public.connected_integrations where status <> 'disconnected'),
    'youtube_overdue', exists (select 1 from public.connected_integrations
                                where provider = 'youtube' and status = 'error' and error_since < now() - interval '28 days')
  ) $$;

-- ============================================================ permissions
-- svc_* and ingest_* are for the BLOOM server only (the service-role key). api_* and orbit_* are for signed-in users.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like 'api\_%' or p.proname like 'orbit\_%' or p.proname like 'svc\_%' or p.proname like 'ingest\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.name like 'svc\_%' or f.name like 'ingest\_%' then
      execute format('grant execute on function %s to service_role', f.sig);
    else
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

grant select on public.connected_integrations, public.repositories, public.repository_activity, public.deployments, public.sync_runs to authenticated;

-- Make the new functions visible to the API straight away.
notify pgrst, 'reload schema';
