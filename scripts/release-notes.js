const fs = require('fs');
const path = require('path');
const { parseChangelogMarkdown } = require('../build.js');

const changelogPath = path.join(__dirname, '..', 'CHANGELOG.md');

function extractReleaseNotes(markdown, version) {
  const normalizedVersion = String(version).replace(/^v/, '');
  const entries = parseChangelogMarkdown(markdown);
  const entry = entries.find(item => item.version === normalizedVersion);

  if (!entry) {
    throw new Error(`Release section for v${normalizedVersion} not found in CHANGELOG.md`);
  }

  if (entry.changes.length === 0) {
    throw new Error(`Release section for v${normalizedVersion} has no bullet points`);
  }

  return {
    title: `v${entry.version} — ${entry.title}`,
    notes: entry.changes.map(change => `- ${change}`).join('\n') + '\n'
  };
}

function run() {
  const version = process.argv[2];
  const outputPath = process.argv[3];

  if (!version || !outputPath) {
    throw new Error('Usage: node scripts/release-notes.js <version> <notes-output-path>');
  }

  const markdown = fs.readFileSync(changelogPath, 'utf8');
  const { title, notes } = extractReleaseNotes(markdown, version);

  fs.writeFileSync(outputPath, notes, 'utf8');
  process.stdout.write(`${title}\n`);
}

module.exports = { extractReleaseNotes };

if (require.main === module) {
  try {
    run();
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
}
