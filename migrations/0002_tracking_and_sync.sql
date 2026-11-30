-- ORBIT migration 0002. Requires 0001_orbit_core.sql.
-- Adds: which GitHub workflows count as deployments, repository activity, and sync run history.

-- A repository only produces deployments for workflows the user has chosen.
-- Empty array = "not configured yet": the UI asks the user to pick workflows instead of counting every CI run.
alter table public.repositories
  add column if not exists tracked_workflows text[] not null default '{}',
  add column if not exists is_archived boolean not null default false;

create table if not exists public.repository_activity (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces(id) on delete cascade,
  repository_id  uuid not null references public.repositories(id) on delete cascade,
  type           text not null check (type in ('push','pull_request_opened','pull_request_merged','release')),
  actor          text,
  ref            text,
  external_id    text,                     -- delivery-independent id (commit sha, PR number, release id)
  occurred_at    timestamptz not null,
  metadata       jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);
create index if not exists repo_activity_repo_idx on public.repository_activity(repository_id, occurred_at desc);
create index if not exists repo_activity_ws_idx   on public.repository_activity(workspace_id, occurred_at desc);
create unique index if not exists repo_activity_dedupe_idx
  on public.repository_activity(workspace_id, repository_id, type, external_id) where external_id is not null;

-- One row per backfill / manual refresh, so the UI can show "last synced", progress and failures honestly.
create table if not exists public.sync_runs (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces(id) on delete cascade,
  integration_id  uuid not null references public.connected_integrations(id) on delete cascade,
  kind            text not null check (kind in ('backfill','manual','scheduled')),
  status          text not null default 'running' check (status in ('running','succeeded','failed')),
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  stats           jsonb not null default '{}'::jsonb,   -- e.g. {"customers": 120, "transactions": 840}
  error           text
);
create index if not exists sync_runs_integration_idx on public.sync_runs(integration_id, started_at desc);
-- At most one running sync per integration (prevents double-clicks from stacking backfills).
create unique index if not exists sync_runs_one_running_idx on public.sync_runs(integration_id) where status = 'running';

alter table public.repository_activity enable row level security;
alter table public.sync_runs           enable row level security;

drop policy if exists repository_activity_select on public.repository_activity;
create policy repository_activity_select on public.repository_activity for select to authenticated
  using (public.is_workspace_member(workspace_id));
drop policy if exists sync_runs_select on public.sync_runs;
create policy sync_runs_select on public.sync_runs for select to authenticated
  using (public.is_workspace_member(workspace_id));
