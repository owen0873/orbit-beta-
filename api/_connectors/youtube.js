// YouTube: channel revenue, subscribers and growth.
//
// Connected through Google sign-in with read-only permissions (YouTube Data and YouTube Analytics, plus the monetary
// scope for revenue). BLOOM keeps the refresh token encrypted and fetches a fresh access token for every sync.
//
// What is stored: the channel (name, subscribers, views, videos) and one row per day (views, watch time, subscribers
// gained/lost, estimated revenue). Revenue only exists for channels in the YouTube Partner Program; without it the page says so.

import { AuthError, ConnectError, ProviderError, RateLimitError } from "../_lib/errors.js";
import { errorText, request, retryAfterSeconds } from "../_lib/http.js";
import { decimalToCents } from "../_lib/money.js";
import { dayString } from "../_lib/util.js";

const SCOPES = {
  data: "https://www.googleapis.com/auth/youtube.readonly",
  analytics: "https://www.googleapis.com/auth/yt-analytics.readonly",
  revenue: "https://www.googleapis.com/auth/yt-analytics-monetary.readonly",
};
const BACKFILL_DAYS = 730;
/** YouTube revises recent days for a while, so each sync re-reads this many. */
const OVERLAP_DAYS = 10;
const CHUNK_DAYS = 365;
const DAY = 86400000;

// ---------------------------------------------------------------- mapping (pure, unit-tested)

/** Analytics rows ([day, views, minutes, gained, lost, revenue?]) -> channel_daily rows. */
export function mapDays(rows, withRevenue) {
  return (rows ?? []).map((r) => ({
    day: r[0],
    views: Number(r[1]) || 0,
    watch_minutes: Math.round(Number(r[2]) || 0),
    subs_gained: Number(r[3]) || 0,
    subs_lost: Number(r[4]) || 0,
    revenue_cents: withRevenue ? decimalToCents(r[5] ?? 0) : null,
  }));
}

export function mapChannel(item, extra = {}) {
  const s = item.statistics ?? {};
  return {
    external_id: item.id,
    title: item.snippet?.title ?? "YouTube channel",
    handle: item.snippet?.customUrl ?? null,
    thumbnail_url: item.snippet?.thumbnails?.default?.url ?? null,
    subscriber_count: s.hiddenSubscriberCount ? null : Number(s.subscriberCount ?? 0),
    view_count: Number(s.viewCount ?? 0),
    video_count: Number(s.videoCount ?? 0),
    subscribers_hidden: !!s.hiddenSubscriberCount,
    revenue_enabled: false,
    currency: "usd",
    ...extra,
  };
}

// ---------------------------------------------------------------- talking to Google

async function refreshAccessToken(ctx, creds) {
  const { clientId, clientSecret } = ctx.config.google;
  const res = await request("https://oauth2.googleapis.com/token", {
    method: "POST",
    form: { client_id: clientId, client_secret: clientSecret, refresh_token: creds.refresh_token, grant_type: "refresh_token" },
    fetchImpl: ctx.fetch,
  });
  if (res.ok && res.data?.access_token) return res.data.access_token;
  if (res.data?.error === "invalid_grant" || res.status === 400 || res.status === 401) {
    throw new AuthError("Google no longer lets BLOOM read this channel (the permission was removed or has expired). Reconnect YouTube.");
  }
  throw new ProviderError(`Google answered ${res.status} when BLOOM asked for access.`, res.status);
}

const bearer = (token) => ({ authorization: `Bearer ${token}`, accept: "application/json" });

async function channelNow(ctx, token) {
  const res = await request(`https://www.googleapis.com/youtube/v3/channels?${new URLSearchParams({ part: "snippet,statistics", mine: "true" })}`, { headers: bearer(token), fetchImpl: ctx.fetch });
  if (res.status === 401) throw new AuthError("Google no longer accepts BLOOM's access. Reconnect YouTube.");
  if (res.status === 403 && /quota/i.test(errorText(res))) throw new RateLimitError("YouTube's daily limit for BLOOM is used up. Syncing continues later.", 3600);
  if (!res.ok) throw new ProviderError(`YouTube answered ${res.status}${errorText(res) ? `: ${errorText(res)}` : ""}`, res.status);
  return res.data?.items?.[0] ?? null;
}

/** One Analytics call. Returns { rows } or { noRevenue: true } when revenue isn't available to this channel. */
async function report(ctx, token, { start, end, withRevenue }) {
  const metrics = ["views", "estimatedMinutesWatched", "subscribersGained", "subscribersLost", ...(withRevenue ? ["estimatedRevenue"] : [])].join(",");
  const res = await request(`https://youtubeanalytics.googleapis.com/v2/reports?${new URLSearchParams({ ids: "channel==MINE", startDate: start, endDate: end, dimensions: "day", metrics, sort: "day", currency: "USD" })}`, { headers: bearer(token), fetchImpl: ctx.fetch });
  if (res.ok) return { rows: res.data?.rows ?? [] };
  if (res.status === 401) throw new AuthError("Google no longer accepts BLOOM's access. Reconnect YouTube.");
  if (withRevenue && [400, 403].includes(res.status)) return { noRevenue: true };
  if (res.status === 429 || (res.status === 403 && /quota|rate/i.test(errorText(res)))) throw new RateLimitError("YouTube is limiting requests for now.", retryAfterSeconds(res.headers) ?? 600);
  throw new ProviderError(`YouTube Analytics answered ${res.status}${errorText(res) ? `: ${errorText(res)}` : ""}`, res.status);
}

// ---------------------------------------------------------------- connecting

function oauthStart(ctx, { redirectUri, sign }) {
  const { clientId } = ctx.config.google;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: Object.values(SCOPES).join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: sign({}),
  })}`;
  return { url };
}

async function oauthFinish(ctx, { query, redirectUri }) {
  const { clientId, clientSecret } = ctx.config.google;
  if (query.error) throw new ConnectError(query.error === "access_denied" ? "denied" : "provider_error", "Google didn't approve the connection.");
  if (!query.code) throw new ConnectError("denied", "Google didn't send back an approval. Try again.");
  const res = await request("https://oauth2.googleapis.com/token", {
    method: "POST",
    form: { code: query.code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" },
    fetchImpl: ctx.fetch,
  });
  if (!res.ok || !res.data?.access_token) throw new ConnectError("expired_code", "Google's approval expired. Start again.");
  if (!res.data.refresh_token) throw new ConnectError("no_refresh_token", "Google didn't allow BLOOM to stay connected. Remove BLOOM at myaccount.google.com/permissions and connect again.");
  const granted = String(res.data.scope ?? "").split(/\s+/);
  const missing = [SCOPES.data, SCOPES.analytics].filter((s) => !granted.includes(s));
  if (missing.length) throw new ConnectError("missing_permission", "BLOOM needs permission to view your YouTube channel and its analytics. Connect again and keep every box ticked.");
  const channel = await channelNow(ctx, res.data.access_token);
  if (!channel) throw new ConnectError("no_channel", "That Google account doesn't have a YouTube channel. Choose the account (or brand account) that owns your channel.");
  const revenueScope = granted.includes(SCOPES.revenue);
  return {
    external_id: channel.id,
    display_name: channel.snippet?.title ?? "YouTube channel",
    settings: { channel_id: channel.id, handle: channel.snippet?.customUrl ?? null, revenue_scope: revenueScope },
    credentials: { refresh_token: res.data.refresh_token, revenue_scope: revenueScope },
  };
}

// ---------------------------------------------------------------- syncing

async function sync(ctx, job) {
  const { credentials, sink, integration } = job;
  const token = await refreshAccessToken(ctx, credentials);
  const item = await channelNow(ctx, token);
  if (!item) throw new AuthError("This Google account no longer has the YouTube channel BLOOM was connected to. Reconnect YouTube.");

  const todayMs = Date.parse(dayString(ctx.now()));
  const last = integration.last_synced_at ? Date.parse(dayString(Date.parse(integration.last_synced_at))) : null;
  const startMs = last ? last - OVERLAP_DAYS * DAY : todayMs - BACKFILL_DAYS * DAY;
  let withRevenue = credentials.revenue_scope !== false;
  const days = [];
  for (let from = startMs; from <= todayMs; from += CHUNK_DAYS * DAY) {
    const to = Math.min(todayMs, from + (CHUNK_DAYS - 1) * DAY);
    let out = await report(ctx, token, { start: dayString(from), end: dayString(to), withRevenue });
    if (out.noRevenue) {
      withRevenue = false;
      out = await report(ctx, token, { start: dayString(from), end: dayString(to), withRevenue: false });
    }
    days.push(...mapDays(out.rows, withRevenue));
  }
  await sink.channel({ channel: mapChannel(item, { revenue_enabled: withRevenue }), days });
  return {
    done: true,
    cursor: {},
    stats: { days: days.length },
    settings: { revenue_enabled: withRevenue, revenue_scope: credentials.revenue_scope !== false },
    display_name: item.snippet?.title,
  };
}

export default {
  id: "youtube",
  label: "YouTube",
  intervals: { auto: 3 * 3600, manual: 5 * 60 },
  methods: [
    {
      id: "oauth",
      kind: "oauth",
      label: "Sign in with Google",
      fields: [],
      steps: ["Sign in with the Google account that owns your channel.", "Approve read-only access to the channel and its analytics (keep the revenue box ticked to see earnings).", "You're sent back to BLOOM."],
      note: "BLOOM only reads. You can remove it any time at myaccount.google.com/permissions. Revenue is shown only for channels in the YouTube Partner Program.",
      needs: (c) => [!c.google.clientId && "GOOGLE_CLIENT_ID", !c.google.clientSecret && "GOOGLE_CLIENT_SECRET"].filter(Boolean),
    },
  ],

  oauthStart,
  oauthFinish,
  sync,

  async revoke(ctx, { credentials }) {
    if (!credentials?.refresh_token) return;
    await request("https://oauth2.googleapis.com/revoke", { method: "POST", form: { token: credentials.refresh_token }, fetchImpl: ctx.fetch, timeoutMs: 8000 });
  },
};
