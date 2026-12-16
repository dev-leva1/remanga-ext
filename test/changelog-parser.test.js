const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source');

const changelogParser = loadSource('src/utils/changelog-parser.js', 'changelogParser');

test('parseVersion извлекает версию из @version', () => {
  assert.equal(changelogParser.parseVersion('// @version      1.8.1\n'), '1.8.1');
  assert.equal(changelogParser.parseVersion('const x = 1;\n// @version 10.20.30'), '10.20.30');
  assert.equal(changelogParser.parseVersion('// @version 1.8'), null);
  assert.equal(changelogParser.parseVersion('no version here'), null);
  assert.equal(changelogParser.parseVersion(''), null);
});

test('compareVersions сравнивает semver-версии', () => {
  assert.equal(changelogParser.compareVersions('1.8.1', '1.8.2'), 1);
  assert.equal(changelogParser.compareVersions('1.8.1', '1.8.0'), -1);
  assert.equal(changelogParser.compareVersions('1.8.1', '1.8.1'), 0);
  assert.equal(changelogParser.compareVersions('1.9.9', '1.10.0'), 1);
  assert.equal(changelogParser.compareVersions('2.0.0', '1.99.99'), -1);
});

test('parseChangelog извлекает строки из блока CHANGELOG', () => {
  const script = [
    '/**',
    ' * CHANGELOG',
    ' *',
    ' * v1.2.0 - Новая версия',
    ' * - Первое изменение',
    ' * - Второе изменение',
    ' *',
    ' * v1.1.0 - Старая версия',
    ' * - Старое изменение',
    ' */',
    '(function() {})();'
  ].join('\n');

  assert.equal(
    changelogParser.parseChangelog(script),
    'v1.2.0 - Новая версия\n- Первое изменение\n- Второе изменение\nv1.1.0 - Старая версия\n- Старое изменение'
  );
});

test('parseChangelog возвращает заглушку без блока CHANGELOG', () => {
  assert.equal(changelogParser.parseChangelog('(function() {})();'), 'Список изменений недоступен');
  assert.equal(changelogParser.parseChangelog(''), 'Список изменений недоступен');
});

test('isValidVersion проверяет формат X.Y.Z', () => {
  assert.equal(changelogParser.isValidVersion('1.2.3'), true);
  assert.equal(changelogParser.isValidVersion('10.20.30'), true);
  assert.equal(changelogParser.isValidVersion('1.2'), false);
  assert.equal(changelogParser.isValidVersion('v1.2.3'), false);
  assert.equal(changelogParser.isValidVersion('1.2.3-beta'), false);
  assert.equal(changelogParser.isValidVersion(123), false);
  assert.equal(changelogParser.isValidVersion(null), false);
});
