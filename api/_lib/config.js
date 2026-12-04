// Everything the server reads from the environment, in one place. Nothing here is ever sent to the browser.

const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());
const int = (v, d) => {
  const n = Number.parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};

/**
 * Private keys are awkward in environment variables. Accept a normal PEM, a PEM whose line breaks were written as "\n",
 * or the whole PEM base64-encoded.
 * @param {string | undefined} raw
 */
export function normalizePem(raw) {
  const v = clean(raw);
  if (!v) return undefined;
  let pem = v.replace(/\\n/g, "\n");
  if (!pem.includes("-----BEGIN")) {
    try {
      const decoded = Buffer.from(pem, "base64").toString("utf8");
      if (decoded.includes("-----BEGIN")) pem = decoded;
    } catch { /* leave as is */ }
  }
  return pem.trim() + "\n";
}

/** @param {Record<string, string | undefined>} [env] */
export function loadConfig(env = process.env) {
  const prodHost = clean(env.VERCEL_PROJECT_PRODUCTION_URL);
  return {
    supabaseUrl: (clean(env.SUPABASE_URL) ?? clean(env.VITE_SUPABASE_URL))?.replace(/\/+$/, ""),
    anonKey: clean(env.SUPABASE_ANON_KEY) ?? clean(env.VITE_SUPABASE_ANON_KEY),
    serviceKey: clean(env.SUPABASE_SERVICE_ROLE_KEY),
    encryptionKey: clean(env.BLOOM_ENCRYPTION_KEY),
    cronSecret: clean(env.CRON_SECRET),
    appUrl: clean(env.APP_URL)?.replace(/\/+$/, "") ?? (prodHost ? `https://${prodHost}` : undefined),
    shopify: {
      clientId: clean(env.SHOPIFY_CLIENT_ID),
      clientSecret: clean(env.SHOPIFY_CLIENT_SECRET),
      apiVersion: clean(env.SHOPIFY_API_VERSION) ?? "2026-04",
      readAllOrders: truthy(env.SHOPIFY_READ_ALL_ORDERS),
    },
    github: {
      appId: clean(env.GITHUB_APP_ID),
      slug: clean(env.GITHUB_APP_SLUG),
      privateKey: normalizePem(env.GITHUB_APP_PRIVATE_KEY),
      clientId: clean(env.GITHUB_CLIENT_ID),
      clientSecret: clean(env.GITHUB_CLIENT_SECRET),
      webhookSecret: clean(env.GITHUB_WEBHOOK_SECRET),
      maxRepos: int(env.GITHUB_MAX_REPOS, 30),
    },
    google: { clientId: clean(env.GOOGLE_CLIENT_ID), clientSecret: clean(env.GOOGLE_CLIENT_SECRET) },
    enableBanking: {
      appId: clean(env.ENABLEBANKING_APP_ID),
      privateKey: normalizePem(env.ENABLEBANKING_PRIVATE_KEY),
      apiBase: (clean(env.ENABLEBANKING_API_URL) ?? "https://api.enablebanking.com").replace(/\/+$/, ""),
    },
  };
}

/** The settings every connection needs, whichever provider. Returns the names that are missing. */
export function missingCore(config) {
  const missing = [];
  if (!config.supabaseUrl) missing.push("SUPABASE_URL (or VITE_SUPABASE_URL)");
  if (!config.anonKey) missing.push("VITE_SUPABASE_ANON_KEY");
  if (!config.serviceKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (!config.encryptionKey) missing.push("BLOOM_ENCRYPTION_KEY");
  return missing;
}
