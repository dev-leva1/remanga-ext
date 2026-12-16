const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  validateReleaseContext,
  validateCommit,
  validateCommitOnMain,
  fetchMainComparison
} = require('../scripts/ci/validate-release-context.js');
const { assertWorkflowPolicy } = require('../scripts/ci/workflow-policy.js');

const rootDir = path.join(__dirname, '..');
const fixturesDir = path.join(__dirname, 'fixtures', 'ci');
const workflowsDir = path.join(rootDir, '.github', 'workflows');

function readFixture(name) {
  return fs.readFileSync(path.join(fixturesDir, name), 'utf8');
}

function readJsonFixture(name) {
  return JSON.parse(readFixture(name));
}

test('valid release context fixture is accepted', () => {
  assert.deepEqual(validateReleaseContext(readJsonFixture('valid-release.json')), { tag: 'v1.9.0' });
});

test('fork repository push is rejected', () => {
  assert.throws(
    () => validateReleaseContext(readJsonFixture('fork-repository.json')),
    /Unexpected repository 'attacker\/remanga-ext'/
  );
});

test('stale or closed pull_request event is rejected', () => {
  assert.throws(
    () => validateReleaseContext(readJsonFixture('stale-closed-pr.json')),
    /tag push event/
  );
});

test('workflow_run event is rejected as publisher input', () => {
  assert.throws(
    () => validateReleaseContext(readJsonFixture('spoofed-workflow-run.json')),
    /tag push event/
  );
});

test('mismatched tag input is rejected', () => {
  assert.throws(
    () => validateReleaseContext(readJsonFixture('spoofed-tag-ref.json')),
    /does not match tag/
  );
});

test('tag injection is rejected before use', () => {
  assert.throws(
    () => validateReleaseContext(readJsonFixture('tag-injection.json')),
    /Invalid release tag/
  );
});

test('only commits on main history are accepted for release', () => {
  const commit = 'a'.repeat(40);
  assert.equal(validateCommitOnMain({ status: 'identical' }, commit), 'identical');
  assert.equal(validateCommitOnMain({ status: 'ahead' }, commit), 'ahead');
  assert.throws(() => validateCommitOnMain({ status: 'behind' }, commit), /not on main/);
  assert.throws(() => validateCommitOnMain({ status: 'diverged' }, commit), /not on main/);
  assert.throws(() => validateCommitOnMain({}, commit), /not on main/);
});

test('commit validation rejects malformed SHAs and failed API responses', async () => {
  assert.throws(() => validateCommit('main'), /Invalid commit SHA/);
  assert.throws(() => validateCommit('a'.repeat(39)), /Invalid commit SHA/);
  assert.throws(() => validateCommit(`${'a'.repeat(40)}; rm -rf /`), /Invalid commit SHA/);

  await assert.rejects(
    fetchMainComparison({
      repository: 'dev-leva1/remanga-ext',
      commit: 'a'.repeat(40),
      token: 'test-token',
      fetchImpl: async () => ({ ok: false, status: 404 })
    }),
    /HTTP 404/
  );
});

test('malicious workflow fixtures are rejected by the workflow policy', () => {
  assert.throws(
    () => assertWorkflowPolicy(readFixture('malicious-pull-request-target.yml'), 'malicious-pull-request-target.yml'),
    /pull_request_target is forbidden/
  );
  assert.throws(
    () => assertWorkflowPolicy(readFixture('malicious-workflow-run.yml'), 'malicious-workflow-run.yml'),
    /workflow_run is forbidden/
  );
});

test('repository workflows satisfy the CI trust policy', () => {
  for (const name of ['ci.yml', 'codeql.yml', 'release.yml']) {
    const source = fs.readFileSync(path.join(workflowsDir, name), 'utf8');
    assert.doesNotThrow(() => assertWorkflowPolicy(source, name));
    assert.equal(/self-hosted/.test(source), false, `${name} must use GitHub-hosted runners`);
  }
});

test('candidate workflows use read-only permissions, no secrets, and no PR npm cache', () => {
  const ci = fs.readFileSync(path.join(workflowsDir, 'ci.yml'), 'utf8');
  const codeql = fs.readFileSync(path.join(workflowsDir, 'codeql.yml'), 'utf8');

  for (const [name, source] of [['ci.yml', ci], ['codeql.yml', codeql]]) {
    assert.equal(/\$\{\{\s*secrets\./.test(source), false, `${name} must not reference secrets`);
  }

  assert.equal(/: write\b/.test(ci), false, 'ci.yml must not request write permissions');
  assert.deepEqual(
    codeql.split('\n').map(line => line.trim()).filter(line => /: write$/.test(line) && !line.startsWith('#')),
    ['security-events: write']
  );
  assert.match(ci, /cache: \$\{\{ github\.event_name != 'pull_request' && 'npm' \|\| '' \}\}/);

  for (const [name, source] of [['ci.yml', ci], ['codeql.yml', codeql]]) {
    const checkouts = source.match(/uses: actions\/checkout@/g) || [];
    const safeCheckouts = source.match(/persist-credentials: false/g) || [];
    assert.equal(safeCheckouts.length, checkouts.length, `${name}: every checkout must disable persisted credentials`);
  }
});

test('release publisher validates context before installing dependencies and targets only tags', () => {
  const release = fs.readFileSync(path.join(workflowsDir, 'release.yml'), 'utf8');
  const contextStep = release.indexOf('name: Validate release context');
  const installStep = release.indexOf('name: Install dependencies');

  assert.ok(contextStep !== -1);
  assert.ok(installStep !== -1);
  assert.ok(contextStep < installStep, 'context validation must run before npm ci');
  assert.match(release, /tags:\s*\n\s+- 'v\*\.\*\.\*'/);
  assert.equal(/\$\{\{\s*secrets\./.test(release), false, 'release.yml must not reference secrets');
  assert.doesNotMatch(release, /github\.event\.pull_request/);
});
