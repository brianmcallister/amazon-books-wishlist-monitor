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
    return SECRET_ENV_KEYS.reduce((acc, key) => {
      const secret = env[key];
      return secret ? acc.split(secret).join('[redacted]') : acc;
    }, value);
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

module.exports = { classifyOutcome, buildAttempt, redactSecrets };
