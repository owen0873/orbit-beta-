// Stripe: revenue, payments, subscriptions and refunds.
//
// Connected with a *restricted, read-only API key* the owner creates in their own Stripe dashboard (Stripe's one-click
// "read only" OAuth is only for its legacy Extensions). BLOOM stores the key encrypted and never shows it again.
//
// What is read: customers, subscriptions (with their plans), charges (payments) and refunds.
// Sync: the first run walks back through history in pages (resuming across calls); later runs fetch what is new since the
// last run (with an overlap, so late updates are never missed) and re-read subscriptions, whose status changes over time.
// Everything is written idempotently, so re-reading is always safe.

import { createHash } from "node:crypto";
import { activityFor } from "../_lib/activity.js";
import { AuthError, ConnectError, ProviderError } from "../_lib/errors.js";
import { expectOk, request } from "../_lib/http.js";
import { minorToCents } from "../_lib/money.js";
import { isoFromUnix } from "../_lib/util.js";

const API = "https://api.stripe.com/v1";
const VERSION = "2024-06-20";
const KEY_RE = /^(rk|sk)_(live|test)_[A-Za-z0-9]{16,}$/;
/** BLOOM looks back this far on the first import (Stripe can hold years of history). */
const BACKFILL_DAYS = 730;
/** Later syncs re-read this much extra, so edits to recent records are never missed. */
const OVERLAP_SECONDS = 2 * 24 * 3600;
const PAGE = 100;
/** Customers referenced by a payment but not yet stored are fetched one by one, up to this many per page. */
const MAX_CUSTOMER_LOOKUPS = 25;

/** @param {Record<string,string|string[]> | [string,string][]} query */
const qs = (query) => {
  const p = new URLSearchParams();
  const pairs = Array.isArray(query) ? query : Object.entries(query).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]]));
  for (const [k, v] of pairs) p.append(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
const call = (ctx, key, path, query = {}) =>
  request(`${API}${path}${qs(query)}`, { headers: { authorization: `Bearer ${key}`, "stripe-version": VERSION }, fetchImpl: ctx.fetch });

const money = (amount, currency) => minorToCents(amount, currency);
const idOf = (v) => (typeof v === "string" ? v : v?.id ?? null);

// ---------------------------------------------------------------- mapping (pure, unit-tested)

export function mapCustomer(c) {
  return {
    external_id: c.id,
    name: c.name ?? c.shipping?.name ?? null,
    email: c.email ?? null,
    created_at: isoFromUnix(c.created),
    metadata: { country: c.address?.country ?? null },
  };
}

const INTERVALS = new Set(["day", "week", "month", "year"]);
const STATUSES = new Set(["trialing", "active", "past_due", "canceled", "unpaid", "paused", "incomplete"]);

/**
 * One subscription becomes one row. Several items are added together (price × quantity), counted on the first item's interval.
 * @param {any} s a Stripe subscription
 * @param {Record<string,string>} [productNames] product id -> name
 */
export function mapSubscription(s, productNames = {}) {
  const items = s.items?.data ?? [];
  const first = items[0];
  const price = first?.price ?? first?.plan ?? s.plan ?? {};
  const currency = String(s.currency ?? price.currency ?? "usd").toLowerCase();
  const interval = price.recurring?.interval ?? price.interval ?? "month";
  const intervalCount = price.recurring?.interval_count ?? price.interval_count ?? 1;
  const counted = items.filter((i) => {
    const p = i.price ?? i.plan ?? {};
    return (p.recurring?.interval ?? p.interval) === interval && (p.recurring?.interval_count ?? p.interval_count ?? 1) === intervalCount;
  });
  const perCycle = (counted.length ? counted : items).reduce((sum, i) => {
    const p = i.price ?? i.plan ?? {};
    const unit = p.unit_amount ?? (p.unit_amount_decimal ? Math.round(Number(p.unit_amount_decimal)) : 0);
    return sum + money(unit ?? 0, currency) * (i.quantity ?? 1);
  }, 0);
  const productId = idOf(price.product);
  return {
    external_id: s.id,
    customer_external_id: idOf(s.customer),
    status: STATUSES.has(s.status) ? s.status : s.status === "incomplete_expired" ? "canceled" : "incomplete",
    plan_name: price.nickname ?? (productId ? productNames[productId] : null) ?? null,
    billing_interval: INTERVALS.has(interval) ? interval : "month",
    interval_count: Math.max(1, Number(intervalCount) || 1),
    unit_amount_cents: perCycle,
    quantity: 1,
    currency,
    current_period_start: isoFromUnix(s.current_period_start ?? first?.current_period_start),
    current_period_end: isoFromUnix(s.current_period_end ?? first?.current_period_end),
    started_at: isoFromUnix(s.start_date ?? s.created),
    canceled_at: isoFromUnix(s.ended_at ?? s.canceled_at),
    metadata: { cancel_at_period_end: !!s.cancel_at_period_end },
  };
}

/** A charge is a payment. Failed ones are kept (they matter to a business); refunded money is a separate refund row. */
export function mapCharge(ch, productNames = {}) {
  const invoice = ch.invoice && typeof ch.invoice === "object" ? ch.invoice : null;
  const line = invoice?.lines?.data?.[0];
  const productId = idOf(line?.price?.product ?? line?.plan?.product);
  const description = ch.description ?? line?.description ?? null;
  return {
    external_id: ch.id,
    customer_external_id: idOf(ch.customer),
    subscription_external_id: idOf(invoice?.subscription),
    type: "payment",
    status: ch.status === "succeeded" ? "succeeded" : ch.status === "failed" ? "failed" : "pending",
    amount_cents: money(ch.amount, ch.currency),
    currency: String(ch.currency ?? "usd").toLowerCase(),
    product_name: (productId && productNames[productId]) || line?.price?.nickname || null,
    description: description ? String(description).slice(0, 300) : null,
    occurred_at: isoFromUnix(ch.created),
    metadata: { failure_code: ch.failure_code ?? null, failure_message: ch.failure_message ?? null, payment_method: ch.payment_method_details?.type ?? null },
  };
}

/** @param {any} r a Stripe refund @param {Record<string,string|null>} [customers] charge id -> customer id */
export function mapRefund(r, customers = {}) {
  const charge = idOf(r.charge);
  return {
    external_id: r.id,
    customer_external_id: (charge && customers[charge]) || null,
    subscription_external_id: null,
    type: "refund",
    status: r.status === "succeeded" ? "succeeded" : r.status === "failed" || r.status === "canceled" ? "failed" : "pending",
    amount_cents: money(r.amount, r.currency),
    currency: String(r.currency ?? "usd").toLowerCase(),
    product_name: null,
    description: r.reason ? `Refund (${String(r.reason).replace(/_/g, " ")})` : "Refund",
    occurred_at: isoFromUnix(r.created),
    metadata: { charge },
  };
}

export function subscriptionActivity(sub) {
  if (!sub.customer_external_id) return [];
  const out = [
    { customer_external_id: sub.customer_external_id, type: "subscription_started", external_id: sub.external_id, occurred_at: sub.started_at, description: `Subscribed${sub.plan_name ? ` to ${sub.plan_name}` : ""}`, metadata: {} },
  ];
  if (sub.canceled_at) out.push({ customer_external_id: sub.customer_external_id, type: "subscription_canceled", external_id: sub.external_id, occurred_at: sub.canceled_at, description: "Subscription canceled", metadata: {} });
  return out.filter((a) => a.occurred_at);
}

/** A stable id for an account we can't ask Stripe about (restricted keys usually can't read /v1/account). */
export const keyFingerprint = (key) => createHash("sha256").update(`stripe:${key}`).digest("hex").slice(0, 24);

// ---------------------------------------------------------------- connecting

async function connect(ctx, { fields }) {
  const key = String(fields?.api_key ?? "").trim();
  if (!KEY_RE.test(key)) throw new ConnectError("bad_key", "That doesn't look like a Stripe API key. It should start with rk_live_ (a restricted key).");
  if (key.startsWith("sk_")) throw new ConnectError("key_too_powerful", "That's a standard secret key, which can change things in your Stripe account. Create a restricted key with read-only access instead (the steps are above).");
  const test = key.includes("_test_");

  // A restricted key can only read what it was given, so reading each thing BLOOM needs is the honest "does this work?" check.
  const probe = await call(ctx, key, "/customers", { limit: "1" });
  if (probe.status === 401) throw new ConnectError("bad_key", "Stripe says that key isn't valid. Copy it again from your dashboard.");
  if (probe.status === 403) throw new ConnectError("missing_permission", "That key can't read Customers. Edit it in Stripe and set Customers to Read.");
  if (!probe.ok) throw new ConnectError("provider_unreachable", `Stripe answered ${probe.status} when BLOOM tried the key.`);
  for (const [path, label] of [["/charges", "Charges and Refunds"], ["/subscriptions", "Subscriptions"], ["/refunds", "Charges and Refunds"]]) {
    const r = await call(ctx, key, path, { limit: "1" });
    if (r.status === 403) throw new ConnectError("missing_permission", `That key can't read ${label}. Edit it in Stripe and set ${label} to Read.`);
    if (!r.ok && r.status !== 404) throw new ConnectError("provider_unreachable", `Stripe answered ${r.status} when BLOOM tried the key.`);
  }
  // Each payment is read together with its invoice (that is how BLOOM names the plan that was paid for), which needs Invoices.
  const withInvoice = await call(ctx, key, "/charges", [["limit", "1"], ["expand[]", "data.invoice"]]);
  if (withInvoice.status === 403) throw new ConnectError("missing_permission", "That key can't read Invoices. Edit it in Stripe and set Invoices to Read.");

  // Name the account if Stripe lets this key do so; otherwise fall back to a fingerprint of the key.
  let accountId = null;
  let display = test ? "Stripe (test mode)" : "Stripe";
  const acct = await call(ctx, key, "/account");
  if (acct.ok && acct.data?.id) {
    accountId = acct.data.id;
    display = acct.data.settings?.dashboard?.display_name || acct.data.business_profile?.name || display;
  }
  return {
    external_id: accountId ?? keyFingerprint(key),
    display_name: display,
    settings: { livemode: !test, key_hint: `${key.slice(0, 8)}…${key.slice(-4)}` },
    credentials: { api_key: key },
  };
}

// ---------------------------------------------------------------- syncing

const STEPS = ["customers", "subscriptions", "charges", "refunds"];

async function listPage(ctx, key, step, { since, after }) {
  const q = [["limit", PAGE]];
  if (step === "subscriptions") q.push(["status", "all"]); // include canceled ones: they are history, and their status changes
  else q.push(["created[gte]", since]);
  if (after) q.push(["starting_after", after]);
  if (step === "charges") q.push(["expand[]", "data.invoice"]);
  const res = await call(ctx, key, `/${step}`, q);
  const data = expectOk(res, "Stripe", { auth: [401] });
  return { items: data.data ?? [], hasMore: !!data.has_more };
}

/** Product names for the ids we haven't looked up yet (kept in `names`, one list call per ≤100 products). */
async function lookupProducts(ctx, key, ids, names) {
  const need = [...new Set(ids.filter((i) => i && !(i in names)))];
  for (let i = 0; i < need.length; i += 100) {
    const part = need.slice(i, i + 100);
    const res = await call(ctx, key, "/products", [["limit", 100], ...part.map((id) => ["ids[]", id])]);
    if (res.status === 403) {
      for (const id of part) names[id] = "";
      continue; // the key can't read products: plans simply show without a name
    }
    for (const p of expectOk(res, "Stripe").data ?? []) names[p.id] = p.name ?? "";
    for (const id of part) names[id] ??= "";
  }
}

/** Customers a payment or subscription points at that BLOOM hasn't stored: fetched so the payment is linked to a person. */
async function resolveCustomers(ctx, key, sink, ids) {
  const missing = (await sink.missingCustomers("stripe", [...new Set(ids.filter(Boolean))])).slice(0, MAX_CUSTOMER_LOOKUPS);
  const found = [];
  for (const id of missing) {
    const res = await call(ctx, key, `/customers/${id}`);
    if (res.ok && res.data?.id && !res.data.deleted) found.push(mapCustomer(res.data));
    else if (res.status === 401) throw new AuthError("Stripe says this key can no longer read your data.");
  }
  return found;
}

/** charge id -> customer id for refunds (a refund names its charge, not its customer). */
async function customersOfCharges(ctx, key, chargeIds) {
  const out = {};
  const unique = [...new Set(chargeIds.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 20) {
    const part = unique.slice(i, i + 20);
    const results = await Promise.all(part.map((id) => call(ctx, key, `/charges/${id}`)));
    results.forEach((res, n) => {
      if (res.ok && res.data?.customer) out[part[n]] = idOf(res.data.customer);
      else if (res.status === 401) throw new AuthError("Stripe says this key can no longer read your data.");
      else if (!res.ok && ![403, 404].includes(res.status)) throw new ProviderError(`Stripe answered ${res.status}`, res.status);
    });
  }
  return out;
}

export default {
  id: "stripe",
  label: "Stripe",
  intervals: { auto: 15 * 60, manual: 30 },
  methods: [
    {
      id: "key",
      kind: "fields",
      label: "Restricted API key",
      fields: [{ name: "api_key", label: "Restricted API key", type: "password", placeholder: "rk_live_…", autocomplete: "off" }],
      steps: [
        "In Stripe, open Developers → API keys → Create restricted key.",
        "Give it Read access to Charges and Refunds, Customers, Subscriptions, Invoices and Products. Leave everything else at None.",
        "Create the key, copy it (it starts with rk_live_) and paste it here.",
      ],
      note: "BLOOM can only read with this key. It is stored encrypted and never shown again.",
      needs: () => [],
    },
  ],

  connect,

  async sync(ctx, job) {
    const { credentials, cursor, budget, sink, integration } = job;
    const key = credentials.api_key;
    const nowSec = Math.floor(ctx.now() / 1000);
    const resume = cursor?.done === false && cursor.step ? cursor : null;
    const lastSync = integration.last_synced_at ? Math.floor(Date.parse(integration.last_synced_at) / 1000) : null;
    let state = resume ?? {
      step: STEPS[0],
      since: lastSync ? lastSync - OVERLAP_SECONDS : nowSec - BACKFILL_DAYS * 86400,
      after: null,
      totals: {},
    };
    const stats = {};
    const bump = (k, n) => {
      stats[k] = (stats[k] ?? 0) + n;
      state.totals[k] = (state.totals[k] ?? 0) + n;
    };
    const names = {};

    while (state.step) {
      if (budget.expired(6000)) break;
      const { items, hasMore } = await listPage(ctx, key, state.step, state);
      if (state.step === "customers") {
        await sink.revenue("stripe", { customers: items.map(mapCustomer) });
        bump("customers", items.length);
      } else if (state.step === "subscriptions") {
        await lookupProducts(ctx, key, items.flatMap((s) => (s.items?.data ?? []).map((i) => idOf((i.price ?? i.plan)?.product))), names);
        const subs = items.map((s) => mapSubscription(s, names));
        const customers = await resolveCustomers(ctx, key, sink, subs.map((s) => s.customer_external_id));
        await sink.revenue("stripe", { customers, subscriptions: subs, activity: subs.flatMap(subscriptionActivity) });
        bump("subscriptions", items.length);
      } else if (state.step === "charges") {
        await lookupProducts(ctx, key, items.map((c) => idOf(c.invoice?.lines?.data?.[0]?.price?.product ?? c.invoice?.lines?.data?.[0]?.plan?.product)), names);
        const tx = items.map((c) => mapCharge(c, names));
        const customers = await resolveCustomers(ctx, key, sink, tx.map((t) => t.customer_external_id));
        await sink.revenue("stripe", { customers, transactions: tx, activity: tx.map(activityFor).filter(Boolean) });
        bump("payments", items.length);
      } else if (state.step === "refunds") {
        const byCharge = await customersOfCharges(ctx, key, items.map((r) => idOf(r.charge)));
        const tx = items.map((r) => mapRefund(r, byCharge));
        const customers = await resolveCustomers(ctx, key, sink, tx.map((t) => t.customer_external_id));
        await sink.revenue("stripe", { customers, transactions: tx, activity: tx.map(activityFor).filter(Boolean) });
        bump("refunds", items.length);
      }
      if (hasMore && items.length) {
        state.after = items[items.length - 1].id;
      } else {
        state = { ...state, step: STEPS[STEPS.indexOf(state.step) + 1] ?? null, after: null };
      }
    }
    const done = !state.step;
    return {
      done,
      cursor: done ? {} : state,
      stats,
      progress: done ? null : { step: state.step, ...state.totals },
    };
  },

  async revoke() {
    // A restricted key can't revoke itself. BLOOM deletes its copy; the owner can roll the key in Stripe to kill it everywhere.
  },
};
