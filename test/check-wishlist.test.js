const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const nodemailer = require('nodemailer');

test('requiring check-wishlist.js does not launch a browser or send email', () => {
  const originalLaunch = puppeteer.launch;
  const originalCreateTransport = nodemailer.createTransport;
  puppeteer.launch = () => {
    throw new Error('puppeteer.launch should not be called on require');
  };
  nodemailer.createTransport = () => {
    throw new Error('nodemailer.createTransport should not be called on require');
  };
  try {
    delete require.cache[require.resolve('../check-wishlist')];
    assert.doesNotThrow(() => require('../check-wishlist'));
  } finally {
    puppeteer.launch = originalLaunch;
    nodemailer.createTransport = originalCreateTransport;
  }
});

test('check-wishlist.js exports parsePrice, resolveUrl, and escapeHtml', () => {
  const mod = require('../check-wishlist');
  assert.equal(typeof mod.parsePrice, 'function');
  assert.equal(typeof mod.resolveUrl, 'function');
  assert.equal(typeof mod.escapeHtml, 'function');
});
