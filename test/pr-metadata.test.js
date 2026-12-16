const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  SIZE_LABEL_DEFINITIONS,
  SIZE_THRESHOLDS,
  HIGH_RISK_LABEL_DEFINITION,
  REPORT_MARKER,
  BOT_LOGIN,
  IncompleteMetadataError,
  StalePullRequestError,
  selectSizeLabel,
  analyzePullRequestFiles,
  planSizeLabelChanges,
  planHighRiskLabelChanges,
  planMetadataLabelChanges,
  renderPullRequestReport,
  fetchPullRequest,
  fetchPullRequestFiles,
  fetchPullRequestComments,
  planReportComment,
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
  comments = [],
  workflowRuns = [],
  onCall
} = {}) {
  const state = {
    pullRequest: pullRequestResponse,
    filePages,
    comments: comments.map(comment => ({ ...comment })),
    workflowRuns,
    nextCommentId: Math.max(0, ...comments.map(comment => comment.id || 0)) + 1
  };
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

    if (method === 'GET' && /\/actions\/workflows\/pr-metadata\.yml\/runs\?/.test(url)) {
      return jsonResponse({ total_count: state.workflowRuns.length, workflow_runs: state.workflowRuns });
    }

    if (method === 'GET' && /\/issues\/\d+\/comments\?per_page=100&page=\d+$/.test(url)) {
      return jsonResponse(state.comments);
    }
    if (method === 'POST' && /\/issues\/\d+\/comments$/.test(url)) {
      const comment = {
        id: state.nextCommentId,
        body: call.body.body,
        user: { login: BOT_LOGIN, type: 'Bot' }
      };
      state.nextCommentId += 1;
      state.comments.push(comment);
      return jsonResponse(comment, { status: 201 });
    }
    const commentMatch = url.match(/\/issues\/comments\/(\d+)$/);
    if (method === 'PATCH' && commentMatch) {
      const comment = state.comments.find(item => item.id === Number(commentMatch[1]));
      if (!comment) {
        return jsonResponse({ message: 'not found' }, { status: 404 });
      }
      comment.body = call.body.body;
      return jsonResponse(comment);
    }
    if (method === 'DELETE' && commentMatch) {
      state.comments = state.comments.filter(item => item.id !== Number(commentMatch[1]));
      return jsonResponse(null, { status: 204 });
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

test('test declaration delta counts only test/ and feedback-bot/test/ declarations', () => {
  const analysis = analyzePullRequestFiles([
    file('test/main.test.js', 4, 3, {
      patch: [
        '@@ -1,5 +1,6 @@',
        '-beforeEach(() => {});',
        "-test('old', () => {});",
        "-describe.skip('old group', () => {});",
        "+test('new', () => {});",
        "+it('extra', () => {});",
        "+describe.only('group', () => {});",
        '+beforeEach(() => {});'
      ].join('\n')
    }),
    file('feedback-bot/test/bot.test.js', 1, 0, {
      patch: "@@ -1 +1,2 @@\n+test('bot', () => {});"
    }),
    file('test/fixtures/ci/sample.js', 2, 0, {
      patch: "@@ -0,0 +1,2 @@\n+test('fixture', () => {});\n+describe('fixture group', () => {});"
    }),
    file('dist/remanga-extension.user.js', 1, 0, {
      patch: "@@ -0,0 +1 @@\n+test('dist', () => {});"
    }),
    file('package-lock.json', 1, 0, {
      patch: "@@ -0,0 +1 @@\n+test('lockfile', () => {});"
    })
  ]);

  assert.deepEqual(analysis.testDelta, {
    added: 4,
    removed: 2,
    net: 2,
    files: 2,
    partial: false,
    missingPatchFiles: 0
  });
});

test('missing or truncated test patches are reported as partial and unknown', () => {
  const missing = analyzePullRequestFiles([
    file('test/main.test.js', 5, 2)
  ]);
  assert.equal(missing.testDelta.partial, true);
  assert.equal(missing.testDelta.missingPatchFiles, 1);
  assert.equal(missing.testDelta.added, 0);
  assert.equal(missing.testDelta.removed, 0);
  assert.match(renderPullRequestReport(missing), /Test delta:\*\* unknown \(partial patch; visible \+0 \/ -0/);

  const truncated = analyzePullRequestFiles([
    file('test/main.test.js', 10, 0, {
      patch: "@@ -1 +1,3 @@\n+test('visible', () => {});\n+const x = 1;"
    })
  ]);
  assert.equal(truncated.testDelta.partial, true);
  assert.equal(truncated.testDelta.missingPatchFiles, 0);
  assert.equal(truncated.testDelta.added, 1);
});

test('risk classifier uses versioned rules and ignores generated-only diffs', () => {
  const high = analyzePullRequestFiles([
    file('src/core/ApiClient.js', 1, 1),
    file('src/core/Config.js', 1, 0),
    file('feedback-bot/src/database/migrations/001.sql', 1, 0),
    file('.github/workflows/ci.yml', 1, 0)
  ]);
  assert.equal(high.risk.version, 1);
  assert.equal(high.risk.level, 'high');
  assert.deepEqual(high.risk.reasons.map(reason => reason.code), [
    'api-auth',
    'storage-migrations',
    'bot-db-security',
    'ci-release-build'
  ]);
  assert.deepEqual(high.risk.reasons[0].paths, ['src/core/ApiClient.js']);
  assert.deepEqual(high.risk.reasons[2].paths, ['feedback-bot/src/database/migrations/001.sql']);

  const renamedHighRisk = analyzePullRequestFiles([
    file('docs/api.md', 3, 1, {
      previous_filename: 'src/core/ApiClient.js',
      status: 'renamed'
    })
  ]);
  assert.equal(renamedHighRisk.risk.level, 'high');
  assert.deepEqual(renamedHighRisk.risk.reasons[0].paths, ['src/core/ApiClient.js']);

  const automation = analyzePullRequestFiles([
    file('src/features/ChapterManager.js', 2, 1),
    file('src/features/AutoCommenter.js', 1, 0),
    file('src/features/GuildHighlighter.js', 100, 0)
  ]);
  assert.equal(automation.risk.level, 'high');
  assert.deepEqual(automation.risk.reasons.map(reason => reason.code), ['automation-concurrency']);
  assert.deepEqual(automation.risk.reasons[0].paths, [
    'src/features/AutoCommenter.js',
    'src/features/ChapterManager.js'
  ]);

  const generatedOnly = analyzePullRequestFiles([
    file('dist/remanga-extension.user.js', 100, 50),
    file('package-lock.json', 100, 50)
  ]);
  assert.equal(generatedOnly.risk.level, 'none');
  assert.deepEqual(generatedOnly.risk.reasons, []);

  const testOnly = analyzePullRequestFiles([
    file('test/auth.test.js', 5, 0),
    file('docs/token-guide.md', 5, 0)
  ]);
  assert.equal(testOnly.risk.level, 'none');

  const pureRename = analyzePullRequestFiles([
    file('docs/api.md', 0, 0, {
      previous_filename: 'src/core/ApiClient.js',
      status: 'renamed'
    })
  ]);
  assert.equal(pureRename.risk.level, 'none');
});

test('high-risk label plan is add-only and never removes manual labels', () => {
  assert.equal(HIGH_RISK_LABEL_DEFINITION.name, 'high-risk');
  assert.match(HIGH_RISK_LABEL_DEFINITION.color, /^[0-9a-f]{6}$/);
  assert.match(HIGH_RISK_LABEL_DEFINITION.description, /not a security audit/i);

  const highRisk = {
    level: 'high',
    reasons: [{
      code: 'api-auth',
      label: 'API/Auth/Credentials',
      files: 1,
      paths: ['src/core/ApiClient.js']
    }]
  };
  const neutralRisk = { level: 'none', reasons: [] };

  const add = planHighRiskLabelChanges(['enhancement', 'size:M'], highRisk);
  assert.deepEqual(add.add, ['high-risk']);
  assert.equal(add.changed, true);

  const alreadyPresent = planHighRiskLabelChanges(['enhancement', 'high-risk'], highRisk);
  assert.deepEqual(alreadyPresent.add, []);
  assert.equal(alreadyPresent.changed, false);

  const manualOnNeutral = planHighRiskLabelChanges(['enhancement', 'high-risk'], neutralRisk);
  assert.deepEqual(manualOnNeutral.add, []);
  assert.equal(manualOnNeutral.changed, false);

  assert.throws(
    () => planHighRiskLabelChanges([], { level: 'high' }),
    /missing reasons/
  );
  assert.throws(
    () => planHighRiskLabelChanges([], { level: 'high', reasons: [{ code: 'api-auth' }] }),
    /malformed reason/
  );
  assert.throws(
    () => planHighRiskLabelChanges([], { level: 'none', reasons: highRisk.reasons }),
    /inconsistent level/
  );

  const combined = planMetadataLabelChanges(
    ['enhancement', 'size:XS'],
    { size: { label: 'size:M' }, risk: highRisk }
  );
  assert.deepEqual(combined.add, ['size:M', 'high-risk']);
  assert.deepEqual(combined.remove, ['size:XS']);
  assert.deepEqual(combined.preserved, ['enhancement']);
});

test('high-risk label is planned in dry-run and applied only to high-risk PRs', async () => {
  const dryRun = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XS' }, { name: 'enhancement' }]
    }),
    filePages: [[file('src/core/ApiClient.js', 5, 0)]]
  });
  const dryRunResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    fetchImpl: dryRun.fetchImpl
  });
  assert.deepEqual(dryRunResult.plan.add, ['high-risk']);
  assert.deepEqual(dryRunResult.plan.remove, []);
  assert.equal(dryRun.calls.some(call => call.method !== 'GET'), false);

  const apply = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XS' }, { name: 'enhancement' }]
    }),
    filePages: [[file('src/core/ApiClient.js', 5, 0)]]
  });
  const applyResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: apply.fetchImpl
  });
  assert.equal(applyResult.appliedLabels, true);
  const writes = apply.calls.filter(call => call.method !== 'GET');
  assert.deepEqual(writes.map(call => call.method), ['POST']);
  assert.match(writes[0].url, /\/issues\/42\/labels$/);
  assert.deepEqual(writes[0].body, { labels: ['high-risk'] });

  const repeat = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XS' }, { name: 'enhancement' }, { name: 'high-risk' }]
    }),
    filePages: [[file('src/core/ApiClient.js', 5, 0)]]
  });
  const repeatResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: repeat.fetchImpl
  });
  assert.equal(repeatResult.plan.changed, false);
  assert.equal(repeat.calls.some(call => call.method !== 'GET'), false);

  const manualHighRisk = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:XS' }, { name: 'enhancement' }, { name: 'high-risk' }]
    }),
    filePages: [[file('src/main.js', 5, 0)]]
  });
  const manualResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: manualHighRisk.fetchImpl
  });
  assert.equal(manualResult.plan.changed, false);
  assert.equal(manualHighRisk.calls.some(call => call.method !== 'GET'), false);

  const generatedOnly = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'enhancement' }]
    }),
    filePages: [[file('dist/remanga-extension.user.js', 500, 0)]]
  });
  const generatedResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    fetchImpl: generatedOnly.fetchImpl
  });
  assert.deepEqual(generatedResult.plan.add, []);
  assert.equal(generatedOnly.calls.some(call => call.method !== 'GET'), false);
});

test('stale or incomplete metadata prevents high-risk label writes', async () => {
  const stale = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      head: { sha: OTHER_SHA },
      labels: [{ name: 'enhancement' }]
    }),
    filePages: [[file('src/core/Config.js', 5, 0)]]
  });
  await assert.rejects(
    runPullRequestMetadata({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      apply: true,
      fetchImpl: stale.fetchImpl
    }),
    StalePullRequestError
  );
  assert.equal(stale.calls.some(call => call.method !== 'GET'), false);

  const incomplete = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 2,
      labels: [{ name: 'enhancement' }]
    }),
    filePages: [[file('src/core/Config.js', 5, 0)]]
  });
  await assert.rejects(
    runPullRequestMetadata({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      apply: true,
      fetchImpl: incomplete.fetchImpl
    }),
    IncompleteMetadataError
  );
  assert.equal(incomplete.calls.some(call => call.method !== 'GET'), false);
});

test('report output snapshot includes marker, categories, components, size, test delta and risk', () => {
  const files = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ci', 'pr-report-files.json'), 'utf8'));
  const analysis = analyzePullRequestFiles(files);
  const expected = [
    REPORT_MARKER,
    '## PR triage report (advisory)',
    '',
    '> Advisory report, not a merge gate. Generated from trusted GitHub metadata; no PR code executed.',
    '',
    '**Size:** size:XS (6 meaningful lines; basis: production; zero noise: no)',
    '**Risk:** high — API/Auth/Credentials (api-auth, 1 file: `src/core/ApiClient.js`); Storage/Migrations (storage-migrations, 1 file: `feedback-bot/src/database/migrations/001_add.sql`); Feedback-bot DB/Security (bot-db-security, 1 file: `feedback-bot/src/database/migrations/001_add.sql`) (rules v1)',
    '**Test delta:** +2 / -1 / net +1 (declarations only, not coverage)',
    '',
    '### Categories',
    '',
    '| Category | Files | Added | Deleted | Churn |',
    '| --- | ---: | ---: | ---: | ---: |',
    '| production | 1 | 3 | 1 | 4 |',
    '| tests | 1 | 2 | 1 | 3 |',
    '| docs | 0 | 0 | 0 | 0 |',
    '| lockfiles | 0 | 0 | 0 | 0 |',
    '| generated | 1 | 20 | 10 | 30 |',
    '| migrations | 1 | 2 | 0 | 2 |',
    '',
    '### Components',
    '',
    '| Component | Files | Churn |',
    '| --- | ---: | ---: |',
    '| core | 1 | 4 |',
    '| feedback-bot | 1 | 2 |',
    '| generated | 1 | 30 |',
    '| tests | 1 | 3 |',
    ''
  ].join('\n');
  assert.equal(renderPullRequestReport(analysis), expected);
});

test('sticky comment publishes once, updates only bot marker comment, and is idempotent', async () => {
  const first = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      labels: [{ name: 'size:M' }],
      title: '<script>alert(1)</script>',
      body: '<!-- remanga-ext:pr-report:v1 --> untrusted PR body'
    }),
    filePages: [[file('src/main.js', 30, 0)]]
  });

  const dryRun = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    includeReport: true,
    fetchImpl: first.fetchImpl
  });
  assert.equal(dryRun.mode, 'dry-run');
  assert.equal(dryRun.applied, false);
  assert.equal(dryRun.commentPlan.action, 'create');
  assert.match(dryRun.report, new RegExp(REPORT_MARKER));
  assert.equal(dryRun.report.includes('<script>'), false);
  assert.equal(dryRun.report.includes('untrusted PR body'), false);
  assert.equal(first.calls.some(call => call.method !== 'GET'), false);

  const applied = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    includeReport: true,
    fetchImpl: first.fetchImpl
  });
  assert.equal(applied.appliedComment, true);
  assert.equal(applied.appliedLabels, false);
  assert.equal(first.state.comments.length, 1);
  assert.equal(first.state.comments[0].body, applied.report);
  assert.equal(first.state.comments[0].user.login, BOT_LOGIN);
  const postCalls = first.calls.filter(call => call.method === 'POST' && /\/issues\/42\/comments$/.test(call.url));
  assert.equal(postCalls.length, 1);

  const callsBeforeRepeat = first.calls.length;
  const repeat = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    includeReport: true,
    fetchImpl: first.fetchImpl
  });
  assert.equal(repeat.applied, false);
  assert.equal(repeat.commentPlan.action, 'noop');
  assert.equal(first.calls.slice(callsBeforeRepeat).some(call => call.method !== 'GET'), false);
});

test('duplicate bot markers are deduplicated and human marker comments are untouched', async () => {
  const desiredBody = `${REPORT_MARKER}\nreport\n`;
  const initialComments = [
    { id: 1, body: `${REPORT_MARKER}\nold\n`, user: { login: BOT_LOGIN, type: 'Bot' } },
    { id: 2, body: `${REPORT_MARKER}\nold duplicate\n`, user: { login: BOT_LOGIN, type: 'Bot' } },
    { id: 3, body: `${REPORT_MARKER}\nhuman copy\n`, user: { login: 'maintainer', type: 'User' } }
  ];
  const plan = planReportComment({ comments: initialComments, desiredBody });
  assert.equal(plan.action, 'update');
  assert.equal(plan.targetId, 1);
  assert.deepEqual(plan.deleteIds, [2]);
  assert.equal(plan.bodyChanged, true);
  assert.equal(plan.changed, true);

  const github = createFakeGitHub({
    pullRequestResponse: pullRequest({ changed_files: 1, labels: [{ name: 'size:M' }] }),
    filePages: [[file('src/main.js', 30, 0)]],
    comments: initialComments
  });
  const result = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    includeReport: true,
    fetchImpl: github.fetchImpl
  });

  assert.equal(result.appliedComment, true);
  const writes = github.calls.filter(call => call.method !== 'GET');
  assert.deepEqual(writes.map(call => call.method), ['PATCH', 'DELETE']);
  assert.match(writes[0].url, /\/issues\/comments\/1$/);
  assert.match(writes[1].url, /\/issues\/comments\/2$/);
  assert.equal(github.state.comments.length, 2);
  assert.equal(github.state.comments.find(comment => comment.id === 1).body, result.report);
  assert.equal(github.state.comments.find(comment => comment.id === 3).body, `${REPORT_MARKER}\nhuman copy\n`);
});

test('stale head and comment API errors abort report writes', async () => {
  const stale = createFakeGitHub({
    pullRequestResponse: pullRequest({
      changed_files: 1,
      head: { sha: OTHER_SHA },
      labels: [{ name: 'size:XS' }]
    }),
    filePages: [[file('src/main.js', 30, 0)]]
  });
  await assert.rejects(
    runPullRequestMetadata({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      apply: true,
      includeReport: true,
      fetchImpl: stale.fetchImpl
    }),
    StalePullRequestError
  );
  assert.equal(stale.calls.some(call => call.method !== 'GET'), false);

  let commentReads = 0;
  const race = createFakeGitHub({
    pullRequestResponse: pullRequest({ changed_files: 1, labels: [{ name: 'size:M' }] }),
    filePages: [[file('src/main.js', 30, 0)]],
    onCall(call) {
      if (call.method === 'GET' && /\/issues\/42\/comments/.test(call.url)) {
        commentReads += 1;
        if (commentReads === 2) {
          return jsonResponse([]);
        }
      }
      if (call.method === 'GET' && /\/pulls\/42$/.test(call.url) && commentReads > 0) {
        return jsonResponse(pullRequest({
          changed_files: 1,
          head: { sha: OTHER_SHA },
          labels: [{ name: 'size:M' }]
        }));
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
      includeReport: true,
      fetchImpl: race.fetchImpl
    }),
    StalePullRequestError
  );
  assert.equal(race.calls.some(call => call.method !== 'GET'), false);

  const staleRun = createFakeGitHub({
    pullRequestResponse: pullRequest({ changed_files: 1, labels: [{ name: 'size:M' }] }),
    filePages: [[file('src/main.js', 30, 0)]],
    workflowRuns: [{ id: 100 }, { id: 200 }]
  });
  await assert.rejects(
    runPullRequestMetadata({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      expectedHeadSha: HEAD_SHA,
      token: 'test-token',
      apply: true,
      includeReport: true,
      runId: 100,
      fetchImpl: staleRun.fetchImpl
    }),
    error => error instanceof StalePullRequestError && /newer run 200/.test(error.message)
  );
  assert.equal(staleRun.calls.some(call => call.method !== 'GET'), false);

  const currentRun = createFakeGitHub({
    pullRequestResponse: pullRequest({ changed_files: 1, labels: [{ name: 'size:M' }] }),
    filePages: [[file('src/main.js', 30, 0)]],
    workflowRuns: [{ id: 100 }, { id: 200 }]
  });
  const currentRunResult = await runPullRequestMetadata({
    repository: 'dev-leva1/remanga-ext',
    pullNumber: 42,
    expectedHeadSha: HEAD_SHA,
    token: 'test-token',
    apply: true,
    includeReport: true,
    runId: 200,
    fetchImpl: currentRun.fetchImpl
  });
  assert.equal(currentRunResult.appliedComment, true);

  const malformed = createFakeGitHub({
    pullRequestResponse: pullRequest({ changed_files: 1, labels: [{ name: 'size:M' }] }),
    filePages: [[file('src/main.js', 30, 0)]],
    onCall(call) {
      if (call.method === 'GET' && /\/issues\/42\/comments/.test(call.url)) {
        return jsonResponse([{ id: 'bad' }]);
      }
      return null;
    }
  });
  await assert.rejects(
    fetchPullRequestComments({
      repository: 'dev-leva1/remanga-ext',
      pullNumber: 42,
      token: 'test-token',
      fetchImpl: malformed.fetchImpl
    }),
    IncompleteMetadataError
  );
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
  assert.equal(source.includes('pull_request.title'), false);
  assert.equal(source.includes('pull_request.body'), false);
  assert.equal(source.includes('ref: ${{'), false);
  assert.deepEqual(writePermissions(source), ['pull-requests: write']);
  assert.match(source, /actions: read/);
  assert.match(source, /GITHUB_RUN_ID: \$\{\{ github\.run_id \}\}/);
  assert.match(source, /ref: main/);
  assert.equal((source.match(/ref: main/g) || []).length, (source.match(/uses: actions\/checkout@/g) || []).length);
  assert.equal((source.match(/scripts\/ci\/pr-metadata\.js/g) || []).length, 2);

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
