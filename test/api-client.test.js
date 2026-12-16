const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source');

const validators = loadSource('src/utils/validators.js', 'validators');
global.validators = validators;
global.logger = { warn() {}, info() {}, error() {}, debug() {} };

const ApiClient = loadSource('src/core/ApiClient.js', 'ApiClient');
const FeedbackButton = loadSource('src/ui/FeedbackButton.js', 'FeedbackButton');

test('resolveBaseURL выбирает API по хосту страницы', () => {
  assert.equal(ApiClient.resolveBaseURL('remanga.org'), 'https://api.remanga.org');
  assert.equal(ApiClient.resolveBaseURL('xn--80aaig9ahr.xn--c1avg'), 'https://api.xn--80aaig9ahr.xn--c1avg');
  assert.equal(ApiClient.resolveBaseURL(''), 'https://api.remanga.org');
  assert.equal(ApiClient.resolveBaseURL('m.xn--80aaig9ahr.xn--c1avg'), 'https://api.remanga.org');
  assert.equal(ApiClient.resolveBaseURL('evil-remanga.org'), 'https://api.remanga.org');
});

test('readAuthToken читает auth:token с приоритетом и декодирует значение', () => {
  assert.equal(ApiClient.readAuthToken('auth:token=abc%2Ddef; other=1'), 'abc-def');
  assert.equal(ApiClient.readAuthToken('token=legacy-token'), 'legacy-token');
  assert.equal(ApiClient.readAuthToken('token=legacy; auth:token=preferred'), 'preferred');
  assert.equal(ApiClient.readAuthToken('x-token=ignore; other=1'), null);
  assert.equal(ApiClient.readAuthToken('auth:token=; token=fallback'), 'fallback');
  assert.equal(ApiClient.readAuthToken('auth:token=%E0%A4%A; token=fallback'), 'fallback');
  assert.equal(ApiClient.readAuthToken('auth:token=%E0%A4%A'), null);
  assert.equal(ApiClient.readAuthToken(''), null);
  assert.equal(ApiClient.readAuthToken(null), null);
});

test('FeedbackButton.sanitizeContext принимает URL обоих сайтов', () => {
  const context = FeedbackButton.prototype.sanitizeContext;
  assert.deepEqual(
    context.call({}, { u: 'https://xn--80aaig9ahr.xn--c1avg/manga/1?a=1' }),
    { v: null, b: null, u: 'https://xn--80aaig9ahr.xn--c1avg/manga/1?a=1' }
  );
  assert.deepEqual(
    context.call({}, { u: 'https://m.xn--80aaig9ahr.xn--c1avg/manga/1' }),
    { v: null, b: null, u: 'https://m.xn--80aaig9ahr.xn--c1avg/manga/1' }
  );
  assert.deepEqual(
    context.call({}, { u: 'https://remanga.org/manga/1' }),
    { v: null, b: null, u: 'https://remanga.org/manga/1' }
  );
  assert.deepEqual(
    context.call({}, { u: 'https://xn--80aaig9ahr.xn--c1avg.evil.com/x' }),
    { v: null, b: null, u: null }
  );
  assert.deepEqual(
    context.call({}, { u: 'https://evil.com/?next=https://remanga.org' }),
    { v: null, b: null, u: null }
  );
});
