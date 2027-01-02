const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyOutcome, buildAttempt, redactSecrets, buildRunRecord } = require('../run-record');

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

function baseFacts(overrides) {
  return Object.assign({
    timestamp: '2026-01-01T13:00:00.000Z',
    runId: '123', runAttempt: '1', sha: 'abc1234',
    durationMs: 42000,
    attempts: [],
    threw: false, error: null,
    httpStatus: null,
    itemCount: null, pricedCount: null, matchesCount: null, freshCount: null,
    emailed: false, reloaded: false,
    bodyText: null,
  }, overrides);
}

test('buildRunRecord: a successful run', () => {
  const attempt = buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Amazon.com', itemCount: 12 });
  const record = buildRunRecord(baseFacts({
    attempts: [attempt], httpStatus: 200, itemCount: 12, pricedCount: 10, matchesCount: 3, freshCount: 3,
    emailed: true, reloaded: false, bodyText: 'Your Amazon Wish List',
  }), {});
  assert.equal(record.outcome, 'ok');
  assert.equal(record.items, 12);
  assert.equal(record.priced, 10);
  assert.equal(record.matches, 3);
  assert.equal(record.fresh, 3);
  assert.equal(record.emailed, true);
  assert.equal(record.reloaded, false);
  assert.equal(record.error, null);
  assert.equal(record.body_preview, null);
  assert.equal(record.attempts.length, 1);
});

test('buildRunRecord: a 503 response', () => {
  const attempt = buildAttempt({ threw: false, httpStatus: 503, finalUrl: 'https://amazon.com/x', pageTitle: null, itemCount: null });
  const record = buildRunRecord(baseFacts({
    httpStatus: 503, itemCount: null, bodyText: 'Service Unavailable', attempts: [attempt],
  }), {});
  assert.equal(record.outcome, 'http_error');
  assert.equal(record.error, null);
  assert.equal(record.body_preview, 'Service Unavailable');
});

test('buildRunRecord: zero items found', () => {
  const attempt = buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Amazon.com', itemCount: 0 });
  const record = buildRunRecord(baseFacts({
    httpStatus: 200, itemCount: 0, pricedCount: 0, matchesCount: 0, freshCount: 0,
    bodyText: 'Your Amazon Wish List (empty)', attempts: [attempt],
  }), {});
  assert.equal(record.outcome, 'no_items');
  assert.equal(record.items, 0);
  assert.equal(record.error, null);
  assert.equal(record.body_preview, 'Your Amazon Wish List (empty)');
});

test('buildRunRecord: an exception before the page loads', () => {
  // scrapeWishlist() threw before any fact was collected -- one attempt entry still
  // exists (a scrape was attempted), but every field on it is null.
  const err = new Error('net::ERR_CONNECTION_TIMED_OUT');
  const attempt = buildAttempt({ threw: true, httpStatus: null, finalUrl: null, pageTitle: null, itemCount: null });
  const record = buildRunRecord(baseFacts({ threw: true, error: err, attempts: [attempt] }), {});
  assert.equal(record.outcome, 'exception');
  assert.deepEqual(record.error, { name: 'Error', code: null, message: 'net::ERR_CONNECTION_TIMED_OUT' });
  assert.equal(record.body_preview, null);
  assert.deepEqual(record.attempts, [{ outcome: 'exception', http_status: null, final_url: null, page_title: null, items: null }]);
  assert.equal(record.items, null);
});

test('buildRunRecord: an exception while sending email overrides a successful scrape attempt', () => {
  const attempt = buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Amazon.com', itemCount: 5 });
  const err = new Error('SMTP connection refused');
  err.code = 'ECONNREFUSED';
  const record = buildRunRecord(baseFacts({
    attempts: [attempt], httpStatus: 200, itemCount: 5, pricedCount: 5, matchesCount: 2, freshCount: 2,
    emailed: false, reloaded: false, threw: true, error: err, bodyText: 'Your Amazon Wish List',
  }), {});
  assert.equal(record.outcome, 'exception');
  assert.equal(record.attempts[0].outcome, 'ok');
  assert.deepEqual(record.error, { name: 'Error', code: 'ECONNREFUSED', message: 'SMTP connection refused' });
  assert.equal(record.emailed, false);
  assert.equal(record.matches, 2);
});

test('buildRunRecord redacts secrets found anywhere in the assembled record', () => {
  const err = new Error('auth failed for user bot@example.com on smtp.example.com');
  const record = buildRunRecord(baseFacts({ threw: true, error: err, attempts: [] }), { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'bot@example.com' });
  assert.doesNotMatch(record.error.message, /smtp\.example\.com|bot@example\.com/);
});

test('redactSecrets hides a whole address when another secret is part of it', () => {
  const env = { SMTP_HOST: 'mail.test', SMTP_USER: 'someone-at-mail.test' };
  assert.equal(redactSecrets('login someone-at-mail.test via mail.test', env), 'login [redacted] via [redacted]');
});
