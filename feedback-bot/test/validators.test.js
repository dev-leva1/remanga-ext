import test from 'node:test';
import assert from 'node:assert/strict';
import { validators } from '../src/utils/validators.js';

test('validateFeedbackType принимает только известные типы', () => {
  ['bug', 'feature', 'question', 'other'].forEach(type => {
    assert.equal(validators.validateFeedbackType(type), type);
  });
  ['', 'spam', null, undefined].forEach(type => {
    assert.throws(() => validators.validateFeedbackType(type), /Невалидный тип обращения/);
  });
});

test('validateMessage проверяет тип и границы длины', () => {
  assert.equal(validators.validateMessage('  1234567890  '), '1234567890');
  assert.equal(validators.validateMessage('a'.repeat(2000)), 'a'.repeat(2000));
  assert.equal(validators.validateMessage('a'.repeat(10)), 'a'.repeat(10));

  assert.throws(() => validators.validateMessage('коротко'), /слишком короткое/);
  assert.throws(() => validators.validateMessage('a'.repeat(2001)), /слишком длинное/);
  assert.throws(() => validators.validateMessage(123), /должно быть строкой/);
});

test('validateVersion проверяет формат X.Y.Z', () => {
  assert.equal(validators.validateVersion('1.8.1'), '1.8.1');
  assert.equal(validators.validateVersion('10.20.30'), '10.20.30');
  assert.equal(validators.validateVersion('1.8'), null);
  assert.equal(validators.validateVersion('v1.8.1'), null);
  assert.equal(validators.validateVersion('1.8.1-beta'), null);
  assert.equal(validators.validateVersion(123), null);
  assert.equal(validators.validateVersion(''), null);
  assert.equal(validators.validateVersion(null), null);
});

test('validateBrowser нормализует браузер и сводит неизвестные к other', () => {
  assert.equal(validators.validateBrowser('Chrome'), 'chrome');
  assert.equal(validators.validateBrowser('Firefox'), 'firefox');
  assert.equal(validators.validateBrowser('EDGE'), 'edge');
  assert.equal(validators.validateBrowser('safari'), 'safari');
  assert.equal(validators.validateBrowser('other'), 'other');
  assert.equal(validators.validateBrowser('opera'), 'other');
  assert.equal(validators.validateBrowser(''), null);
  assert.equal(validators.validateBrowser(null), null);
});

test('validateUrl разрешает remanga.org и зеркало с поддоменами', () => {
  assert.equal(validators.validateUrl('https://remanga.org'), 'https://remanga.org/');
  assert.equal(validators.validateUrl('https://m.remanga.org/manga/1?x=2'), 'https://m.remanga.org/manga/1?x=2');
  assert.equal(validators.validateUrl('https://xn--80aaig9ahr.xn--c1avg'), 'https://xn--80aaig9ahr.xn--c1avg/');
  assert.equal(validators.validateUrl('https://m.xn--80aaig9ahr.xn--c1avg/manga/1'), 'https://m.xn--80aaig9ahr.xn--c1avg/manga/1');
  assert.equal(validators.validateUrl('https://реманга.орг/manga/1'), 'https://xn--80aaig9ahr.xn--c1avg/manga/1');
  assert.equal(validators.validateUrl('https://remanga.org.evil.com/x'), null);
  assert.equal(validators.validateUrl('https://evilremanga.org/x'), null);
  assert.equal(validators.validateUrl('https://evil.com/?next=https://remanga.org'), null);
  assert.equal(validators.validateUrl('https://xn--80aaig9ahr.xn--c1avg.evil.com/x'), null);
  assert.equal(validators.validateUrl('https://evilxn--80aaig9ahr.xn--c1avg/x'), null);
  assert.equal(validators.validateUrl('not-a-url'), null);
  assert.equal(validators.validateUrl(''), null);
  assert.equal(validators.validateUrl(null), null);
});

test('validateDeepLinkContext проверяет схему и поля', () => {
  assert.deepEqual(
    validators.validateDeepLinkContext({
      s: 1,
      v: '1.8.1',
      b: 'Firefox',
      u: 'https://remanga.org/manga/1'
    }),
    { v: '1.8.1', b: 'firefox', u: 'https://remanga.org/manga/1' }
  );

  assert.deepEqual(
    validators.validateDeepLinkContext({ v: 'bad', b: 'opera', u: 'https://evil.com/' }),
    { v: null, b: 'other', u: null }
  );
  assert.deepEqual(validators.validateDeepLinkContext({}), { v: null, b: null, u: null });

  assert.throws(() => validators.validateDeepLinkContext({ s: 2 }), /Неподдерживаемая версия/);
  assert.throws(() => validators.validateDeepLinkContext(null), /Невалидный контекст/);
  assert.throws(() => validators.validateDeepLinkContext([]), /Невалидный контекст/);
});

test('parseContextText извлекает версию, браузер и URL', () => {
  const context = validators.parseContextText(
    'Версия: 1.8.1\nБраузер: Firefox\nURL: https://remanga.org/manga/test'
  );

  assert.deepEqual(context, {
    extension_version: '1.8.1',
    browser: 'firefox',
    page_url: 'https://remanga.org/manga/test'
  });

  const invalid = validators.parseContextText('Версия: bad\nБраузер: opera\nhttps://evil.example/x');
  assert.deepEqual(invalid, {
    extension_version: null,
    browser: 'other',
    page_url: null
  });

  assert.throws(() => validators.parseContextText(null), /должен быть строкой/);
});

test('validateStatus и validateAdminNote проверяют значения', () => {
  ['new', 'in_progress', 'resolved', 'closed'].forEach(status => {
    assert.equal(validators.validateStatus(status), status);
  });
  assert.throws(() => validators.validateStatus('archived'), /Невалидный статус/);

  assert.equal(validators.validateAdminNote(''), null);
  assert.equal(validators.validateAdminNote(null), null);
  assert.equal(validators.validateAdminNote('  заметка  '), 'заметка');
  assert.equal(validators.validateAdminNote('a'.repeat(1000)), 'a'.repeat(1000));
  assert.throws(() => validators.validateAdminNote('a'.repeat(1001)), /слишком длинная/);
  assert.throws(() => validators.validateAdminNote(42), /строкой/);
});

test('sanitizeTelegramUserId и validateTelegramUsername', () => {
  assert.equal(validators.sanitizeTelegramUserId(123), 123);
  assert.equal(validators.sanitizeTelegramUserId(' 456 '), 456);
  [0, -1, 1.5, 'abc', null].forEach(value => {
    assert.throws(() => validators.sanitizeTelegramUserId(value), /Невалидный Telegram user ID/);
  });

  assert.equal(validators.validateTelegramUsername('remanga_user'), 'remanga_user');
  assert.equal(validators.validateTelegramUsername('  abcde  '), 'abcde');
  assert.equal(validators.validateTelegramUsername('a'.repeat(32)), 'a'.repeat(32));
  assert.equal(validators.validateTelegramUsername('abcd'), null);
  assert.equal(validators.validateTelegramUsername('a'.repeat(33)), null);
  assert.equal(validators.validateTelegramUsername('bad-name'), null);
  assert.equal(validators.validateTelegramUsername('@user'), null);
  assert.equal(validators.validateTelegramUsername(''), null);
  assert.equal(validators.validateTelegramUsername(null), null);
});

test('sanitizeHtml экранирует спецсимволы', () => {
  assert.equal(
    validators.sanitizeHtml('<script>alert("x") & \'y\'</script>'),
    '&lt;script&gt;alert(&quot;x&quot;) &amp; &#x27;y&#x27;&lt;/script&gt;'
  );
  assert.equal(validators.sanitizeHtml('<b>text</b>'), '&lt;b&gt;text&lt;/b&gt;');
  assert.equal(validators.sanitizeHtml(''), '');
  assert.equal(validators.sanitizeHtml(null), '');
  assert.equal(validators.sanitizeHtml(123), '123');
});
