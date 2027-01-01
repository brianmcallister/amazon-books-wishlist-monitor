const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAuthor } = require('../check-wishlist');

test('parseAuthor strips the leading "by " and trailing format parenthetical', () => {
  assert.equal(parseAuthor('by Michael Codella, Bruce Bennett (Kindle Edition)'), 'Michael Codella, Bruce Bennett');
});

test('parseAuthor keeps a single author as written', () => {
  assert.equal(parseAuthor('by Allan Weisbecker (Kindle Edition)'), 'Allan Weisbecker');
});

test('parseAuthor trims surrounding whitespace/newlines from the raw byline', () => {
  assert.equal(parseAuthor('\n        by Randall Munroe (Hardcover)\n    '), 'Randall Munroe');
});

test('parseAuthor handles a byline with no trailing parenthetical', () => {
  assert.equal(parseAuthor('by Randall Munroe'), 'Randall Munroe');
});

test('parseAuthor returns null for null/empty input', () => {
  assert.equal(parseAuthor(null), null);
  assert.equal(parseAuthor(''), null);
});
