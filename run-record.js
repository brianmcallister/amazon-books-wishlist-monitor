'use strict';

const SECRET_ENV_KEYS = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_TO', 'EMAIL_FROM'];

function classifyOutcome({ threw, httpStatus, itemCount }) {
  if (threw) return 'exception';
  if (httpStatus === null || httpStatus === undefined || httpStatus < 200 || httpStatus >= 300) return 'http_error';
  if (itemCount === 0) return 'no_items';
  return 'ok';
}

function buildAttempt({ threw, httpStatus, finalUrl, pageTitle, itemCount }) {
  return {
    outcome: classifyOutcome({ threw, httpStatus, itemCount }),
    http_status: httpStatus ?? null,
    final_url: finalUrl ?? null,
    page_title: pageTitle ?? null,
    items: itemCount ?? null,
  };
}

function redactSecrets(value, env) {
  if (typeof value === 'string') {
    // Longest first: a host redacted before an address that contains it would leave
    // the rest of the address readable.
    return SECRET_ENV_KEYS.map((key) => env[key])
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .reduce((acc, secret) => acc.split(secret).join('[redacted]'), value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, env));
  }
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, v] of Object.entries(value)) {
      result[key] = redactSecrets(v, env);
    }
    return result;
  }
  return value;
}

function buildErrorDetails(err) {
  if (!err) return null;
  return {
    name: err.name ?? null,
    code: err.code ?? null,
    message: err.message ?? null,
  };
}

function buildBodyPreview(bodyText) {
  return typeof bodyText === 'string' ? bodyText.slice(0, 500) : null;
}

function buildRunRecord(facts, env) {
  const {
    timestamp, runId, runAttempt, sha, durationMs,
    attempts, threw, error, httpStatus, itemCount,
    pricedCount, matchesCount, freshCount, emailed, reloaded, bodyText,
  } = facts;

  const outcome = classifyOutcome({ threw, httpStatus, itemCount });

  const record = {
    timestamp,
    run_id: runId ?? null,
    run_attempt: runAttempt ?? null,
    sha: sha ?? null,
    duration_ms: durationMs ?? null,
    outcome,
    attempts: attempts ?? [],
    items: itemCount ?? null,
    priced: pricedCount ?? null,
    matches: matchesCount ?? null,
    fresh: freshCount ?? null,
    emailed: emailed ?? null,
    reloaded: reloaded ?? null,
    error: outcome === 'ok' ? null : buildErrorDetails(error),
    body_preview: outcome === 'ok' ? null : buildBodyPreview(bodyText),
  };

  return redactSecrets(record, env);
}

module.exports = { classifyOutcome, buildAttempt, redactSecrets, buildRunRecord };
