const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyOutcome, buildAttempt, redactSecrets } = require('../run-record');

test('classifyOutcome returns exception when threw is true, regardless of other facts', () => {
  assert.equal(classifyOutcome({ threw: true, httpStatus: 200, itemCount: 5 }), 'exception');
});

test('classifyOutcome returns http_error for a non-2xx status', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: 503, itemCount: null }), 'http_error');
});

test('classifyOutcome returns http_error when no response was ever obtained', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: null, itemCount: null }), 'http_error');
});

test('classifyOutcome returns no_items for a 2xx response with zero items', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: 200, itemCount: 0 }), 'no_items');
});

test('classifyOutcome returns ok otherwise', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: 200, itemCount: 12 }), 'ok');
});

test('buildAttempt wires fields and derives outcome', () => {
  const attempt = buildAttempt({
    threw: false,
    httpStatus: 200,
    finalUrl: 'https://www.amazon.com/hz/wishlist/ls/ABC',
    pageTitle: 'Amazon.com',
    itemCount: 9,
  });
  assert.deepEqual(attempt, {
    outcome: 'ok',
    http_status: 200,
    final_url: 'https://www.amazon.com/hz/wishlist/ls/ABC',
    page_title: 'Amazon.com',
    items: 9,
  });
});

test('buildAttempt nulls out unreached fields for a throw with nothing collected yet', () => {
  const attempt = buildAttempt({ threw: true, httpStatus: null, finalUrl: null, pageTitle: null, itemCount: null });
  assert.deepEqual(attempt, { outcome: 'exception', http_status: null, final_url: null, page_title: null, items: null });
});

test('buildAttempt reflects an exception that happened after facts were already collected', () => {
  // e.g. the reload itself failed -- the first pass's status/url/title are known, but the attempt still threw.
  const attempt = buildAttempt({ threw: true, httpStatus: 200, finalUrl: 'https://www.amazon.com/x', pageTitle: 'Amazon.com', itemCount: null });
  assert.equal(attempt.outcome, 'exception');
  assert.equal(attempt.http_status, 200);
  assert.equal(attempt.final_url, 'https://www.amazon.com/x');
  assert.equal(attempt.page_title, 'Amazon.com');
});

test('redactSecrets replaces every listed secret value wherever it appears', () => {
  const record = {
    error: { name: 'Error', code: 'ECONNREFUSED', message: 'connect to smtp.example.com as bot@example.com failed' },
    body_preview: 'Login with bot@example.com / hunter2 to continue. Contact owner@example.com. Send from no-reply@example.com.',
  };
  const env = {
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'bot@example.com',
    SMTP_PASS: 'hunter2',
    EMAIL_TO: 'owner@example.com',
    EMAIL_FROM: 'no-reply@example.com',
  };
  const redacted = redactSecrets(record, env);
  const text = JSON.stringify(redacted);
  for (const value of Object.values(env)) {
    assert.ok(!text.includes(value), `expected ${value} to be redacted`);
  }
  assert.match(redacted.error.message, /connect to \[redacted\] as \[redacted\] failed/);
});

test('redactSecrets leaves text untouched when secrets are undefined, null or empty', () => {
  const record = { body_preview: 'nothing secret here' };
  const redacted = redactSecrets(record, { SMTP_HOST: undefined, SMTP_USER: '', SMTP_PASS: null, EMAIL_TO: undefined, EMAIL_FROM: undefined });
  assert.deepEqual(redacted, record);
});

test('redactSecrets does not mutate the record it was given', () => {
  const record = { body_preview: 'contains secret-value here' };
  redactSecrets(record, { SMTP_HOST: 'secret-value' });
  assert.equal(record.body_preview, 'contains secret-value here');
});
