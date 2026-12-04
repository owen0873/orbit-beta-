// GitHub: deployments, commits, build failures and development activity.
//
// Connected as a GitHub App (the owner of the BLOOM server registers one; people install it on their account or
// organisation and choose the repositories) or with a fine-grained personal access token as a simpler fallback.
// BLOOM only reads. With the App, GitHub also pushes events to /api/webhooks/github so new runs show up within seconds.
//
// What is stored, per repository: workflow runs (builds and deploys), GitHub Deployments, commits on the default branch,
// pull requests opened/merged and releases. Whether a run is a "deploy" or a "build" is decided in one place (classifyRun).

import { AuthError, ConfigError, ConnectError, ProviderError, RateLimitError } from "../_lib/errors.js";
import { signJwtRs256 } from "../_lib/crypto.js";
import { errorText, request, retryAfterSeconds } from "../_lib/http.js";
import { clip } from "../_lib/util.js";

const API = "https://api.github.com";
const BACKFILL_DAYS = 90;
const OVERLAP_SECONDS = 2 * 24 * 3600;
const RUN_PAGES_FIRST = 5;
const RUN_PAGES_LATER = 3;
const PAT_RE = /^(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,})$/;

// ---------------------------------------------------------------- mapping (pure, unit-tested)

const DEPLOY_WORDS = /(deploy|release|publish|ship|rollout|promote|production|\bprod\b|\bcd\b)/i;

/**
 * "deploy" or "build". Repos that use GitHub Deployments get their deploys from there, so their workflow runs are all builds;
 * otherwise a workflow whose name, file or trigger says "deploy"/"release"/... counts as a deploy.
 */
export function classifyRun(run, { usesDeployments = false } = {}) {
  if (usesDeployments) return "build";
  if (run.event === "deployment" || run.event === "deployment_status") return "deploy";
  return DEPLOY_WORDS.test(`${run.name ?? ""} ${run.path ?? ""}`) ? "deploy" : "build";
}

export function environmentOf(text) {
  const t = String(text ?? "").toLowerCase();
  if (/\bprod(uction)?\b/.test(t)) return "production";
  if (/\bstag(e|ing)\b/.test(t)) return "staging";
  if (/\b(preview|pr)\b/.test(t)) return "preview";
  return null;
}

export function runStatus(run) {
  if (run.status === "completed") {
    switch (run.conclusion) {
      case "success":
        return "successful";
      case "failure":
      case "timed_out":
      case "startup_failure":
      case "action_required":
        return "failed";
      default:
        return "cancelled"; // cancelled, skipped, neutral, stale
    }
  }
  return run.status === "in_progress" ? "in_progress" : "queued";
}

/** @param {any} run a workflow run (REST or webhook shape) */
export function mapRun(run, repoExternalId, opts = {}) {
  const kind = classifyRun(run, opts);
  const status = runStatus(run);
  const finished = run.status === "completed";
  const started = run.run_started_at ?? run.created_at;
  return {
    provider: "github_actions",
    external_id: String(run.id),
    repo_external_id: String(repoExternalId),
    kind,
    environment: kind === "deploy" ? environmentOf(`${run.name} ${run.display_title} ${run.head_branch}`) ?? (run.head_branch === "main" || run.head_branch === "master" ? "production" : null) : null,
    workflow_name: clip(run.name ?? run.path ?? null, 120),
    branch: run.head_branch ?? null,
    commit_sha: run.head_sha ?? null,
    commit_message: clip(run.head_commit?.message?.split("\n")[0] ?? run.display_title ?? null, 300),
    triggered_by: run.triggering_actor?.login ?? run.actor?.login ?? null,
    status,
    queued_at: run.created_at ?? null,
    started_at: started ?? null,
    completed_at: finished ? run.updated_at ?? null : null,
    failure_message: status === "failed" ? `${run.name ?? "Workflow"} ${run.conclusion === "timed_out" ? "timed out" : "failed"}` : null,
    run_url: run.html_url ?? null,
  };
}

const DEPLOY_STATES = {
  SUCCESS: "successful", ACTIVE: "successful", INACTIVE: "successful", DESTROYED: "successful",
  FAILURE: "failed", ERROR: "failed",
  ABANDONED: "cancelled",
  IN_PROGRESS: "in_progress",
  PENDING: "queued", QUEUED: "queued", WAITING: "queued",
};

/** A GitHub Deployment (GraphQL shape). */
export function mapDeployment(d, repoExternalId) {
  const status = DEPLOY_STATES[d.state] ?? "queued";
  const terminal = status === "successful" || status === "failed" || status === "cancelled";
  return {
    provider: "github",
    external_id: String(d.databaseId),
    repo_external_id: String(repoExternalId),
    kind: "deploy",
    environment: d.environment ? String(d.environment).toLowerCase() : null,
    workflow_name: null,
    branch: d.ref?.name ?? null,
    commit_sha: d.commit?.oid ?? d.commitOid ?? null,
    commit_message: clip(d.commit?.messageHeadline ?? null, 300),
    triggered_by: d.creator?.login ?? null,
    status,
    queued_at: d.createdAt,
    started_at: d.createdAt,
    completed_at: terminal ? d.latestStatus?.createdAt ?? d.updatedAt ?? null : null,
    failure_message: status === "failed" ? clip(d.latestStatus?.description || "Deployment failed", 300) : null,
    run_url: d.latestStatus?.logUrl ?? null,
  };
}

/** A Deployment from a webhook (REST shape: a deployment plus its newest status). */
export function mapDeploymentEvent(deployment, status, repoExternalId) {
  const s = String(status?.state ?? "pending").toLowerCase();
  const mapped = { success: "successful", inactive: "successful", failure: "failed", error: "failed", in_progress: "in_progress", queued: "queued", pending: "queued" }[s] ?? "queued";
  const terminal = ["successful", "failed"].includes(mapped);
  return {
    provider: "github",
    external_id: String(deployment.id),
    repo_external_id: String(repoExternalId),
    kind: "deploy",
    environment: deployment.environment ? String(deployment.environment).toLowerCase() : null,
    workflow_name: null,
    branch: deployment.ref ?? null,
    commit_sha: deployment.sha ?? null,
    commit_message: clip(deployment.description ?? null, 300),
    triggered_by: deployment.creator?.login ?? null,
    status: mapped,
    queued_at: deployment.created_at ?? null,
    started_at: deployment.created_at ?? null,
    completed_at: terminal ? status?.created_at ?? deployment.updated_at ?? null : null,
    failure_message: mapped === "failed" ? clip(status?.description || "Deployment failed", 300) : null,
    run_url: status?.log_url ?? null,
  };
}

export const mapRepo = (r) => ({
  external_id: String(r.id),
  full_name: r.full_name,
  default_branch: r.default_branch ?? "main",
  html_url: r.html_url ?? null,
  is_archived: !!r.archived,
  is_private: !!r.private,
  pushed_at: r.pushed_at ?? null,
});

const commitActivity = (c, repoId, branch) => ({
  repo_external_id: String(repoId),
  type: "commit",
  actor: c.author?.user?.login ?? c.author?.name ?? null,
  ref: branch,
  external_id: c.oid,
  occurred_at: c.committedDate,
  metadata: { title: clip(c.messageHeadline, 200), url: c.url ?? null },
});

const hours = (a, b) => Math.max(0, Math.round(((Date.parse(b) - Date.parse(a)) / 36e5) * 10) / 10);

/** Opened and merged events for one pull request (only those inside the window). */
export function prActivity(pr, repoId, sinceIso) {
  const out = [];
  const base = { repo_external_id: String(repoId), actor: pr.author?.login ?? null, ref: pr.baseRefName ?? null };
  const meta = { title: clip(pr.title, 200), url: pr.url ?? null, number: pr.number };
  if (pr.createdAt && pr.createdAt >= sinceIso) out.push({ ...base, type: "pull_request_opened", external_id: `pr${pr.number}`, occurred_at: pr.createdAt, metadata: meta });
  if (pr.mergedAt && pr.mergedAt >= sinceIso) out.push({ ...base, type: "pull_request_merged", external_id: `pr${pr.number}`, occurred_at: pr.mergedAt, metadata: { ...meta, hours_to_merge: hours(pr.createdAt, pr.mergedAt) } });
  return out;
}

export const releaseActivity = (rel, repoId) => ({
  repo_external_id: String(repoId),
  type: "release",
  actor: rel.author?.login ?? null,
  ref: rel.tagName,
  external_id: rel.tagName,
  occurred_at: rel.publishedAt ?? rel.createdAt,
  metadata: { title: clip(rel.name || rel.tagName, 200), url: rel.url ?? null, prerelease: !!rel.isPrerelease },
});

// ---------------------------------------------------------------- talking to GitHub

const headers = (token) => ({ authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "BLOOM-Integrations" });

/** Turns a GitHub answer into data or the right kind of error. `repoScoped` calls treat 404/403/409 as "skip this repository". */
function check(res, what) {
  if (res.ok) return res.data;
  const why = errorText(res);
  if (res.status === 401) throw new AuthError("GitHub no longer accepts BLOOM's access. Reconnect GitHub.");
  const limited = res.headers.get("x-ratelimit-remaining") === "0" || /rate limit|abuse|secondary/i.test(why);
  if ((res.status === 403 || res.status === 429) && limited) throw new RateLimitError("GitHub is limiting requests for now.", retryAfterSeconds(res.headers) ?? 60);
  throw new ProviderError(`GitHub answered ${res.status} (${what})${why ? `: ${why}` : ""}`, res.status);
}

const rest = async (ctx, token, path, { query, method = "GET", json: body } = {}) =>
  request(`${API}${path}${query ? `?${new URLSearchParams(query)}` : ""}`, { method, headers: headers(token), json: body, fetchImpl: ctx.fetch, retries: method === "GET" ? 1 : 0 });

async function graphql(ctx, token, query, variables) {
  const res = await request(`${API}/graphql`, { method: "POST", headers: headers(token), json: { query, variables }, fetchImpl: ctx.fetch, retries: 1 });
  const data = check(res, "GraphQL");
  if (data?.data == null) {
    const msg = data?.errors?.[0]?.message ?? "no data";
    if (/rate limit/i.test(msg)) throw new RateLimitError("GitHub is limiting requests for now.", 60);
    throw new ProviderError(`GitHub rejected the query: ${String(msg).slice(0, 200)}`, 200);
  }
  return data.data;
}

/** The short-lived token an App uses to read one installation (an hour). */
export async function installationToken(ctx, installationId) {
  const { appId, privateKey } = ctx.config.github;
  if (!appId || !privateKey) throw new ConfigError("The GitHub App isn't set up on this BLOOM server.", ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"]);
  const now = Math.floor(ctx.now() / 1000);
  let jwt;
  try {
    jwt = signJwtRs256({ payload: { iat: now - 60, exp: now + 9 * 60, iss: appId }, privateKeyPem: privateKey });
  } catch {
    throw new ConfigError("GITHUB_APP_PRIVATE_KEY isn't a valid private key.", ["GITHUB_APP_PRIVATE_KEY"]);
  }
  const res = await rest(ctx, jwt, `/app/installations/${installationId}/access_tokens`, { method: "POST" });
  if (res.status === 404) throw new AuthError("The BLOOM GitHub App was uninstalled from that account. Connect GitHub again.");
  if (res.status === 401) throw new ProviderError("GitHub rejected BLOOM's app key. Check GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY.", 401);
  if (res.status === 403 && /suspend/i.test(errorText(res))) throw new AuthError("The BLOOM GitHub App is suspended on that account.");
  const data = check(res, "installation token");
  return data.token;
}

const tokenFor = (ctx, creds) => (creds.kind === "app" ? installationToken(ctx, creds.installation_id) : Promise.resolve(creds.token));

async function listRepos(ctx, token, creds, max) {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const res =
      creds.kind === "app"
        ? await rest(ctx, token, "/installation/repositories", { query: { per_page: "100", page: String(page) } })
        : await rest(ctx, token, "/user/repos", { query: { per_page: "100", page: String(page), sort: "pushed", affiliation: "owner,collaborator,organization_member" } });
    const data = check(res, "repositories");
    const list = creds.kind === "app" ? data.repositories ?? [] : data;
    out.push(...list);
    if (list.length < 100) break;
  }
  return out
    .filter((r) => !r.archived && !r.disabled)
    .sort((a, b) => String(b.pushed_at).localeCompare(String(a.pushed_at)))
    .slice(0, max);
}

const REPO_QUERY = `query($owner:String!,$name:String!,$since:GitTimestamp!,$after:String){
  repository(owner:$owner,name:$name){
    defaultBranchRef{ name target{ ... on Commit{ history(first:100, after:$after, since:$since){ pageInfo{hasNextPage endCursor} nodes{ oid messageHeadline committedDate url author{ name user{login} } } } } } }
    pullRequests(first:40, orderBy:{field:UPDATED_AT, direction:DESC}){ nodes{ number title url createdAt mergedAt updatedAt author{login} baseRefName } }
    releases(first:10, orderBy:{field:CREATED_AT, direction:DESC}){ nodes{ tagName name url createdAt publishedAt isPrerelease isDraft author{login} } }
    deployments(first:30, orderBy:{field:CREATED_AT, direction:DESC}){ nodes{ databaseId environment createdAt updatedAt state commitOid commit{ oid messageHeadline } ref{ name } creator{login} latestStatus{ createdAt description logUrl } } }
  }
}`;

/** Everything BLOOM keeps about one repository since `since` (an ISO time). */
export async function fetchRepo(ctx, token, repo, { since, usesDeployments, firstRun }) {
  const [owner, name] = repo.full_name.split("/");
  let data;
  try {
    data = await graphql(ctx, token, REPO_QUERY, { owner, name, since });
  } catch (e) {
    if (e instanceof ProviderError && [403, 404, 451].includes(e.status)) return { skipped: true, deployments: [], activity: [], hasDeployments: usesDeployments };
    throw e;
  }
  const r = data.repository;
  if (!r) return { skipped: true, deployments: [], activity: [], hasDeployments: usesDeployments };
  const id = repo.id;
  const branch = r.defaultBranchRef?.name ?? repo.default_branch;
  const history = r.defaultBranchRef?.target?.history;
  const commits = [...(history?.nodes ?? [])];
  let more = history?.pageInfo;
  for (let n = 0; n < 2 && more?.hasNextPage; n++) {
    const next = await graphql(ctx, token, REPO_QUERY, { owner, name, since, after: more.endCursor });
    const h = next.repository?.defaultBranchRef?.target?.history;
    commits.push(...(h?.nodes ?? []));
    more = h?.pageInfo;
  }
  const deployments = (r.deployments?.nodes ?? []).filter((d) => d.databaseId != null && d.createdAt >= since).map((d) => mapDeployment(d, id));
  const hasDeployments = usesDeployments || (r.deployments?.nodes ?? []).length > 0;

  // Workflow runs (REST): the builds, and the deploys for repos that don't use GitHub Deployments.
  const runs = [];
  const pages = firstRun ? RUN_PAGES_FIRST : RUN_PAGES_LATER;
  for (let page = 1; page <= pages; page++) {
    const res = await rest(ctx, token, `/repos/${owner}/${name}/actions/runs`, { query: { per_page: "100", page: String(page), created: `>=${since.slice(0, 10)}` } });
    if ([403, 404].includes(res.status) && !res.headers.get("x-ratelimit-remaining")?.startsWith("0")) break; // Actions not readable here
    const list = check(res, "workflow runs").workflow_runs ?? [];
    runs.push(...list.map((run) => mapRun(run, id, { usesDeployments: hasDeployments })));
    if (list.length < 100) break;
  }

  const activity = [
    ...commits.map((c) => commitActivity(c, id, branch)),
    ...(r.pullRequests?.nodes ?? []).flatMap((pr) => prActivity(pr, id, since)),
    ...(r.releases?.nodes ?? []).filter((x) => !x.isDraft && (x.publishedAt ?? x.createdAt) >= since).map((x) => releaseActivity(x, id)),
  ];
  return { skipped: false, deployments: [...deployments, ...runs], activity, hasDeployments, counts: { commits: commits.length, runs: runs.length, deployments: deployments.length } };
}

// ---------------------------------------------------------------- connecting

const installUrl = (ctx, state) => `https://github.com/apps/${ctx.config.github.slug}/installations/new?${new URLSearchParams({ state })}`;

function oauthStart(ctx, { redirectUri, sign }) {
  const { clientId } = ctx.config.github;
  return { url: `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state: sign({}) })}` };
}

async function oauthFinish(ctx, { query, redirectUri, sign }) {
  const { clientId, clientSecret } = ctx.config.github;
  if (query.error) throw new ConnectError("denied", "GitHub didn't approve the connection.");
  if (!query.code) throw new ConnectError("denied", "GitHub didn't send back an approval. Try again.");
  const tokenRes = await request("https://github.com/login/oauth/access_token", { method: "POST", headers: { accept: "application/json" }, json: { client_id: clientId, client_secret: clientSecret, code: query.code, redirect_uri: redirectUri }, fetchImpl: ctx.fetch });
  const userToken = tokenRes.data?.access_token;
  if (!userToken) throw new ConnectError("expired_code", "GitHub's approval expired. Start again.");

  const me = check(await rest(ctx, userToken, "/user"), "user");
  const list = check(await rest(ctx, userToken, "/user/installations", { query: { per_page: "100" } }), "installations").installations ?? [];
  const mine = list.filter((i) => !i.suspended_at && (!query.installation_id || String(i.id) === String(query.installation_id)));
  if (query.installation_id && mine.length === 0) throw new ConnectError("installation_not_found", "GitHub didn't list that installation for your account. Start again.");
  if (list.length === 0 && !query.installation_id) return { redirect: installUrl(ctx, sign({})) };

  // Only people who own the account may connect it: your own account, or an organisation you are an owner of.
  const allowed = [];
  for (const inst of mine) {
    if (inst.account?.type === "User") {
      if (inst.account.id === me.id) allowed.push(inst);
    } else {
      const m = await rest(ctx, userToken, `/user/memberships/orgs/${inst.account?.login}`);
      if (m.ok && m.data?.state === "active" && m.data?.role === "admin") allowed.push(inst);
    }
  }
  if (allowed.length === 0) throw new ConnectError("not_owner", "Only the owner of a GitHub account or organization can connect it to BLOOM.");
  return allowed.map((inst) => ({
    external_id: String(inst.id),
    display_name: inst.account.login,
    settings: { account: inst.account.login, account_type: inst.account.type, repository_selection: inst.repository_selection ?? null, kind: "app" },
    credentials: { kind: "app", installation_id: String(inst.id) },
  }));
}

async function connect(ctx, { fields }) {
  const token = String(fields?.token ?? "").trim();
  if (!PAT_RE.test(token)) throw new ConnectError("bad_key", "That doesn't look like a GitHub token. It should start with github_pat_ (or ghp_).");
  const meRes = await rest(ctx, token, "/user");
  if (meRes.status === 401) throw new ConnectError("bad_key", "GitHub says that token isn't valid. Copy it again.");
  const me = check(meRes, "user");
  const repos = await rest(ctx, token, "/user/repos", { query: { per_page: "1" } });
  if (!repos.ok) throw new ConnectError("missing_permission", "That token can't list repositories. Give it read access to Metadata, Contents, Actions, Pull requests and Deployments for the repositories you want.");
  return {
    external_id: `pat:${me.id}`,
    display_name: me.login,
    settings: { account: me.login, kind: "token" },
    credentials: { kind: "token", token },
  };
}

// ---------------------------------------------------------------- syncing

async function sync(ctx, job) {
  const { credentials, cursor, budget, sink, integration } = job;
  const token = await tokenFor(ctx, credentials);
  const last = integration.last_synced_at ? Math.floor(Date.parse(integration.last_synced_at) / 1000) : null;
  const nowSec = Math.floor(ctx.now() / 1000);
  const usesDeployments = { ...(integration.settings?.deploy_repos ?? {}) };
  const stats = {};
  const bump = (k, n) => (stats[k] = (stats[k] ?? 0) + n);

  let state = cursor?.done === false && Array.isArray(cursor.repos) ? cursor : null;
  if (!state) {
    const repos = await listRepos(ctx, token, credentials, ctx.config.github.maxRepos);
    await sink.engineering({ repositories: repos.map(mapRepo) });
    const known = new Map(((await ctx.db.rpc("svc_repositories", { p_integration: integration.id })) ?? []).map((r) => [r.external_id, r]));
    state = {
      since: new Date((last ? last - OVERLAP_SECONDS : nowSec - BACKFILL_DAYS * 86400) * 1000).toISOString(),
      first: !last,
      i: 0,
      repos: repos.filter((r) => known.get(String(r.id))?.tracking_enabled !== false).map((r) => ({ id: r.id, full_name: r.full_name, default_branch: r.default_branch })),
      totals: {},
    };
    bump("repositories", repos.length);
  }

  while (state.i < state.repos.length) {
    if (budget.expired(9000)) break;
    const repo = state.repos[state.i];
    const out = await fetchRepo(ctx, token, repo, { since: state.since, usesDeployments: !!usesDeployments[repo.id], firstRun: state.first });
    if (!out.skipped) {
      if (out.hasDeployments) usesDeployments[repo.id] = true;
      await sink.engineering({ deployments: out.deployments, activity: out.activity });
      bump("deployments", out.deployments.length);
      bump("activity", out.activity.length);
    }
    state.i += 1;
  }
  const done = state.i >= state.repos.length;
  return {
    done,
    cursor: done ? {} : state,
    stats,
    progress: done ? null : { step: "repositories", done: state.i, total: state.repos.length },
    settings: { deploy_repos: usesDeployments },
  };
}

// ---------------------------------------------------------------- webhooks

/**
 * Applies one GitHub webhook event. Everything is written with the same idempotent upserts as a sync.
 * @returns {Promise<{ handled: boolean, action?: string }>}
 */
export async function applyWebhook(ctx, { event, payload, integration, sink, tracked }) {
  const repo = payload.repository;
  if (event === "installation") {
    if (payload.action === "deleted") return { handled: true, action: "disconnect" };
    if (payload.action === "suspend") return { handled: true, action: "suspend" };
    if (payload.action === "unsuspend") return { handled: true, action: "unsuspend" };
    return { handled: false };
  }
  if (!repo?.id || tracked(String(repo.id)) === false) return { handled: false };
  const usesDeployments = !!integration.settings?.deploy_repos?.[repo.id];
  const repositories = [mapRepo(repo)];
  const id = repo.id;

  if (event === "workflow_run" && payload.workflow_run) {
    await sink.engineering({ repositories, deployments: [mapRun(payload.workflow_run, id, { usesDeployments })] });
    return { handled: true };
  }
  if ((event === "deployment_status" || event === "deployment") && payload.deployment) {
    await sink.engineering({ repositories, deployments: [mapDeploymentEvent(payload.deployment, payload.deployment_status, id)] });
    return { handled: true, action: "uses_deployments" };
  }
  if (event === "push" && payload.ref === `refs/heads/${repo.default_branch}`) {
    const activity = (payload.commits ?? []).filter((c) => c.id && c.distinct !== false).map((c) => ({
      repo_external_id: String(id),
      type: "commit",
      actor: c.author?.username ?? c.author?.name ?? null,
      ref: repo.default_branch,
      external_id: c.id,
      occurred_at: c.timestamp,
      metadata: { title: clip(String(c.message ?? "").split("\n")[0], 200), url: c.url ?? null },
    }));
    if (activity.length) await sink.engineering({ repositories, activity });
    return { handled: true };
  }
  if (event === "pull_request" && payload.pull_request) {
    const pr = payload.pull_request;
    const events = prActivity({ number: pr.number, title: pr.title, url: pr.html_url, createdAt: pr.created_at, mergedAt: pr.merged_at, author: { login: pr.user?.login }, baseRefName: pr.base?.ref }, id, "1970-01-01T00:00:00Z");
    const wanted = events.filter((e) => (payload.action === "opened" || payload.action === "reopened" ? e.type === "pull_request_opened" : payload.action === "closed" ? e.type === "pull_request_merged" : false));
    if (wanted.length) await sink.engineering({ repositories, activity: wanted });
    return { handled: true };
  }
  if (event === "release" && payload.action === "published" && payload.release) {
    const rel = payload.release;
    await sink.engineering({ repositories, activity: [releaseActivity({ tagName: rel.tag_name, name: rel.name, url: rel.html_url, createdAt: rel.created_at, publishedAt: rel.published_at, isPrerelease: rel.prerelease, author: { login: rel.author?.login } }, id)] });
    return { handled: true };
  }
  return { handled: false };
}

export default {
  id: "github",
  label: "GitHub",
  intervals: { auto: 10 * 60, manual: 30 },
  methods: [
    {
      id: "app",
      kind: "oauth",
      label: "Install the BLOOM GitHub App",
      fields: [],
      steps: ["Sign in to GitHub and approve BLOOM.", "Choose the account or organization, and the repositories BLOOM may read.", "You're sent back to BLOOM and the first import starts."],
      note: "BLOOM only reads. You can uninstall the app on GitHub any time.",
      needs: (c) => [!c.github.appId && "GITHUB_APP_ID", !c.github.slug && "GITHUB_APP_SLUG", !c.github.privateKey && "GITHUB_APP_PRIVATE_KEY", !c.github.clientId && "GITHUB_CLIENT_ID", !c.github.clientSecret && "GITHUB_CLIENT_SECRET"].filter(Boolean),
    },
    {
      id: "token",
      kind: "fields",
      label: "Personal access token",
      fields: [{ name: "token", label: "Fine-grained personal access token", type: "password", placeholder: "github_pat_…", autocomplete: "off" }],
      steps: [
        "On GitHub, open Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.",
        "Choose the repositories to include, and give read-only access to Metadata, Contents, Actions, Pull requests and Deployments.",
        "Copy the token and paste it here.",
      ],
      note: "Tokens expire, and live updates aren't available this way: BLOOM checks for new activity every few minutes instead.",
      needs: () => [],
    },
  ],

  connect,
  oauthStart,
  oauthFinish,
  sync,
  applyWebhook,

  async revoke() {
    // Uninstalling the App is done on GitHub (Settings → Applications); BLOOM deletes its copy of the access.
  },
};
