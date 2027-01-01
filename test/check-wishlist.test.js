const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAuthor, resolveImageUrl, mergeItems } = require('../check-wishlist');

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

test('mergeItems fills in price after image/byline were already found', () => {
  const map = new Map();
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: null, imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' }]);
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: null, imageAlt: null, bylineText: null }]);
  assert.deepEqual(map.get('1'), { id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' });
});

test('mergeItems fills in image/byline after price was already found', () => {
  const map = new Map();
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: null, imageAlt: null, bylineText: null }]);
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: null, imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' }]);
  assert.deepEqual(map.get('1'), { id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' });
});

test('mergeItems does not let a priceless pass blank out an already-found price', () => {
  const map = new Map();
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: null, imageAlt: null, bylineText: null }]);
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: null, imageSrc: null, imageAlt: null, bylineText: null }]);
  assert.equal(map.get('1').priceText, '$5.00');
});

test('mergeItems replaces a placeholder image with the real cover from a later pass', () => {
  const placeholder = 'https://m.media-amazon.com/images/G/01/wishlist/placeholder._CB544627345_.png';
  const cover = 'https://m.media-amazon.com/images/I/51-oOb7IldL._SS135_.jpg';
  const item = { id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageAlt: 'T', bylineText: 'by A' };
  const map = new Map();
  mergeItems(map, [{ ...item, imageSrc: placeholder }]);
  mergeItems(map, [{ ...item, imageSrc: cover }]);
  assert.equal(map.get('1').imageSrc, cover);
  mergeItems(map, [{ ...item, imageSrc: placeholder }]);
  assert.equal(map.get('1').imageSrc, cover);
});
