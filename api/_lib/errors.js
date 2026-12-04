// The few kinds of failure the integration server tells apart. Everything else is a plain Error (a bug or an outage).

/** Something the caller can be told about, with the HTTP status to send. */
export class HttpError extends Error {
  /** @param {number} status @param {string} code short machine-readable reason @param {string} message shown to the person */
  constructor(status, code, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

/** The provider no longer accepts our credentials (revoked, expired, uninstalled). The person has to reconnect. */
export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuthError";
  }
}

/** The provider asked us to slow down. The sync stops where it is and carries on later. */
export class RateLimitError extends Error {
  /** @param {string} message @param {number} [retryAfterSec] */
  constructor(message, retryAfterSec = 30) {
    super(message);
    this.name = "RateLimitError";
    this.retryAfterSec = retryAfterSec;
  }
}

/** The provider answered, but not with what we need (missing permission, unexpected shape, a 5xx). */
export class ProviderError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

/** A problem while connecting. `reason` is shown to the person on the Integrations page. */
export class ConnectError extends Error {
  /** @param {string} reason one of the keys in the front end's CONNECT_PROBLEMS @param {string} [message] */
  constructor(reason, message) {
    super(message ?? reason);
    this.name = "ConnectError";
    this.reason = reason;
  }
}

/** The server isn't set up (a missing environment variable). `missing` lists the names. */
export class ConfigError extends Error {
  constructor(message, missing = []) {
    super(message);
    this.name = "ConfigError";
    this.missing = missing;
  }
}

/** A database function raised an error (see migrations: OR401/OR403/OR404/OR409/OR422 are ours). */
export class DbError extends Error {
  constructor(status, body) {
    super(body?.message || `Database error ${status}`);
    this.name = "DbError";
    this.status = status;
    this.code = body?.code;
    this.details = body?.details;
  }
}

/** Safe text for a person: no secrets, no stack, bounded length. */
export function publicMessage(e, fallback = "Something went wrong. Try again in a moment.") {
  if (e instanceof HttpError || e instanceof AuthError || e instanceof RateLimitError || e instanceof ProviderError || e instanceof ConnectError || e instanceof ConfigError) {
    return String(e.message).slice(0, 300);
  }
  return fallback;
}
