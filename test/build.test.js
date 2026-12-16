const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const build = require('../build');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const changelogMarkdown = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
const EXPECTED_UPDATE_URL = 'https://github.com/dev-leva1/remanga-ext/releases/latest/download/remanga-extension.user.js';
const EXPECTED_CLASSES = [
  'Config',
  'ApiClient',
  'UpdateChecker',
  'SettingsPage',
  'FeedbackButton',
  'NavigationCoordinator',
  'RemangaExtension'
];

const script = build.renderUserscript();
const header = script.slice(0, script.indexOf('// ==/UserScript=='));
const body = script.slice(script.indexOf('// ==/UserScript=='));

test('build.js экспортирует контракт сборки', () => {
  assert.equal(build.UPDATE_URL, EXPECTED_UPDATE_URL);
  ['parseChangelogMarkdown', 'formatUserscriptChangelog', 'renderUserscript', 'validateManifest', 'prepareSource', 'smokeCheck']
    .forEach(name => {
      assert.equal(typeof build[name], 'function', `${name} должен быть функцией`);
    });
  assert.doesNotThrow(() => build.validateManifest());
});

test('renderUserscript формирует метаданные userscript-заголовка', () => {
  assert.match(script, /^\/\/ ==UserScript==/);
  assert.ok(header.split('\n').includes(`// @version      ${pkg.version}`));
  assert.match(header, new RegExp(`^// @updateURL\\s+${EXPECTED_UPDATE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.match(header, new RegExp(`^// @downloadURL\\s+${EXPECTED_UPDATE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  const connectHosts = header.split('\n')
    .filter(line => line.startsWith('// @connect '))
    .map(line => line.trim().split(/\s+/).pop());
  assert.deepEqual(connectHosts, [
    'api.remanga.org',
    'api.xn--80aaig9ahr.xn--c1avg',
    'github.com',
    'githubusercontent.com'
  ]);
  const matchHosts = header.split('\n')
    .filter(line => line.startsWith('// @match '))
    .map(line => line.trim().split(/\s+/).pop());
  assert.deepEqual(matchHosts, ['https://remanga.org/*', 'https://xn--80aaig9ahr.xn--c1avg/*']);

  const cyrillicMirror = new URL('https://реманга.орг/catalog');
  assert.equal(cyrillicMirror.hostname, 'xn--80aaig9ahr.xn--c1avg');
  assert.ok(matchHosts.includes(`https://${cyrillicMirror.hostname}/*`));
});

test('renderUserscript включает changelog текущей версии', () => {
  const versions = build.parseChangelogMarkdown(changelogMarkdown);
  const current = versions[0];

  assert.equal(current.version, pkg.version);
  assert.ok(current.title.length > 0);
  assert.ok(current.changes.length > 0);

  const formatted = build.formatUserscriptChangelog(changelogMarkdown);
  assert.ok(script.includes(formatted));
  assert.ok(formatted.includes(` * v${pkg.version} - ${current.title}`));
  assert.ok(formatted.includes(` * - ${current.changes[0]}`));
});

test('renderUserscript содержит классы и подставленный UPDATE_URL в теле', () => {
  EXPECTED_CLASSES.forEach(className => {
    assert.ok(body.includes(`class ${className}`), `В сборке нет class ${className}`);
  });
  assert.ok(body.includes(EXPECTED_UPDATE_URL));
  assert.equal(script.includes('__UPDATE_URL__'), false);
  assert.equal(script.includes('__VERSION__'), false);
  assert.doesNotThrow(() => build.smokeCheck(script));
});

test('smokeCheck ловит несбалансированные скобки и отсутствующие классы', () => {
  assert.throws(() => build.smokeCheck('function broken() {'), /unbalanced/);
  assert.throws(() => build.smokeCheck('class Config {}'), /class ApiClient/);

  const minimal = EXPECTED_CLASSES.map(className => `class ${className} {}`).join('\n');
  assert.doesNotThrow(() => build.smokeCheck(minimal));
});

test('parseChangelogMarkdown разбирает заголовки и bullets', () => {
  const markdown = [
    '# Changelog',
    '',
    'Вступление',
    '## v2.1.0 - Новая',
    '- Первое',
    '- Второе',
    'не bullet',
    '## v2.0.0 - Старая',
    '- Старое'
  ].join('\n');

  assert.deepEqual(build.parseChangelogMarkdown(markdown), [
    { version: '2.1.0', title: 'Новая', changes: ['Первое', 'Второе'] },
    { version: '2.0.0', title: 'Старая', changes: ['Старое'] }
  ]);
});

test('formatUserscriptChangelog оформляет комментарий CHANGELOG', () => {
  const markdown = '## v2.1.0 - Новая\n- Первое\n- Второе\n## v2.0.0 - Старая\n- Старое\n';

  assert.equal(
    build.formatUserscriptChangelog(markdown),
    [
      '/**',
      ' * CHANGELOG',
      ' *',
      ' * v2.1.0 - Новая',
      ' * - Первое',
      ' * - Второе',
      ' *',
      ' * v2.0.0 - Старая',
      ' * - Старое',
      ' */'
    ].join('\n')
  );
});

test('prepareSource удаляет import/export и подставляет плейсхолдеры', () => {
  const prepared = build.prepareSource([
    'import x from "./x.js";',
    'export default class Foo {}',
    'const url = "__UPDATE_URL__";',
    'const version = "__VERSION__";'
  ].join('\r\n'));

  assert.equal(prepared.includes('\r'), false);
  assert.equal(prepared.includes('import x'), false);
  assert.equal(prepared.includes('export default'), false);
  assert.equal(prepared.includes('__UPDATE_URL__'), false);
  assert.equal(prepared.includes('__VERSION__'), false);
  assert.ok(prepared.includes(`const url = "${EXPECTED_UPDATE_URL}";`));
  assert.ok(prepared.includes(`const version = "${pkg.version}";`));
});
