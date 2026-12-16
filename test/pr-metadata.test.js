const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  SIZE_LABEL_DEFINITIONS,
  SIZE_THRESHOLDS,
  IncompleteMetadataError,
  StalePullRequestError,
  selectSizeLabel,
  analyzePullRequestFiles,
  planSizeLabelChanges,
  fetchPullRequest,
  fetchPullRequestFiles,
  analyzePullRequest,
  runPullRequestMetadata
} = require('../scripts/ci/pr-metadata.js');
const { assertWorkflowPolicy, assertTrustedPrMetadataWorkflow } = require('../scripts/ci/workflow-policy.js');

const rootDir = path.join(__dirname, '..');
const workflowsDir = path.join(rootDir, '.github', 'workflows');
const HEAD_SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

function file(filename, additions, deletions, extra = {}) {
  return { filename, additions, deletions, status: 'modified', ...extra };
}

function jsonResponse(body, { status = 200, link = '' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return name.toLowerCase() === 'link' ? link : '';
      }
    },
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function pullRequest(overrides = {}) {
  return {
    number: 42,
    state: 'open',
    head: { sha: HEAD_SHA },
    changed_files: 0,
    labels: [],
    ...overrides
  };
}

function createFakeGitHub({
  pullRequestResponse = pullRequest(),
  filePages = [[]],
  onCall
} = {}) {
  const state = { pullRequest: pullRequestResponse, filePages };
  const calls = [];

  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const call = {
      url,
      method,
      headers: init.headers,
      body: init.body ? JSON.parse(init.body) : undefined
    };
    calls.push(call);

    if (onCall) {
      const override = await onCall(call, state);
      if (override) {
        return override;
      }
    }

    if (method === 'GET' && /\/pulls\/\d+$/.test(url)) {
      return jsonResponse(state.pullRequest);
    }

    const filesMatch = url.match(/\/pulls\/\d+\/files\?per_page=100&page=(\d+)$/);
    if (method === 'GET' && filesMatch) {
      const index = Number(filesMatch[1]) - 1;
      const page = state.filePages[index];
      if (page && page.status) {
        return jsonResponse(page.body || { message: 'error' }, { status: page.status });
      }
      if (page instanceof Error) {
        throw page;
      }
      const hasNext = index + 1 < state.filePages.length;
      const link = hasNext
        ? `<https://api.github.com/repositories/1/pulls/42/files?per_page=100&page=${index + 2}>; rel="next"`
        : '';
      return jsonResponse(page || [], { link });
    }

    if (method === 'POST' && /\/issues\/\d+\/labels$/.test(url)) {
      return jsonResponse([], { status: 200 });
    }
    if (method === 'DELETE' && /\/issues\/\d+\/labels\//.test(url)) {
      return jsonResponse(null, { status: 204 });
    }

    throw new Error(`Unexpected ${method} ${url}`);
  };

  return { fetchImpl, calls, state };
}

test('size thresholds cover XS-XXL boundaries and zero noise is unrated', () => {
  const cases = [
    [0, null],
    [1, 'size:XS'],
    [9, 'size:XS'],
    [10, 'size:S'],
    [29, 'size:S'],
    [30, 'size:M'],
    [99, 'size:M'],
    [100, 'size:L'],
    [499, 'size:L'],
    [500, 'size:XL'],
    [999, 'size:XL'],
    [1000, 'size:XXL'],
    [5000, 'size:XXL']
  ];

  for (const [lines, expected] of cases) {
    assert.equal(selectSizeLabel(lines), expected, `${lines} lines`);
  }

  assert.deepEqual(SIZE_THRESHOLDS, [
    { name: 'size:XS', min: 1, max: 9 },
    { name: 'size:S', min: 10, max: 29 },
    { name: 'size:M', min: 30, max: 99 },
    { name: 'size:L', min: 100, max: 499 },
    { name: 'size:XL', min: 500, max: 999 },
    { name: 'size:XXL', min: 1000, max: null }
  ]);
  assert.equal(SIZE_LABEL_DEFINITIONS.length, 6);
  for (const definition of SIZE_LABEL_DEFINITIONS) {
    assert.match(definition.color, /^[0-9a-f]{6}$/);
    assert.ok(definition.description.length > 0);
  }
});

test('generated dist and lockfiles do not affect production size', () => {
  const distOnly = analyzePullRequestFiles([
    file('dist/remanga-extension.user.js', 900, 100),
    file('dist/logo.svg', 10, 10)
  ]);
  assert.equal(distOnly.size.label, null);
  assert.equal(distOnly.size.unrated, true);
  assert.equal(distOnly.size.zeroNoise, true);
  assert.equal(distOnly.categories.generated.churn, 1020);

  const withSource = analyzePullRequestFiles([
    file('dist/remanga-extension.user.js', 900, 100),
    file('src/main.js', 3, 2),
    file('package-lock.json', 500, 400),
    file('feedback-bot/package-lock.json', 300, 200),
    file('Cargo.lock', 10, 5)
  ]);
  assert.equal(withSource.size.label, 'size:XS');
  assert.equal(withSource.size.lines, 5);
  assert.equal(withSource.size.basis, 'production');
  assert.equal(withSource.categories.production.churn, 5);
  assert.equal(withSource.categories.lockfiles.churn, 1415);
  assert.equal(withSource.categories.generated.churn, 1000);
});

test('docs-only is unrated, test-only uses test churn, mixed PR uses production only', () => {
  const docsOnly = analyzePullRequestFiles([
    file('docs/DEVELOPER_GUIDE.md', 80, 20),
    file('README.md', 10, 5),
    file('LICENSE', 1, 0)
  ]);
  assert.equal(docsOnly.size.label, null);
  assert.equal(docsOnly.categories.docs.churn, 116);

  const testOnly = analyzePullRequestFiles([
    file('test/main.test.js', 8, 4),
    file('feedback-bot/test/bot.test.js', 2, 0)
  ]);
  assert.equal(testOnly.size.label, 'size:S');
  assert.equal(testOnly.size.lines, 14);
  assert.equal(testOnly.size.basis, 'tests');

  const mixed = analyzePullRequestFiles([
    file('src/main.js', 10, 0),
    file('test/main.test.js', 500, 0)
  ]);
  assert.equal(mixed.size.label, 'size:S');
  assert.equal(mixed.size.lines, 10);
  assert.equal(mixed.size.basis, 'production');
});

test('migrations are reported separately and counted as meaningful production churn', () => {
  const analysis = analyzePullRequestFiles([
    file('feedback-bot/src/database/migrations/002_add_index.sql', 30, 10),
    file('feedback-bot/src/services/FeedbackService.js', 5, 5)
  ]);

  assert.equal(analysis.categories.migrations.files, 1);
  assert.equal(analysis.categories.migrations.churn, 40);
  assert.equal(analysis.files[0].category, 'migrations');
  assert.equal(analysis.categories.production.churn, 10);
  assert.equal(analysis.meaningfulProductionLines, 50);
  assert.equal(analysis.size.label, 'size:M');
  assert.equal(analysis.size.basis, 'production');

  const docsMigration = analyzePullRequestFiles([
    file('docs/migrations/guide.md', 100, 0)
  ]);
  assert.equal(docsMigration.categories.migrations.files, 0);
  assert.equal(docsMigration.categories.docs.files, 1);
  assert.equal(docsMigration.size.unrated, true);

  const testMigration = analyzePullRequestFiles([
    file('test/migrations/helper.test.js', 10, 0)
  ]);
  assert.equal(testMigration.categories.migrations.files, 0);
  assert.equal(testMigration.categories.tests.churn, 10);
  assert.equal(testMigration.size.basis, 'tests');
});

test('renames use both current and previous paths', () => {
  const analysis = analyzePullRequestFiles([
    file('docs/api.md', 2, 5, {
      previous_filename: 'src/core/ApiClient.js',
      status: 'renamed'
    })
  ]);

  assert.equal(analysis.files[0].category, 'production');
  assert.equal(analysis.files[0].previousFilename, 'src/core/ApiClient.js');
  assert.equal(analysis.size.label, 'size:XS');
  assert.equal(analysis.size.lines, 7);

  const pureRename = analyzePullRequestFiles([
    file('docs/design.md', 0, 0, {
      previous_filename: 'src/core/Config.js',
      status: 'renamed'
    })
  ]);
  assert.equal(pureRename.files[0].category, 'production');
  assert.equal(pureRename.size.unrated, true);
  assert.equal(pureRename.size.zeroNoise, true);
});

test('managed size label plan only touches size:* and preserves manual labels', () => {
  const replace = planSizeLabelChanges(
    ['enhancement', 'size:XS', 'size:XL', 'size:manual', 'priority:P1'],
    'size:M'
  );
  assert.deepEqual(replace.add, ['size:M']);
  assert.deepEqual(replace.remove, ['size:XL', 'size:XS', 'size:manual']);
  assert.deepEqual(replace.preserved, ['enhancement', 'priority:P1']);
  assert.equal(replace.changed, true);

  const noop = planSizeLabelChanges(['enhancement', 'size:M'], 'size:M');
  assert.deepEqual(noop.add, []);
  assert.deepEqual(noop.remove, []);
  assert.equal(noop.changed, false);

  const unrated = planSizeLabelChanges(['enhancement', 'size:XS'], null);
  assert.deepEqual(unrated.add, []);
  assert.deepEqual(unrated.remove, ['size:XS']);
  assert.deepEqual(unrated.preserved, ['enhancement']);
});

test('file metadata is fetched with full pagination and validated', async () => {
  const { fetchImpl, calls } = createFakeGitHub({
    pullRequestResponse: pullRequest({ changed_files: 3, labels: [{ name: 'size:XS' }] }),
    filePages: [
      [file('src/main.js', 1, 1), file('src/core/Config.js', 4, 2)],
      [file('test/main.test.js', 100, 0)]
    ]
  });

  const files = await fetchPullRequestFiles({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    token: 'test-token',
    fetchImpl
  });

  assert.equal(files.length, 3);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /page=1$/);
  assert.match(calls[1].url, /page=2$/);
  assert.equal(calls[0].headers.Authorization, 'Bearer test-token');

  const result = await analyzePullRequest({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    fetchImpl
  });
  assert.equal(result.files.length, 3);
  assert.equal(result.analysis.size.label, 'size:XS');
  assert.equal(result.analysis.size.lines, 8);
});

test('incomplete API responses abort without analysis or writes', async () => {
  const failedPage = createFakeGitHub({
    filePages: [
      [file('src/main.js', 1, 1)],
      { status: 500, body: { message: 'boom' } }
    ]
  });
  await assert.rejects(
    fetchPullRequestFiles({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      token: 'test-token',
      fetchImpl: failedPage.fetchImpl
    }),
    error => error instanceof IncompleteMetadataError && /page 2/.test(error.message)
  );

  const malformedEntry = createFakeGitHub({
    filePages: [[{ filename: 'src/main.js', additions: 2 }]]
  });
  await assert.rejects(
    fetchPullRequestFiles({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      token: 'test-token',
      fetchImpl: malformedEntry.fetchImpl
    }),
    error => error instanceof IncompleteMetadataError
  );

  const countMismatch = createFakeGitHub({
    pullRequestResponse: pullRequest({ changed_files: 2 }),
    filePages: [[file('src/main.js', 1, 1)]]
  });
  await assert.rejects(
    analyzePullRequest({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      fetchImpl: countMismatch.fetchImpl
    }),
    /incomplete/
  );

  const malformedPull = createFakeGitHub({
    pullRequestResponse: { state: 'open', head: { sha: HEAD_SHA }, labels: [] }
  });
  await assert.rejects(
    fetchPullRequest({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      token: 'test-token',
      fetchImpl: malformedPull.fetchImpl
    }),
    error => error instanceof IncompleteMetadataError
  );
});

test('stale head or closed PR aborts without writes', async () => {
  const staleHead = createFakeGitHub({
    pullRequestResponse: pullRequest({
      head: { sha: OTHER_SHA },
      labels: [{ name: 'size:XS' }]
    }),
    filePages: [[file('src/main.js', 5, 0)]]
  });
  await assert.rejects(
    runPullRequestMetadata({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      apply: true,
      fetchImpl: staleHead.fetchImpl
    }),
    StalePullRequestError
  );
  assert.equal(staleHead.calls.length, 1);
  assert.equal(staleHead.calls[0].method, 'GET');

  const closedPr = createFakeGitHub({
    pullRequestResponse: pullRequest({ state: 'closed' })
  });
  await assert.rejects(
    runPullRequestMetadata({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      apply: true,
      fetchImpl: closedPr.fetchImpl
    }),
    /not open/
  );
  assert.equal(closedPr.calls.length, 1);

  let prReads = 0;
  const race = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XS' }]
    }),
    filePages: [[file('src/main.js', 30, 0)]],
    onCall(call) {
      if (call.method === 'GET' && /\/pulls\/\d+$/.test(call.url)) {
        prReads += 1;
        if (prReads >= 3) {
          return jsonResponse(pullRequest({
            head: { sha: OTHER_SHA },
            changed_files: 1,
            labels: [{ name: 'size:XS' }]
          }));
        }
      }
      return null;
    }
  });
  await assert.rejects(
    runPullRequestMetadata({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      apply: true,
      fetchImpl: race.fetchImpl
    }),
    StalePullRequestError
  );
  assert.equal(race.calls.some(call => call.method !== 'GET'), false);
});

test('fork PR metadata is handled through GitHub API without executing PR code', async () => {
  const fork = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      head: {
        sha: HEAD_SHA,
        ref: 'attacker-branch',
        repo: { full_name: 'attacker/remanga-ext' }
      },
      base: { repo: { full_name: 'dev-leva1/remanga-ext' } },
      labels: [{ name: 'size:XS' }]
    }),
    filePages: [[file('src/main.js', 30, 0)]]
  });

  const result = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: fork.fetchImpl
  });

  assert.equal(result.applied, true);
  assert.deepEqual(fork.calls.map(call => call.method), ['GET', 'GET', 'GET', 'GET', 'DELETE', 'POST']);
  assert.equal(fork.calls.every(call => call.url.startsWith('https://api.github.com/repos/dev-leva1/remanga-ext/')), true);
});

test('dry-run and apply plans are idempotent and preserve manual labels', async () => {
  const dryRun = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XS' }, { name: 'enhancement' }]
    }),
    filePages: [[file('src/main.js', 30, 0)]]
  });
  const dryRunResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    fetchImpl: dryRun.fetchImpl
  });
  assert.equal(dryRunResult.mode, 'dry-run');
  assert.equal(dryRunResult.applied, false);
  assert.deepEqual(dryRunResult.plan.add, ['size:M']);
  assert.deepEqual(dryRunResult.plan.remove, ['size:XS']);
  assert.equal(dryRun.calls.some(call => call.method !== 'GET'), false);

  const replace = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XS' }, { name: 'size:XL' }, { name: 'enhancement' }]
    }),
    filePages: [[file('src/main.js', 30, 0)]]
  });
  const replaceResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: replace.fetchImpl
  });
  assert.equal(replaceResult.applied, true);
  const writes = replace.calls.filter(call => call.method !== 'GET');
  assert.deepEqual(writes.map(call => call.method), ['DELETE', 'DELETE', 'POST']);
  assert.deepEqual(writes.slice(0, 2).map(call => decodeURIComponent(call.url.split('/').pop())).sort(), ['size:XL', 'size:XS']);
  assert.match(writes[2].url, /\/issues\/42\/labels$/);
  assert.deepEqual(writes[2].body, { labels: ['size:M'] });
  assert.equal(writes.some(call => call.url.includes('enhancement')), false);

  const unrated = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XXL' }, { name: 'enhancement' }]
    }),
    filePages: [[file('dist/remanga-extension.user.js', 500, 0)]]
  });
  const unratedResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: unrated.fetchImpl
  });
  assert.equal(unratedResult.analysis.size.label, null);
  assert.equal(unratedResult.applied, true);
  const unratedWrites = unrated.calls.filter(call => call.method !== 'GET');
  assert.equal(unratedWrites.length, 1);
  assert.equal(unratedWrites[0].method, 'DELETE');
  assert.match(unratedWrites[0].url, /size%3AXXL$/);

  const repeat = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:M' }, { name: 'enhancement' }]
    }),
    filePages: [[file('src/main.js', 30, 0)]]
  });
  const repeatResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: repeat.fetchImpl
  });
  assert.equal(repeatResult.applied, false);
  assert.equal(repeatResult.plan.changed, false);
  assert.equal(repeat.calls.some(call => call.method !== 'GET'), false);
});

function writePermissions(source) {
  return source.split('\n')
    .map(line => line.replace(/#.*/, '').trim())
    .filter(line => /^[a-z-]+:\s*write$/.test(line))
    .sort();
}

test('trusted PR metadata workflow is default-branch only and dry-run by default', () => {
  const source = fs.readFileSync(path.join(workflowsDir, 'pr-metadata.yml'), 'utf8');

  assert.doesNotThrow(() => assertTrustedPrMetadataWorkflow(source, 'pr-metadata.yml'));
  assert.match(source, /pull_request_target:/);
  assert.match(source, /--dry-run/);
  assert.match(source, /--apply/);
  assert.match(source, /if: vars\.PR_METADATA_APPLY == 'true'/);
  assert.equal(source.includes('pull_request.head.ref'), false);
  assert.equal(source.includes('ref: ${{'), false);
  assert.deepEqual(writePermissions(source), ['pull-requests: write']);
  assert.match(source, /ref: main/);
  assert.equal((source.match(/ref: main/g) || []).length, (source.match(/uses: actions\/checkout@/g) || []).length);

  assert.throws(
    () => assertTrustedPrMetadataWorkflow(
      source.replace('ref: main', 'ref: ${{ github.event.pull_request.head.sha }}'),
      'pr-metadata.yml'
    ),
    /ref must not be an expression/
  );
  assert.throws(
    () => assertTrustedPrMetadataWorkflow(
      source.replace('persist-credentials: false', 'persist-credentials: true'),
      'pr-metadata.yml'
    ),
    /persist-credentials: true is forbidden/
  );
  assert.throws(
    () => assertTrustedPrMetadataWorkflow(
      source.replace('ref: main', 'ref: feature'),
      'pr-metadata.yml'
    ),
    /every checkout must use ref: main/
  );
  assert.throws(
    () => assertTrustedPrMetadataWorkflow(
      source.replace('ref: main', '# ref: main\n          ref: feature'),
      'pr-metadata.yml'
    ),
    /every checkout must use ref: main/
  );
  assert.throws(
    () => assertTrustedPrMetadataWorkflow(
      source.replace(
        'run: node scripts/ci/pr-metadata.js --dry-run',
        'run: |\n          echo ${{ github.event.pull_request.title }}'
      ),
      'pr-metadata.yml'
    ),
    /run steps must pass expressions through env/
  );
  const maliciousCheckout = fs.readFileSync(
    path.join(__dirname, 'fixtures', 'ci', 'malicious-pr-metadata-checkout.yml'),
    'utf8'
  );
  assert.throws(
    () => assertTrustedPrMetadataWorkflow(maliciousCheckout, 'malicious-pr-metadata-checkout.yml'),
    /checkout repository override is forbidden/
  );
  assert.throws(
    () => assertWorkflowPolicy(source, 'pr-metadata.yml'),
    /pull_request_target is forbidden/
  );
});
