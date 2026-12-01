// src/util/errors.js
// Small shared error helpers.

export class UserError extends Error {
  constructor(message, { code = 'user_error', status = 400 } = {}) {
    super(message);
    this.name = 'UserError';
    this.code = code;
    this.status = status;
  }
}

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Wrap an async fn so a failure never crashes a long-running check. */
export async function attempt(fn, fallback) {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}
