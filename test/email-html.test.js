const test = require('node:test');
const assert = require('node:assert/strict');
const { escapeHtml, buildEmailHtml } = require('../email-html');

test('escapeHtml escapes &, <, >, ", and \'', () => {
  assert.equal(escapeHtml(`& < > " '`), '&amp; &lt; &gt; &quot; &#39;');
});

test('buildEmailHtml singular heading for exactly one book', () => {
  const html = buildEmailHtml({
    matches: [{ title: 'One Book', price: 4.5, url: 'https://amazon.com/dp/X', image: 'https://img/one.jpg', author: 'A. Author' }],
    totalScanned: 10,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.match(html, /1 book on your wishlist is under \$5/);
});

test('buildEmailHtml plural heading and price-ascending row order for an odd number of books', () => {
  const html = buildEmailHtml({
    matches: [
      { title: 'Pricier', price: 4.99, url: 'https://amazon.com/dp/A', image: 'https://img/a.jpg', author: 'Auth A' },
      { title: 'Cheapest', price: 1.0, url: 'https://amazon.com/dp/B', image: 'https://img/b.jpg', author: 'Auth B' },
      { title: 'Middle', price: 3.0, url: 'https://amazon.com/dp/C', image: 'https://img/c.jpg', author: 'Auth C' },
    ],
    totalScanned: 20,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.match(html, /3 books on your wishlist are under \$5/);
  const [cheapestIdx, middleIdx, pricierIdx] = ['Cheapest', 'Middle', 'Pricier'].map((t) => html.indexOf(t));
  assert.ok(cheapestIdx < middleIdx && middleIdx < pricierIdx, 'expected rows sorted lowest price first');
});

test('buildEmailHtml renders one row per book for four or more books', () => {
  const matches = ['A', 'B', 'C', 'D'].map((title, i) => ({
    title,
    price: i + 1,
    url: `https://amazon.com/dp/${title}`,
    image: `https://img/${title}.jpg`,
    author: `Author ${title}`,
  }));
  const html = buildEmailHtml({ matches, totalScanned: 30, wishlistUrl: 'https://amazon.com/wishlist', priceThreshold: 5 });
  assert.match(html, /4 books on your wishlist are under \$5/);
  for (const title of ['A', 'B', 'C', 'D']) {
    assert.match(html, new RegExp(title));
  }
});

test('buildEmailHtml renders a grey placeholder block when image is null', () => {
  const html = buildEmailHtml({
    matches: [{ title: 'No Cover', price: 2, url: 'https://amazon.com/dp/C', image: null, author: 'Auth' }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.ok(!html.includes('<img'), 'expected no <img> tag when image is null, only a plain grey block');
  assert.match(html, /No Cover/);
});

test('buildEmailHtml omits the author line entirely when author is null', () => {
  const withAuthor = buildEmailHtml({
    matches: [{ title: 'Has Author', price: 2, url: 'https://amazon.com/dp/D', image: 'https://img/d.jpg', author: 'Someone' }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  const withoutAuthor = buildEmailHtml({
    matches: [{ title: 'No Author', price: 2, url: 'https://amazon.com/dp/E', image: 'https://img/e.jpg', author: null }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.match(withAuthor, /Someone/);
  assert.doesNotMatch(withoutAuthor, /#5f6368/);
});

test('buildEmailHtml escapes a title containing &, <, and quotes, including inside the alt attribute', () => {
  const html = buildEmailHtml({
    matches: [{ title: `Cats & "Dogs" <Rule>`, price: 2, url: 'https://amazon.com/dp/F', image: 'https://img/f.jpg', author: 'Auth' }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.ok(!html.includes('<Rule>'));
  assert.match(html, /Cats &amp; &quot;Dogs&quot; &lt;Rule&gt;/);
});

test('buildEmailHtml links the cover, or its grey block, as well as the title', () => {
  const url = 'https://www.amazon.com/dp/X';
  for (const image of ['https://m.media-amazon.com/images/I/x.jpg', null]) {
    const html = buildEmailHtml({
      matches: [{ title: 'T', author: 'A', price: 1.99, url, image }],
      totalScanned: 1,
      wishlistUrl: 'https://www.amazon.com/wishlist',
      priceThreshold: 5,
    });
    assert.equal(html.split(`<a href="${url}"`).length - 1, 2);
    assert.match(html, /<a href="https:\/\/www\.amazon\.com\/dp\/X"[^>]*><(img|div) /);
  }
});
