// Shopify: orders, customers, products and sales.
//
// Three ways to connect, because Shopify has changed how apps get access:
//   oauth  – the normal "install this app" flow, using the Shopify app whose id/secret are in BLOOM's settings;
//   app    – a store owner's own app made in their Shopify Dev Dashboard (client id + secret, no install screen);
//   token  – an Admin API access token (shpat_…) from a store's older custom app.
// All three end up as an Admin API access token BLOOM keeps encrypted. BLOOM only ever reads.
//
// Sync: products, then orders (with their lines, refunds and buyers). Orders are read oldest-update-first so a first import
// can stop and resume; later runs ask only for orders changed since the last run.

import { activityFor } from "../_lib/activity.js";
import { AuthError, ConnectError, ProviderError, RateLimitError } from "../_lib/errors.js";
import { request } from "../_lib/http.js";
import { hmacHex, safeEqual } from "../_lib/crypto.js";
import { decimalToCents } from "../_lib/money.js";
import { sleep } from "../_lib/util.js";

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const SCOPES = ["read_orders", "read_customers", "read_products"];
const BACKFILL_DAYS = 730;
const OVERLAP_SECONDS = 2 * 24 * 3600;
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------- small helpers (pure, unit-tested)

/** "My-Store", "https://my-store.myshopify.com/admin" or "my-store" -> "my-store.myshopify.com" (or null if it can't be one). */
export function normalizeShop(input) {
  let s = String(input ?? "").trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, "").split(/[/?#]/)[0];
  if (!s.includes(".")) s = `${s}.myshopify.com`;
  return SHOP_RE.test(s) ? s : null;
}

/** gid://shopify/Order/123?x=y -> "123" */
export const gidNum = (gid) => (typeof gid === "string" && gid ? gid.split("?")[0].split("/").pop() : null);
const money = (set) => decimalToCents(set?.shopMoney?.amount ?? set?.amount);
const lc = (v) => (typeof v === "string" ? v.toLowerCase() : null);

/** Checks the signature Shopify puts on its redirect back to us: HMAC-SHA256 of the other parameters, hex. */
export function verifyShopifyHmac(query, secret) {
  const given = String(query.hmac ?? "");
  if (!given || !secret) return false;
  const message = Object.keys(query)
    .filter((k) => k !== "hmac")
    .sort()
    .map((k) => `${k}=${query[k]}`)
    .join("&");
  return safeEqual(hmacHex(secret, message), given);
}

export function mapProduct(p) {
  const range = p.priceRangeV2 ?? {};
  return {
    external_id: gidNum(p.id),
    title: p.title,
    status: lc(p.status),
    vendor: p.vendor || null,
    product_type: p.productType || null,
    total_inventory: p.totalInventory ?? null,
    price_min_cents: range.minVariantPrice ? decimalToCents(range.minVariantPrice.amount) : null,
    price_max_cents: range.maxVariantPrice ? decimalToCents(range.maxVariantPrice.amount) : null,
    currency: lc(range.minVariantPrice?.currencyCode),
    created_at: p.createdAt,
    updated_at: p.updatedAt,
    metadata: { handle: p.handle ?? null },
  };
}

function paymentStatus(financial, cancelled) {
  switch (financial) {
    case "PAID":
    case "PARTIALLY_REFUNDED":
    case "REFUNDED":
      return "succeeded";
    case "VOIDED":
    case "EXPIRED":
      return "failed";
    case "PARTIALLY_PAID":
    case "AUTHORIZED":
    case "PENDING":
      return "pending";
    default:
      return cancelled ? "failed" : "pending";
  }
}

const channelOf = (sourceName) => (!sourceName ? null : /^\d+$/.test(sourceName) ? "app" : String(sourceName).toLowerCase().slice(0, 40));

/**
 * One Shopify order -> the order row (with lines), the buyer, the payment and refund rows, and the buyer's timeline entries.
 * Test orders are kept (flagged) but never counted as revenue.
 */
export function mapOrder(o) {
  const customerId = gidNum(o.customer?.id);
  const email = (o.customer?.email ?? o.email ?? "").toLowerCase() || null;
  const currency = lc(o.totalPriceSet?.shopMoney?.currencyCode) ?? lc(o.currencyCode) ?? "usd";
  const occurred = o.processedAt ?? o.createdAt;
  const cancelled = !!o.cancelledAt;
  const lines = o.lineItems?.nodes ?? [];

  const items = lines.map((l) => {
    const qty = l.quantity ?? 1;
    const removed = Math.max(0, qty - (l.currentQuantity ?? qty));
    const unit = money(l.originalUnitPriceSet);
    return {
      external_id: gidNum(l.id),
      product_external_id: gidNum(l.product?.id),
      title: l.title,
      variant_title: l.variantTitle || null,
      sku: l.sku || null,
      quantity: qty,
      unit_price_cents: unit,
      total_cents: money(l.discountedTotalSet),
      refunded_quantity: removed,
      refunded_cents: removed > 0 ? Math.min(unit * removed, money(l.discountedTotalSet)) : 0,
    };
  });

  const order = {
    external_id: gidNum(o.id),
    order_number: o.name,
    currency,
    total_cents: money(o.totalPriceSet),
    subtotal_cents: money(o.subtotalPriceSet),
    tax_cents: money(o.totalTaxSet),
    shipping_cents: money(o.totalShippingPriceSet),
    discount_cents: money(o.totalDiscountsSet),
    refunded_cents: money(o.totalRefundedSet),
    item_count: o.subtotalLineItemsQuantity ?? items.reduce((n, i) => n + i.quantity, 0),
    financial_status: lc(o.displayFinancialStatus),
    fulfillment_status: lc(o.displayFulfillmentStatus),
    channel: channelOf(o.sourceName),
    is_cancelled: cancelled,
    is_test: !!o.test,
    occurred_at: occurred,
    customer_external_id: customerId,
    metadata: { customer_email: email, items_truncated: !!o.lineItems?.pageInfo?.hasNextPage },
    items,
  };

  const buyer = customerId
    ? { external_id: customerId, name: o.customer.displayName || null, email, created_at: o.customer.createdAt ?? occurred, metadata: {} }
    : null;

  const transactions = [];
  if (!o.test) {
    const status = paymentStatus(o.displayFinancialStatus, cancelled);
    if (!(status === "failed" && order.total_cents === 0)) {
      transactions.push({
        external_id: `order:${order.external_id}`,
        customer_external_id: customerId,
        type: "payment",
        status,
        amount_cents: order.total_cents,
        currency,
        product_name: lines[0]?.title ? (lines.length > 1 ? `${lines[0].title} +${lines.length - 1} more` : lines[0].title) : null,
        description: `Order ${o.name}`,
        occurred_at: occurred,
        metadata: { order: order.external_id, financial_status: lc(o.displayFinancialStatus) },
      });
    }
    for (const r of o.refunds ?? []) {
      const amount = money(r.totalRefundedSet);
      if (amount <= 0) continue;
      transactions.push({
        external_id: `refund:${gidNum(r.id)}`,
        customer_external_id: customerId,
        type: "refund",
        status: "succeeded",
        amount_cents: amount,
        currency,
        product_name: null,
        description: `Refund on order ${o.name}`,
        occurred_at: r.createdAt ?? o.updatedAt ?? occurred,
        metadata: { order: order.external_id },
      });
    }
  }
  return { order, buyer, transactions, activity: transactions.map(activityFor).filter(Boolean) };
}

// ---------------------------------------------------------------- talking to Shopify

const version = (ctx) => ctx.config.shopify.apiVersion;

/** Exchanges whatever the method uses for an Admin API access token. */
async function tokenRequest(ctx, shop, body, { asForm = false } = {}) {
  const res = await request(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json" },
    ...(asForm ? { form: body } : { json: body }),
    fetchImpl: ctx.fetch,
  });
  if (!res.ok || !res.data?.access_token) {
    const why = res.data?.error_description ?? res.data?.error ?? res.data?.errors ?? "";
    throw new ProviderError(`Shopify wouldn't give BLOOM an access token (${res.status}${why ? `: ${String(why).slice(0, 160)}` : ""}).`, res.status);
  }
  return res.data;
}

const expiryOf = (ctx, seconds) => (seconds ? new Date(ctx.now() + Number(seconds) * 1000).toISOString() : null);

/** A valid access token for these credentials, refreshing (and saving the new one) when it is about to expire. */
async function accessToken(ctx, creds, saveCredentials) {
  const expires = creds.expires_at ? Date.parse(creds.expires_at) : null;
  if (!expires || expires - ctx.now() > REFRESH_MARGIN_MS) return creds.access_token;
  let next;
  try {
    if (creds.method === "app") {
      const t = await tokenRequest(ctx, creds.shop, { grant_type: "client_credentials", client_id: creds.client_id, client_secret: creds.client_secret }, { asForm: true });
      next = { ...creds, access_token: t.access_token, expires_at: expiryOf(ctx, t.expires_in) };
    } else if (creds.method === "oauth" && creds.refresh_token) {
      const { clientId, clientSecret } = ctx.config.shopify;
      const t = await tokenRequest(ctx, creds.shop, { client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token", refresh_token: creds.refresh_token });
      next = { ...creds, access_token: t.access_token, refresh_token: t.refresh_token ?? creds.refresh_token, expires_at: expiryOf(ctx, t.expires_in), refresh_expires_at: expiryOf(ctx, t.refresh_token_expires_in) ?? creds.refresh_expires_at };
    } else {
      throw new AuthError("Shopify's access for BLOOM has expired. Reconnect your store.");
    }
  } catch (e) {
    if (e instanceof ProviderError && [400, 401, 403].includes(e.status)) throw new AuthError("Shopify no longer accepts BLOOM's access to this store. Reconnect it.");
    throw e;
  }
  await saveCredentials(next, { expiresAt: next.refresh_expires_at ?? null });
  creds.access_token = next.access_token;
  Object.assign(creds, next);
  return next.access_token;
}

class CostError extends Error {}

/** One GraphQL call. Handles throttling (waits and retries) and tells "too expensive" apart so the caller can ask for less. */
async function gql(ctx, shop, token, query, variables = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await request(`https://${shop}/admin/api/${version(ctx)}/graphql.json`, {
      method: "POST",
      headers: { "x-shopify-access-token": token, accept: "application/json" },
      json: { query, variables },
      retries: 1,
      fetchImpl: ctx.fetch,
    });
    if (res.status === 401) throw new AuthError("Shopify no longer accepts BLOOM's access to this store. Reconnect it.");
    if (res.status === 429) throw new RateLimitError("Shopify is limiting requests for now.", Number(res.headers.get("retry-after")) || 20);
    if (res.status === 402 || res.status === 423) throw new ProviderError("This Shopify store is paused or locked (check its billing in Shopify).", res.status);
    if (res.status === 403) throw new AuthError("Shopify says BLOOM isn't allowed to read this store any more. Reconnect it.");
    if (res.status === 404) throw new ProviderError("Shopify can't find this store. It may have been closed or renamed.", 404);
    if (!res.ok) throw new ProviderError(`Shopify answered ${res.status}.`, res.status);
    const errors = res.data?.errors;
    const codes = Array.isArray(errors) ? errors.map((e) => e.extensions?.code) : [];
    if (codes.includes("THROTTLED")) {
      const status = res.data?.extensions?.cost?.throttleStatus;
      const need = res.data?.extensions?.cost?.requestedQueryCost ?? 100;
      const wait = Math.min(8, Math.max(1, Math.ceil((need - (status?.currentlyAvailable ?? 0)) / (status?.restoreRate ?? 50))));
      if (attempt === 3) throw new RateLimitError("Shopify is limiting requests for now.", wait);
      await sleep(wait * 1000);
      continue;
    }
    if (codes.includes("MAX_COST_EXCEEDED")) throw new CostError();
    if (res.data?.data == null) {
      const msg = Array.isArray(errors) ? errors[0]?.message : String(errors ?? "");
      throw new ProviderError(`Shopify rejected the request${msg ? `: ${String(msg).slice(0, 200)}` : ""}.`, 200);
    }
    // Partial answers (some fields withheld because the app lacks permission for them) still carry data; unknown fields come back null.
    return res.data.data;
  }
  throw new RateLimitError("Shopify is limiting requests for now.", 10);
}

const SHOP_QUERY = `{ shop { id name myshopifyDomain currencyCode ianaTimezone } currentAppInstallation { accessScopes { handle } } }`;

const PRODUCTS_QUERY = `query($first:Int!,$after:String,$query:String){
  products(first:$first, after:$after, query:$query, sortKey:UPDATED_AT){
    pageInfo{hasNextPage endCursor}
    nodes{ id title handle status vendor productType totalInventory createdAt updatedAt
      priceRangeV2{ minVariantPrice{amount currencyCode} maxVariantPrice{amount currencyCode} } }
  }
}`;

const money2 = "{ shopMoney { amount currencyCode } }";
const ORDERS_QUERY = `query($first:Int!,$after:String,$query:String){
  orders(first:$first, after:$after, query:$query, sortKey:UPDATED_AT){
    pageInfo{hasNextPage endCursor}
    nodes{
      id name createdAt processedAt updatedAt cancelledAt test email sourceName currencyCode
      displayFinancialStatus displayFulfillmentStatus subtotalLineItemsQuantity
      customer{ id displayName email createdAt }
      totalPriceSet ${money2}
      subtotalPriceSet ${money2}
      totalTaxSet ${money2}
      totalShippingPriceSet ${money2}
      totalDiscountsSet ${money2}
      totalRefundedSet ${money2}
      refunds(first:5){ id createdAt totalRefundedSet ${money2} }
      lineItems(first:20){
        pageInfo{hasNextPage}
        nodes{ id title variantTitle sku quantity currentQuantity product{id} originalUnitPriceSet ${money2} discountedTotalSet ${money2} }
      }
    }
  }
}`;

async function identify(ctx, shop, token) {
  const data = await gql(ctx, shop, token, SHOP_QUERY);
  if (!data.shop?.id) throw new ConnectError("provider_unreachable", "Shopify didn't return the store's details.");
  const scopes = (data.currentAppInstallation?.accessScopes ?? []).map((s) => s.handle);
  return {
    external_id: gidNum(data.shop.id),
    display_name: data.shop.name || shop,
    settings: {
      shop,
      currency: lc(data.shop.currencyCode),
      timezone: data.shop.ianaTimezone ?? null,
      scopes,
      full_history: scopes.includes("read_all_orders"),
      missing_scopes: SCOPES.filter((s) => !scopes.includes(s)),
    },
  };
}

function checkScopes(info) {
  if (info.settings.missing_scopes.length) {
    throw new ConnectError("missing_permission", `The access BLOOM was given doesn't include ${info.settings.missing_scopes.join(", ")}. Add it to the app and connect again.`);
  }
}

// ---------------------------------------------------------------- connecting

async function connect(ctx, { method, fields }) {
  const shop = normalizeShop(fields?.shop);
  if (!shop) throw new ConnectError("bad_shop", "That isn't a Shopify store address. It looks like your-store.myshopify.com.");
  if (method === "token") {
    const token = String(fields?.access_token ?? "").trim();
    if (!/^shp(at|ca|ua)_[A-Za-z0-9]{16,}$/.test(token)) throw new ConnectError("bad_key", "That doesn't look like a Shopify Admin API access token. It should start with shpat_.");
    const info = await identifyOrExplain(ctx, shop, token);
    return { ...info, credentials: { method: "token", shop, access_token: token } };
  }
  if (method === "app") {
    const clientId = String(fields?.client_id ?? "").trim();
    const clientSecret = String(fields?.client_secret ?? "").trim();
    if (!clientId || !clientSecret) throw new ConnectError("bad_key", "Enter the app's client ID and client secret.");
    let t;
    try {
      t = await tokenRequest(ctx, shop, { grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }, { asForm: true });
    } catch (e) {
      if (e instanceof ProviderError && [400, 401, 403].includes(e.status)) throw new ConnectError("bad_key", "Shopify didn't accept that client ID and secret for this store. Check them, and that the app is installed on the store.");
      throw e;
    }
    const info = await identifyOrExplain(ctx, shop, t.access_token);
    return { ...info, credentials: { method: "app", shop, client_id: clientId, client_secret: clientSecret, access_token: t.access_token, expires_at: expiryOf(ctx, t.expires_in) } };
  }
  throw new ConnectError("bad_method", "That way of connecting isn't available.");
}

async function identifyOrExplain(ctx, shop, token) {
  let info;
  try {
    info = await identify(ctx, shop, token);
  } catch (e) {
    if (e instanceof AuthError) throw new ConnectError("bad_key", "Shopify didn't accept that access for this store. Check the store address and key.");
    throw e;
  }
  checkScopes(info);
  return info;
}

function oauthStart(ctx, { fields, redirectUri, sign }) {
  const { clientId } = ctx.config.shopify;
  const shop = normalizeShop(fields?.shop);
  if (!shop) throw new ConnectError("bad_shop", "That isn't a Shopify store address. It looks like your-store.myshopify.com.");
  const scope = [...SCOPES, ...(ctx.config.shopify.readAllOrders ? ["read_all_orders"] : [])].join(",");
  const url = `https://${shop}/admin/oauth/authorize?${new URLSearchParams({ client_id: clientId, scope, redirect_uri: redirectUri, state: sign({ shop }) })}`;
  return { url };
}

async function oauthFinish(ctx, { query, state }) {
  const { clientId, clientSecret } = ctx.config.shopify;
  if (!verifyShopifyHmac(query, clientSecret)) throw new ConnectError("invalid_state", "Shopify's reply couldn't be verified. Start again.");
  const shop = normalizeShop(query.shop);
  if (!shop || shop !== state.shop) throw new ConnectError("invalid_state", "Shopify's reply was for a different store. Start again.");
  if (!query.code) throw new ConnectError("denied", "Shopify didn't approve the connection.");
  const t = await tokenRequest(ctx, shop, { client_id: clientId, client_secret: clientSecret, code: query.code, expiring: 1 });
  const info = await identifyOrExplain(ctx, shop, t.access_token);
  const refreshExpires = expiryOf(ctx, t.refresh_token_expires_in);
  return {
    ...info,
    expires_at: refreshExpires,
    credentials: { method: "oauth", shop, access_token: t.access_token, refresh_token: t.refresh_token ?? null, expires_at: expiryOf(ctx, t.expires_in), refresh_expires_at: refreshExpires },
  };
}

// ---------------------------------------------------------------- syncing

const STEPS = ["products", "orders"];
const FIRST_PAGE = { products: 40, orders: 5 };

const stamp = (sec) => new Date(sec * 1000).toISOString().replace(/\.\d+Z$/, "Z");

async function sync(ctx, job) {
  const { credentials, cursor, budget, sink, integration, saveCredentials } = job;
  const shop = credentials.shop;
  const nowSec = Math.floor(ctx.now() / 1000);
  const last = integration.last_synced_at ? Math.floor(Date.parse(integration.last_synced_at) / 1000) : null;
  let state = cursor?.done === false && cursor.step ? cursor : { step: STEPS[0], since: last ? last - OVERLAP_SECONDS : nowSec - BACKFILL_DAYS * 86400, after: null, sizes: { ...FIRST_PAGE }, totals: {} };
  const stats = {};
  const bump = (k, n) => {
    stats[k] = (stats[k] ?? 0) + n;
    state.totals[k] = (state.totals[k] ?? 0) + n;
  };

  while (state.step) {
    if (budget.expired(8000)) break;
    const token = await accessToken(ctx, credentials, saveCredentials);
    const size = state.sizes?.[state.step] ?? FIRST_PAGE[state.step];
    const query = `updated_at:>='${stamp(state.since)}'`;
    let data;
    try {
      data = await gql(ctx, shop, token, state.step === "products" ? PRODUCTS_QUERY : ORDERS_QUERY, { first: size, after: state.after, query });
    } catch (e) {
      if (e instanceof CostError && size > 1) {
        state.sizes = { ...state.sizes, [state.step]: Math.max(1, Math.floor(size / 2)) };
        continue;
      }
      throw e;
    }
    const conn = data[state.step];
    if (!conn) throw new ProviderError("Shopify didn't return any " + state.step + ".", 200);
    const nodes = conn.nodes ?? [];

    if (state.step === "products") {
      await sink.commerce("shopify", { products: nodes.map(mapProduct) });
      bump("products", nodes.length);
    } else {
      const mapped = nodes.map(mapOrder);
      await sink.revenue("shopify", {
        customers: mapped.map((m) => m.buyer).filter(Boolean),
        transactions: mapped.flatMap((m) => m.transactions),
        activity: mapped.flatMap((m) => m.activity),
      });
      await sink.commerce("shopify", { orders: mapped.map((m) => m.order) });
      bump("orders", nodes.length);
    }

    if (conn.pageInfo?.hasNextPage && conn.pageInfo.endCursor) {
      state.after = conn.pageInfo.endCursor;
    } else {
      state = { ...state, step: STEPS[STEPS.indexOf(state.step) + 1] ?? null, after: null };
    }
  }
  const done = !state.step;
  return { done, cursor: done ? {} : state, stats, progress: done ? null : { step: state.step, ...state.totals } };
}

export default {
  id: "shopify",
  label: "Shopify",
  intervals: { auto: 15 * 60, manual: 30 },
  methods: [
    {
      id: "oauth",
      kind: "oauth",
      label: "Install BLOOM on your store",
      fields: [{ name: "shop", label: "Store address", type: "text", placeholder: "your-store.myshopify.com", autocomplete: "off" }],
      steps: ["Enter your store's .myshopify.com address.", "Shopify asks you to approve read-only access to orders, customers and products.", "You're sent back to BLOOM."],
      note: "BLOOM only reads. You can remove it any time from Shopify's Apps settings.",
      needs: (c) => [!c.shopify.clientId && "SHOPIFY_CLIENT_ID", !c.shopify.clientSecret && "SHOPIFY_CLIENT_SECRET"].filter(Boolean),
    },
    {
      id: "app",
      kind: "fields",
      label: "Your own Shopify app",
      fields: [
        { name: "shop", label: "Store address", type: "text", placeholder: "your-store.myshopify.com", autocomplete: "off" },
        { name: "client_id", label: "Client ID", type: "text", autocomplete: "off" },
        { name: "client_secret", label: "Client secret", type: "password", autocomplete: "off" },
      ],
      steps: [
        "In Shopify's Dev Dashboard, create an app and give it read access to orders, customers and products.",
        "Install the app on your store, then copy its Client ID and Client secret from the app's Settings.",
        "Paste them here with your store address.",
      ],
      note: "The secret is stored encrypted and never shown again.",
      needs: () => [],
    },
    {
      id: "token",
      kind: "fields",
      label: "Admin API access token",
      fields: [
        { name: "shop", label: "Store address", type: "text", placeholder: "your-store.myshopify.com", autocomplete: "off" },
        { name: "access_token", label: "Admin API access token", type: "password", placeholder: "shpat_…", autocomplete: "off" },
      ],
      steps: [
        "In your Shopify admin, open the custom app that has read access to orders, customers and products.",
        "Copy its Admin API access token (it starts with shpat_).",
        "Paste it here with your store address.",
      ],
      note: "Only stores that already have a custom app can use this. New stores should use their own app instead.",
      needs: () => [],
    },
  ],

  connect,
  oauthStart,
  oauthFinish,
  sync,

  async revoke() {
    // Shopify lets the store owner remove an app from their admin; BLOOM deletes its copy of the token.
  },
};
