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

test('stale or closed pull_request event is rejected at the event gate', () => {
  assert.throws(
    () => validateReleaseContext(readJsonFixture('stale-closed-pr.json')),
    /Release requires a tag push event, got 'pull_request'/
  );
});

test('workflow_run event is rejected even with tag-like ref and tag inputs', () => {
  assert.throws(
    () => validateReleaseContext(readJsonFixture('spoofed-workflow-run.json')),
    /Release requires a tag push event, got 'workflow_run'/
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
  assert.throws(
    () => assertWorkflowPolicy('on: { pull_request_target: {} }\npermissions: {}\n', 'flow-trigger.yml'),
    /pull_request_target is forbidden/
  );
  assert.throws(
    () => assertWorkflowPolicy('on: pull_request_target\npermissions: {}\n', 'scalar-trigger.yml'),
    /pull_request_target is forbidden/
  );
  assert.throws(
    () => assertWorkflowPolicy('on: push\njobs:\n  a:\n    permissions: {}\n', 'nested-permissions.yml'),
    /top-level permissions must default to empty/
  );
  assert.throws(
    () => assertWorkflowPolicy('on: push\npermissions: {}\njobs:\n  a:\n    steps:\n      - run: echo ${{ secrets.TOKEN }}\n', 'secret-ref.yml'),
    /workflow secrets are forbidden/
  );
});

test('repository workflows satisfy the CI trust policy', () => {
  for (const name of ['ci.yml', 'codeql.yml', 'release.yml']) {
    const source = fs.readFileSync(path.join(workflowsDir, name), 'utf8');
    assert.doesNotThrow(() => assertWorkflowPolicy(source, name));
    assert.equal(/self-hosted/.test(source), false, `${name} must use GitHub-hosted runners`);
  }
});

function writePermissions(source) {
  return source.split('\n')
    .map(line => line.replace(/#.*/, '').trim())
    .filter(line => /^[a-z-]+:\s*write$/.test(line))
    .sort();
}

test('candidate workflows use read-only permissions, no secrets, and no PR npm cache', () => {
  const ci = fs.readFileSync(path.join(workflowsDir, 'ci.yml'), 'utf8');
  const codeql = fs.readFileSync(path.join(workflowsDir, 'codeql.yml'), 'utf8');

  assert.deepEqual(writePermissions(ci), [], 'ci.yml must not request write permissions');
  assert.deepEqual(writePermissions(codeql), ['security-events: write']);
  assert.match(ci, /cache: \$\{\{ github\.event_name != 'pull_request' && 'npm' \|\| '' \}\}/);

  for (const [name, source] of [['ci.yml', ci], ['codeql.yml', codeql]]) {
    const checkouts = source.match(/uses: actions\/checkout@/g) || [];
    const safeCheckouts = source.match(/persist-credentials: false/g) || [];
    assert.equal(safeCheckouts.length, checkouts.length, `${name}: every checkout must disable persisted credentials`);
  }
});

test('release publisher validates context before installing dependencies and targets only tags', () => {
  const release = fs.readFileSync(path.join(workflowsDir, 'release.yml'), 'utf8');
  const trustedCheckout = release.indexOf('name: Checkout trusted default-branch validation code');
  const contextStep = release.indexOf('name: Validate release context');
  const tagCheckout = release.indexOf('name: Checkout release tag');
  const installStep = release.indexOf('name: Install dependencies');

  assert.ok(trustedCheckout !== -1);
  assert.ok(contextStep !== -1);
  assert.ok(tagCheckout !== -1);
  assert.ok(installStep !== -1);
  assert.ok(trustedCheckout < contextStep && contextStep < tagCheckout && contextStep < installStep);
  assert.match(release, /ref: main\n\s+path: trust/);
  assert.match(release, /run: node trust\/scripts\/ci\/validate-release-context\.js/);
  assert.match(release, /tags:\s*\n\s+- 'v\*\.\*\.\*'/);
  assert.deepEqual(writePermissions(release), [
    'artifact-metadata: write',
    'attestations: write',
    'contents: write',
    'id-token: write'
  ]);
  assert.doesNotMatch(release, /github\.event\.pull_request/);

  const checkouts = release.match(/uses: actions\/checkout@/g) || [];
  const safeCheckouts = release.match(/persist-credentials: false/g) || [];
  assert.equal(safeCheckouts.length, checkouts.length, 'release.yml: every checkout must disable persisted credentials');
});
