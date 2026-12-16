const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { extractReleaseNotes } = require('../scripts/release-notes.js');

const rootDir = path.join(__dirname, '..');
const changelog = fs.readFileSync(path.join(rootDir, 'CHANGELOG.md'), 'utf8');
const currentVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
const sectionPrefix = `## v${currentVersion} - `;
const currentSection = changelog.split('\n').find(line => line.startsWith(sectionPrefix));
const currentTitle = currentSection ? currentSection.slice(sectionPrefix.length) : null;
const scriptPath = path.join(rootDir, 'scripts', 'release-notes.js');

test('extracts title and notes for current version from real CHANGELOG', () => {
  const { title, notes } = extractReleaseNotes(changelog, currentVersion);

  assert.ok(currentTitle);
  assert.equal(title, `v${currentVersion} — ${currentTitle}`);
  assert.match(notes, /^- .+/m);
  assert.ok(notes.endsWith('\n'));
  assert.ok(!notes.includes('## '));
});

test('matches exact version section only', () => {
  const markdown = [
    '## v1.8.10 - Other',
    '- Другая версия',
    '',
    '## v1.8.1 - Title',
    '- First change',
    '- Second change'
  ].join('\n');

  const result = extractReleaseNotes(markdown, '1.8.1');

  assert.equal(result.title, 'v1.8.1 — Title');
  assert.equal(result.notes, '- First change\n- Second change\n');
});

test('throws for missing version', () => {
  const markdown = '## v1.0.0 - Title\n- Change\n';

  assert.throws(
    () => extractReleaseNotes(markdown, '2.0.0'),
    /v2\.0\.0 not found/
  );
});

test('throws when section has no bullets', () => {
  const markdown = '## v1.0.0 - Empty section\n## v0.9.0 - Next\n- Change\n';

  assert.throws(
    () => extractReleaseNotes(markdown, '1.0.0'),
    /has no bullet points/
  );
});

test('CLI writes notes file and prints title', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-'));
  const outputPath = path.join(dir, 'notes.md');

  try {
    const result = spawnSync(process.execPath, [scriptPath, currentVersion, outputPath], {
      encoding: 'utf8'
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `v${currentVersion} — ${currentTitle}\n`);
    const notes = fs.readFileSync(outputPath, 'utf8');
    assert.match(notes, /^- .+/m);
    assert.ok(!notes.includes('## '));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exits 1 with stderr for missing version', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-'));
  const outputPath = path.join(dir, 'notes.md');

  try {
    const result = spawnSync(process.execPath, [scriptPath, '0.0.0', outputPath], {
      encoding: 'utf8'
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /v0\.0\.0 not found/);
    assert.equal(fs.existsSync(outputPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
