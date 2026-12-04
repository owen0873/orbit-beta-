// Encryption for stored credentials and signing for OAuth "state". Both keys are derived from one master secret,
// BLOOM_ENCRYPTION_KEY (32 random bytes, base64 or hex), so there is only one thing to set and one thing to protect.

import { createCipheriv, createDecipheriv, createHash, createHmac, createSign, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { ConfigError } from "./errors.js";

export const b64u = (buf) => Buffer.from(buf).toString("base64url");
export const fromB64u = (s) => Buffer.from(String(s), "base64url");
export const sha256hex = (s) => createHash("sha256").update(s).digest("hex");

/** Constant-time string comparison (false when the lengths differ). */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function parseMasterKey(raw) {
  if (!raw) throw new ConfigError("BLOOM_ENCRYPTION_KEY is not set.", ["BLOOM_ENCRYPTION_KEY"]);
  const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (buf.length < 32) throw new ConfigError("BLOOM_ENCRYPTION_KEY must be 32 random bytes (for example: openssl rand -base64 32).", ["BLOOM_ENCRYPTION_KEY"]);
  return buf;
}

const derive = (master, label) => Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), `bloom/${label}/v1`, 32));

/** @param {string | undefined} rawKey */
export function createVault(rawKey) {
  const master = parseMasterKey(rawKey);
  const encKey = derive(master, "encrypt");
  const sigKey = derive(master, "state");

  /** AES-256-GCM. `aad` ties the ciphertext to a row (an integration id), so it can't be moved to another one. */
  function encrypt(plain, aad = "") {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", encKey, iv);
    if (aad) c.setAAD(Buffer.from(String(aad)));
    const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
    return `v1.${b64u(Buffer.concat([iv, ct, c.getAuthTag()]))}`;
  }

  function decrypt(token, aad = "") {
    if (typeof token !== "string" || !token.startsWith("v1.")) throw new Error("Unrecognised credential format.");
    const raw = fromB64u(token.slice(3));
    if (raw.length < 12 + 16) throw new Error("Credential is too short.");
    const d = createDecipheriv("aes-256-gcm", encKey, raw.subarray(0, 12));
    if (aad) d.setAAD(Buffer.from(String(aad)));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8");
  }

  const sign = (data) => b64u(createHmac("sha256", sigKey).update(data).digest());

  return {
    encrypt,
    decrypt,
    encryptJson: (obj, aad) => encrypt(JSON.stringify(obj), aad),
    decryptJson: (token, aad) => JSON.parse(decrypt(token, aad)),

    /** A tamper-proof, expiring token to carry through a provider's redirect: payload.sig */
    signState(payload, ttlSec = 600, now = Date.now()) {
      const body = b64u(JSON.stringify({ ...payload, exp: Math.floor(now / 1000) + ttlSec }));
      return `${body}.${sign(body)}`;
    },
    /** The payload, or null if the token was altered, malformed or has expired. */
    verifyState(token, now = Date.now()) {
      if (typeof token !== "string" || token.length > 2000) return null;
      const [body, sig, extra] = token.split(".");
      if (!body || !sig || extra !== undefined || !safeEqual(sig, sign(body))) return null;
      try {
        const p = JSON.parse(fromB64u(body).toString("utf8"));
        return p && typeof p === "object" && typeof p.exp === "number" && p.exp * 1000 >= now ? p : null;
      } catch {
        return null;
      }
    },
  };
}

/** RS256 JSON Web Token, as GitHub Apps and Enable Banking require. */
export function signJwtRs256({ header, payload, privateKeyPem }) {
  const data = `${b64u(JSON.stringify({ alg: "RS256", typ: "JWT", ...header }))}.${b64u(JSON.stringify(payload))}`;
  const sig = createSign("RSA-SHA256").update(data).sign(privateKeyPem);
  return `${data}.${b64u(sig)}`;
}

/** HMAC-SHA256 hex digest, for provider webhooks and Shopify callbacks. */
export const hmacHex = (secret, data) => createHmac("sha256", secret).update(data).digest("hex");
