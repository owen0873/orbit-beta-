// Barclays: account balances and transactions.
//
// Barclays has no public API of its own. BLOOM reads it through Enable Banking, a licensed open-banking provider, using
// UK open-banking rules: the owner approves read-only access in Barclays' own app or website (strong customer
// authentication), for up to 180 days, after which they approve again. BLOOM never sees bank logins.
//
// UK rules also limit how often a bank answers without the customer present (about four times a day), so BLOOM syncs this
// connection at most every six hours, and fetches the whole history immediately after the customer approves, while
// the bank still allows it.

import { createHash } from "node:crypto";
import { signJwtRs256 } from "../_lib/crypto.js";
import { AuthError, ConfigError, ConnectError, ProviderError, RateLimitError } from "../_lib/errors.js";
import { errorText, request } from "../_lib/http.js";
import { decimalToCents } from "../_lib/money.js";
import { dayString } from "../_lib/util.js";

const DAY = 86400000;
const BACKFILL_DAYS = [730, 365, 90, 30]; // tried in turn: banks refuse ranges they no longer allow
const OVERLAP_DAYS = 7;
const MAX_CONSENT_DAYS = 180;

// ---------------------------------------------------------------- mapping (pure, unit-tested)

const sha = (s) => createHash("sha256").update(s).digest("hex");
const cents = (amount) => decimalToCents(amount?.amount ?? amount);

/** Closing booked balance if the bank gives one, else interim booked; "available" is the expected/interim-available one. */
export function pickBalances(list) {
  const by = Object.fromEntries((list ?? []).map((b) => [String(b.balance_type), b]));
  const booked = by.CLBD ?? by.ITBD ?? by.OPBD ?? (list ?? [])[0];
  const avail = by.ITAV ?? by.XPCD ?? by.CLAV ?? by.OPAV;
  return {
    balance_cents: booked ? cents(booked.balance_amount) : null,
    balance_type: booked ? String(booked.balance_type).toLowerCase() : null,
    balance_at: booked?.reference_date ? `${booked.reference_date.slice(0, 10)}T00:00:00Z` : booked?.last_change_date_time ?? null,
    available_cents: avail ? cents(avail.balance_amount) : null,
  };
}

const ACCOUNT_TYPES = { CACC: "current", SVGS: "savings", CARD: "card", LOAN: "loan", TRAN: "current", CASH: "current" };

export function accountKey(a) {
  return String(a.identification_hash ?? a.uid);
}

export function mapAccount(a, balances) {
  const iban = a.account_id?.iban ?? a.account_id?.other?.identification ?? "";
  const sortCode = a.account_id?.other?.scheme_name === "SORT_CODE_ACCOUNT_NUMBER" ? a.account_id.other.identification : "";
  const digits = String(iban || sortCode).replace(/\s+/g, "");
  return {
    external_id: accountKey(a),
    institution: "Barclays",
    name: a.name ?? a.product ?? null,
    account_type: ACCOUNT_TYPES[a.cash_account_type] ?? (a.cash_account_type ? String(a.cash_account_type).toLowerCase() : null),
    mask: digits ? digits.slice(-4) : null,
    currency: String(a.currency ?? "GBP").toLowerCase(),
    ...pickBalances(balances),
  };
}

/** A booked transaction -> a row. Money out is negative. Banks that give no reference get a stable one made from the row's contents. */
export function mapTransaction(t, accountExternalId, seen = new Map()) {
  const amount = cents(t.transaction_amount);
  const signed = t.credit_debit_indicator === "DBIT" ? -Math.abs(amount) : Math.abs(amount);
  const date = String(t.booking_date ?? t.value_date ?? t.transaction_date ?? "").slice(0, 10);
  const remittance = Array.isArray(t.remittance_information) ? t.remittance_information.join(" ").replace(/\s+/g, " ").trim() : "";
  const counterparty = (t.credit_debit_indicator === "DBIT" ? t.creditor?.name : t.debtor?.name) ?? t.creditor?.name ?? t.debtor?.name ?? null;
  let id = t.entry_reference || t.transaction_id;
  if (!id) {
    const base = `${accountExternalId}|${date}|${signed}|${remittance}|${counterparty ?? ""}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    id = `h:${sha(`${base}|${n}`).slice(0, 24)}`;
  }
  return {
    account_external_id: accountExternalId,
    external_id: String(id),
    amount_cents: signed,
    currency: String(t.transaction_amount?.currency ?? "GBP").toLowerCase(),
    booked_at: date,
    value_date: t.value_date ? String(t.value_date).slice(0, 10) : null,
    description: remittance || t.note || counterparty || null,
    counterparty,
    reference: t.reference_number ?? null,
    balance_after_cents: t.balance_after_transaction ? cents(t.balance_after_transaction) : null,
  };
}

// ---------------------------------------------------------------- talking to Enable Banking

const base = (ctx) => ctx.config.enableBanking.apiBase;

function jwt(ctx) {
  const { appId, privateKey } = ctx.config.enableBanking;
  if (!appId || !privateKey) throw new ConfigError("Open banking isn't set up on this BLOOM server.", ["ENABLEBANKING_APP_ID", "ENABLEBANKING_PRIVATE_KEY"]);
  const iat = Math.floor(ctx.now() / 1000);
  try {
    return signJwtRs256({ header: { kid: appId }, payload: { iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp: iat + 3600 }, privateKeyPem: privateKey });
  } catch {
    throw new ConfigError("ENABLEBANKING_PRIVATE_KEY isn't a valid private key.", ["ENABLEBANKING_PRIVATE_KEY"]);
  }
}

const eb = (ctx, path, { method = "GET", json, query } = {}) =>
  request(`${base(ctx)}${path}${query ? `?${new URLSearchParams(query)}` : ""}`, {
    method,
    json,
    headers: { authorization: `Bearer ${jwt(ctx)}`, accept: "application/json" },
    fetchImpl: ctx.fetch,
    timeoutMs: 20000,
    retries: method === "GET" ? 1 : 0,
  });

function failure(res, what) {
  const code = String(res.data?.error ?? res.data?.code ?? "");
  const why = errorText(res);
  if (res.status === 429 || /RATE_LIMIT/i.test(code)) return new RateLimitError("Barclays limits how often it answers. BLOOM will try again later.", 3600);
  if ([401, 403].includes(res.status) || /SESSION|CLOSED|EXPIRED|REVOKED|UNAUTHORIZED/i.test(code) || /expired|revoked|closed/i.test(why)) {
    return new AuthError("Barclays' permission for BLOOM has ended. Connect Barclays again to keep your accounts up to date.");
  }
  return new ProviderError(`Open banking answered ${res.status} (${what})${why ? `: ${why}` : ""}`, res.status);
}

async function findBarclays(ctx, psuType) {
  const res = await eb(ctx, "/aspsps", { query: { country: "GB" } });
  if (!res.ok) throw failure(res, "bank list");
  const list = (res.data?.aspsps ?? []).filter((a) => /^barclays\b/i.test(a.name) && !/barclaycard/i.test(a.name));
  const match = list.find((a) => (a.psu_types ?? []).includes(psuType)) ?? (psuType === "personal" ? list[0] : undefined);
  if (!match) throw new ConnectError("bank_unavailable", `Barclays isn't available for ${psuType} accounts through BLOOM's open-banking provider.`);
  return match;
}

// ---------------------------------------------------------------- connecting

async function oauthStart(ctx, { fields, redirectUri, sign }) {
  const psuType = fields?.account_type === "business" ? "business" : "personal";
  const aspsp = await findBarclays(ctx, psuType);
  const days = Math.min(MAX_CONSENT_DAYS, Math.floor((aspsp.maximum_consent_validity ?? MAX_CONSENT_DAYS * 86400) / 86400));
  const res = await eb(ctx, "/auth", {
    method: "POST",
    json: {
      access: { valid_until: new Date(ctx.now() + (days - 1) * DAY).toISOString() },
      aspsp: { name: aspsp.name, country: "GB" },
      state: sign({ psu: psuType }),
      redirect_url: redirectUri,
      psu_type: psuType,
    },
  });
  if (!res.ok || !res.data?.url) throw failure(res, "starting authorisation");
  return { url: res.data.url };
}

async function oauthFinish(ctx, { query, state }) {
  if (query.error) throw new ConnectError("denied", "Barclays didn't approve the connection.");
  if (!query.code) throw new ConnectError("denied", "Barclays didn't send back an approval. Try again.");
  const res = await eb(ctx, "/sessions", { method: "POST", json: { code: query.code } });
  if (!res.ok) throw failure(res, "creating the session");
  const session = res.data;
  const accounts = (session.accounts ?? []).filter((a) => a.uid);
  if (!session.session_id || accounts.length === 0) throw new ConnectError("no_accounts", "Barclays didn't share any accounts. Connect again and select the accounts to share.");
  const keys = accounts.map(accountKey).sort();
  const validUntil = session.access?.valid_until ?? new Date(ctx.now() + (MAX_CONSENT_DAYS - 1) * DAY).toISOString();
  return {
    external_id: `eb:${sha(keys.join(",")).slice(0, 24)}`,
    display_name: `Barclays ${state?.psu === "business" ? "Business" : "Personal"}`,
    expires_at: validUntil,
    settings: { psu_type: state?.psu ?? "personal", accounts: accounts.length },
    credentials: {
      session_id: session.session_id,
      valid_until: validUntil,
      accounts: accounts.map((a) => ({ uid: a.uid, key: accountKey(a), currency: a.currency ?? "GBP" })),
    },
    sync_now: true,
  };
}

// ---------------------------------------------------------------- syncing

async function balancesOf(ctx, uid) {
  const res = await eb(ctx, `/accounts/${uid}/balances`);
  if (!res.ok) throw failure(res, "balances");
  return res.data?.balances ?? [];
}

async function accountDetails(ctx, uid) {
  const res = await eb(ctx, `/accounts/${uid}/details`);
  return res.ok ? res.data ?? {} : {};
}

/** All booked transactions from `from` (YYYY-MM-DD), following the bank's paging; null if the bank refuses that date range. */
async function transactionsSince(ctx, uid, from, { deadline }) {
  const out = [];
  let key;
  for (let page = 0; page < 40; page++) {
    const res = await eb(ctx, `/accounts/${uid}/transactions`, { query: { date_from: from, date_to: dayString(ctx.now()), transaction_status: "BOOK", ...(key ? { continuation_key: key } : {}) } });
    if (!res.ok) {
      if ([400, 422].includes(res.status) && page === 0) return null;
      throw failure(res, "transactions");
    }
    out.push(...(res.data?.transactions ?? []));
    key = res.data?.continuation_key;
    if (!key || (deadline && ctx.now() > deadline)) break;
  }
  return out;
}

async function sync(ctx, job) {
  const { credentials, sink, integration, budget } = job;
  if (credentials.valid_until && Date.parse(credentials.valid_until) < ctx.now()) throw new AuthError("Your Barclays approval has expired. Connect Barclays again to keep your accounts up to date.");
  const last = integration.last_synced_at ? Date.parse(dayString(Date.parse(integration.last_synced_at))) : null;
  const deadline = ctx.now() + Math.max(5000, budget.left() - 6000);
  const accounts = [];
  const transactions = [];
  const stats = { accounts: 0, transactions: 0 };

  for (const acc of credentials.accounts ?? []) {
    // Names and numbers don't change, so they are read once (the first import); later syncs only ask for balances and transactions.
    const [balances, details] = await Promise.all([balancesOf(ctx, acc.uid), last ? {} : accountDetails(ctx, acc.uid)]);
    const mapped = mapAccount({ ...details, uid: acc.uid, identification_hash: acc.key === acc.uid ? undefined : acc.key, currency: details.currency ?? acc.currency }, balances);
    if (!last && !mapped.name) mapped.name = "Account";
    accounts.push(mapped);

    let rows = null;
    if (last) {
      rows = await transactionsSince(ctx, acc.uid, dayString(last - OVERLAP_DAYS * DAY), { deadline });
    } else {
      for (const days of BACKFILL_DAYS) {
        rows = await transactionsSince(ctx, acc.uid, dayString(ctx.now() - days * DAY), { deadline });
        if (rows) break;
      }
    }
    const seen = new Map();
    for (const t of rows ?? []) {
      const row = mapTransaction(t, mapped.external_id, seen);
      if (row.booked_at) transactions.push(row);
    }
  }
  await sink.bank({ accounts, transactions });
  stats.accounts = accounts.length;
  stats.transactions = transactions.length;
  return { done: true, cursor: {}, stats, settings: { accounts: accounts.length } };
}

export default {
  id: "barclays",
  label: "Barclays",
  intervals: { auto: 6 * 3600, manual: 3600 },
  syncOnConnect: true,
  methods: [
    {
      id: "openbanking",
      kind: "oauth",
      label: "Connect through open banking",
      fields: [{ name: "account_type", label: "Account type", type: "select", options: [{ value: "personal", label: "Personal" }, { value: "business", label: "Business" }] }],
      steps: [
        "Choose whether this is a personal or a business Barclays account.",
        "You're taken to Barclays to approve read-only access. BLOOM never sees your bank login.",
        "Pick the accounts to share. BLOOM imports your balances and transactions straight away.",
      ],
      note: "BLOOM can't move money. Barclays asks you to approve again every 180 days at most.",
      needs: (c) => [!c.enableBanking.appId && "ENABLEBANKING_APP_ID", !c.enableBanking.privateKey && "ENABLEBANKING_PRIVATE_KEY"].filter(Boolean),
    },
  ],

  oauthStart,
  oauthFinish,
  sync,

  async revoke(ctx, { credentials }) {
    if (!credentials?.session_id) return;
    await eb(ctx, `/sessions/${credentials.session_id}`, { method: "DELETE" });
  },
};
