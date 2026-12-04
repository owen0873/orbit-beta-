// Small HTTP helpers: JSON responses, cookies, and a fetch wrapper with a timeout, retries and tidy errors.

import { AuthError, HttpError, ProviderError, RateLimitError } from "./errors.js";
import { sleep } from "./util.js";

const NO_STORE = { "cache-control": "no-store" };

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE, ...headers } });
}

/** @param {string} url @param {string[]} [setCookies] */
export function redirect(url, setCookies = []) {
  const h = new Headers({ location: url, ...NO_STORE });
  for (const c of setCookies) h.append("set-cookie", c);
  return new Response(null, { status: 302, headers: h });
}

/** @param {string} name @param {string} value @param {{ maxAge?: number, path?: string, secure?: boolean, httpOnly?: boolean, sameSite?: string }} [opts] */
export function serializeCookie(name, value, { maxAge, path = "/", secure = true, httpOnly = true, sameSite = "Lax" } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (maxAge !== undefined) parts.push(`Max-Age=${Math.floor(maxAge)}`);
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* ignore a malformed cookie */
    }
  }
  return out;
}

export function bearerToken(request) {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

/** Request body as JSON ({} when empty); rejects anything that is not an object or is too large. */
export async function readJson(request, maxBytes = 64 * 1024) {
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, "too_large", "That request is too large.");
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    return v;
  } catch {
    throw new HttpError(400, "bad_json", "The request body must be a JSON object.");
  }
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return "the provider";
  }
};

/** Seconds a provider asked us to wait (Retry-After or GitHub's rate-limit reset), or undefined. */
export function retryAfterSeconds(headers, nowMs = Date.now()) {
  const ra = headers?.get?.("retry-after");
  if (ra && /^\d+$/.test(ra)) return Math.min(Number(ra), 3600);
  const reset = headers?.get?.("x-ratelimit-reset");
  if (reset && /^\d+$/.test(reset)) return Math.max(1, Math.min(Number(reset) - Math.floor(nowMs / 1000), 3600));
  return undefined;
}

/**
 * One HTTP call. Returns { status, ok, headers, text, data } for any answer (even 4xx/5xx) so the caller can decide what it means;
 * throws ProviderError only when the provider can't be reached at all. Safe reads (GET) retry on 429/5xx and network errors.
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, body?: string, json?: unknown, form?: Record<string,string>, timeoutMs?: number,
 *           retries?: number, fetchImpl?: typeof fetch, maxRetryWaitSec?: number }} [opts]
 */
export async function request(url, opts = {}) {
  const { method = "GET", headers = {}, body, json: jsonBody, form, timeoutMs = 15000, fetchImpl = (...a) => globalThis.fetch(...a), maxRetryWaitSec = 5 } = opts;
  const retries = opts.retries ?? (method === "GET" ? 2 : 0);
  const h = { ...headers };
  let payload = body;
  if (jsonBody !== undefined) {
    payload = JSON.stringify(jsonBody);
    h["content-type"] ??= "application/json";
  } else if (form) {
    payload = new URLSearchParams(form).toString();
    h["content-type"] ??= "application/x-www-form-urlencoded";
  }
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { method, headers: h, body: payload, signal: ac.signal });
      const text = await res.text();
      clearTimeout(timer);
      if (RETRY_STATUS.has(res.status) && attempt < retries) {
        const wait = retryAfterSeconds(res.headers) ?? 0.4 * 2 ** attempt;
        if (wait <= maxRetryWaitSec) {
          await sleep(wait * 1000);
          continue;
        }
      }
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          /* not JSON */
        }
      }
      return { status: res.status, ok: res.status >= 200 && res.status < 300, headers: res.headers, text, data };
    } catch (e) {
      clearTimeout(timer);
      lastError = e;
      if (attempt < retries) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }
  throw new ProviderError(`Couldn't reach ${hostOf(url)}${lastError?.name === "AbortError" ? " (it took too long to answer)" : ""}.`);
}

/** The most useful short sentence in a provider's error body. */
export function errorText(res) {
  const d = res?.data;
  const pick =
    (typeof d?.error === "object" ? d.error?.message : undefined) ??
    d?.error_description ??
    d?.message ??
    (typeof d?.error === "string" ? d.error : undefined) ??
    d?.errors?.[0]?.message ??
    (typeof d?.errors === "string" ? d.errors : undefined) ??
    (res?.text && !res.text.trimStart().startsWith("<") ? res.text : "");
  return String(pick ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
}

/**
 * The parsed body of a successful answer; otherwise throws the right kind of error.
 * @param {{ status: number, ok: boolean, headers: Headers, data: any, text: string }} res
 * @param {string} label who answered, for the message ("Stripe")
 * @param {{ auth?: number[] }} [opts] statuses that mean "our credentials are no good" (default 401)
 */
export function expectOk(res, label, { auth = [401] } = {}) {
  if (res.ok) return res.data ?? {};
  const why = errorText(res);
  if (auth.includes(res.status)) throw new AuthError(`${label} no longer accepts this connection${why ? ` (${why})` : ""}.`);
  if (res.status === 429) throw new RateLimitError(`${label} is limiting requests for now.`, retryAfterSeconds(res.headers) ?? 60);
  throw new ProviderError(`${label} answered ${res.status}${why ? `: ${why}` : ""}`, res.status);
}
