const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAuthor, resolveImageUrl } = require('../check-wishlist');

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

test('resolveImageUrl accepts a real https cover URL unchanged', () => {
  const url = 'https://m.media-amazon.com/images/I/51-oOb7IldL._SS135_.jpg';
  assert.equal(resolveImageUrl(url), url);
});

test('resolveImageUrl rejects the Amazon placeholder image', () => {
  assert.equal(
    resolveImageUrl('https://m.media-amazon.com/images/G/01/wishlist/placeholder._CB544627345_.png'),
    null
  );
});

test('resolveImageUrl rejects a non-https URL', () => {
  assert.equal(resolveImageUrl('http://m.media-amazon.com/images/I/51-oOb7IldL._SS135_.jpg'), null);
});

test('resolveImageUrl rejects a protocol-relative URL', () => {
  assert.equal(resolveImageUrl('//m.media-amazon.com/images/I/51-oOb7IldL._SS135_.jpg'), null);
});

test('resolveImageUrl returns null for null/empty input', () => {
  assert.equal(resolveImageUrl(null), null);
  assert.equal(resolveImageUrl(''), null);
});
