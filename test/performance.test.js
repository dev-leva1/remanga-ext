const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  DEFAULT_BUDGETS_PATH,
  DEFAULT_BASELINE_PATH,
  ROOT,
  STATUS,
  validateBudgets,
  loadBudgets,
  computeStats,
  evaluateScenario,
  evaluateBuild,
  diffBaseline,
  buildSummary,
  buildReport,
  renderMarkdown,
  shouldFail,
  createBaselineFromReport,
  parseArgs,
  runPerformance
} = require('../scripts/performance.js');
const { routeFragmentKey } = require('../scripts/performance/browser.js');

const budgetFixture = {
  version: 1,
  mode: 'report-only',
  samples: 3,
  notes: 'test fixture',
  build: {
    rawBytes: { aggregate: 'max', max: 100, reason: 'test build budget' },
    gzipBytes: { aggregate: 'max', max: 50, reason: 'test build budget' }
  },
  scenarios: {
    demo: {
      metrics: {
        initMs: { aggregate: 'p95', max: 100, reason: 'test time budget' },
        leaks: { aggregate: 'max', max: 0, reason: 'test leak budget' }
      }
    }
  }
};

function validBuildMetrics() {
  return { rawBytes: 80, gzipBytes: 30 };
}

function validDemoSamples(count = 3) {
  return Array.from({ length: count }, () => ({
    metrics: {
      initMs: 20,
      leaks: 0
    }
  }));
}

function fullRawSamples(budgets) {
  const scenarios = {};
  for (const [scenarioName, scenarioBudget] of Object.entries(budgets.scenarios)) {
    scenarios[scenarioName] = Array.from({ length: budgets.samples }, () => {
      const metrics = {};
      for (const [metric, entry] of Object.entries(scenarioBudget.metrics)) {
        metrics[metric] = entry.max === 0 ? 0 : Math.min(entry.max, 1);
      }
      return { metrics };
    });
  }
  return scenarios;
}

test('performance budgets cover every measured metric and accept the recorded baseline', () => {
  const budgets = loadBudgets(DEFAULT_BUDGETS_PATH);
  const baseline = JSON.parse(fs.readFileSync(DEFAULT_BASELINE_PATH, 'utf8'));

  assert.equal(budgets.version, 1);
  assert.equal(budgets.mode, 'report-only');
  assert.ok(Number.isInteger(budgets.samples) && budgets.samples > 0);
  assert.match(budgets.notes, /baseline/);

  assert.equal(baseline.schemaVersion, 1);
  assert.equal(baseline.samples, budgets.samples);
  assert.match(baseline.commit, /^[0-9a-f]{40}$/);
  assert.match(baseline.capturedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(baseline.environment.node, /^v\d+\./);
  assert.equal(typeof baseline.environment.platform, 'string');
  assert.equal(baseline.environment.samples, budgets.samples);
  assert.equal(baseline.environment.instrumentation, 'harness-only (fixture injection); production userscript is not instrumented');
  assert.ok(baseline.environment.browser && baseline.environment.browser.product);
  assert.ok(baseline.environment.cpuModel);
  assert.ok(baseline.environment.cpuCount > 0);
  assert.ok(baseline.environment.totalMemoryBytes > 0);

  assert.deepEqual(
    Object.keys(budgets.scenarios).sort(),
    Object.keys(baseline.scenarios).sort(),
    'budgets must declare exactly the baseline scenarios'
  );

  for (const [scenarioName, scenarioBudget] of Object.entries(budgets.scenarios)) {
    assert.ok(baseline.scenarios[scenarioName], `baseline missing scenario ${scenarioName}`);
    assert.deepEqual(
      Object.keys(scenarioBudget.metrics).sort(),
      Object.keys(baseline.scenarios[scenarioName].metrics).sort(),
      `budgets must cover every measured baseline metric in ${scenarioName}`
    );
    for (const [metric, entry] of Object.entries(scenarioBudget.metrics)) {
      const baselineMetric = baseline.scenarios[scenarioName].metrics[metric];
      assert.ok(baselineMetric, `baseline missing ${scenarioName}.${metric}`);
      assert.ok(typeof entry.reason === 'string' && entry.reason.length > 10);
      assert.ok(baselineMetric[entry.aggregate] <= entry.max,
        `${scenarioName}.${metric} baseline ${entry.aggregate} ${baselineMetric[entry.aggregate]} exceeds budget ${entry.max}`);
    }
  }

  for (const metric of ['rawBytes', 'gzipBytes']) {
    assert.ok(budgets.build[metric].reason.length > 10);
    assert.ok(baseline.build[metric] <= budgets.build[metric].max);
  }

  assert.doesNotThrow(() => validateBudgets(budgets));
  assert.throws(() => validateBudgets({ ...budgetFixture, version: 2 }), /версия/);
  assert.throws(() => validateBudgets({ ...budgetFixture, samples: 0 }), /samples/);
  assert.throws(() => validateBudgets({
    ...budgetFixture,
    scenarios: { demo: { metrics: { initMs: { aggregate: 'p95', max: 100, reason: '' } } } }
  }), /reason/);
});

test('computeStats calculates median and p95 and rejects missing or invalid values', () => {
  assert.deepEqual(computeStats([1, 2, 3, 4, 5]), {
    count: 5,
    min: 1,
    median: 3,
    p95: 4.8,
    max: 5
  });
  assert.equal(computeStats([]), null);
  assert.equal(computeStats([1, 2, NaN]), null);
  assert.equal(computeStats(['1']), null);
});

test('evaluateScenario passes valid samples within budgets', () => {
  const result = evaluateScenario('demo', validDemoSamples(), budgetFixture.scenarios.demo, 3);
  assert.equal(result.status, 'pass');
  assert.equal(result.samplesObserved, 3);
  assert.equal(result.samplesExpected, 3);
  assert.equal(result.metrics.initMs.stats.median, 20);
  assert.deepEqual(result.checks.map(check => check.status), ['pass', 'pass']);
  assert.deepEqual(result.errors, []);
});

test('evaluateScenario reports over-budget metrics without marking them pass', () => {
  const samples = validDemoSamples().map(sample => ({
    metrics: { ...sample.metrics, initMs: 150 }
  }));
  const result = evaluateScenario('demo', samples, budgetFixture.scenarios.demo, 3);
  assert.equal(result.status, 'over-budget');
  const check = result.checks.find(item => item.metric === 'initMs');
  assert.equal(check.status, 'over-budget');
  assert.equal(check.actual, 150);
});

test('evaluateScenario reports missing metrics and partial samples as missing-data', () => {
  const missing = evaluateScenario('demo', [
    { metrics: { initMs: 20 } },
    { metrics: { initMs: 25 } },
    { metrics: { initMs: 30 } }
  ], budgetFixture.scenarios.demo, 3);
  assert.equal(missing.status, 'missing-data');
  const leakCheck = missing.checks.find(item => item.metric === 'leaks');
  assert.equal(leakCheck.status, 'missing-data');
  assert.equal(leakCheck.actual, null);
  assert.equal(missing.metrics.leaks.stats, null);

  const partial = evaluateScenario('demo', [
    { metrics: { initMs: 20, leaks: 0 } },
    { metrics: { initMs: 25 } },
    { metrics: { initMs: 30, leaks: 0 } }
  ], budgetFixture.scenarios.demo, 3);
  assert.equal(partial.status, 'missing-data');
  assert.equal(partial.metrics.leaks.incomplete, true);
  assert.equal(partial.metrics.leaks.sampleCount, 2);
  assert.equal(partial.metrics.leaks.expectedSamples, 3);
  assert.equal(partial.checks.find(item => item.metric === 'leaks').status, 'missing-data');

  const invalid = evaluateScenario('demo', [
    { metrics: { initMs: 20, leaks: 'not-a-number' } },
    { metrics: { initMs: 25, leaks: 0 } },
    { metrics: { initMs: 30, leaks: 0 } }
  ], budgetFixture.scenarios.demo, 3);
  assert.equal(invalid.status, 'missing-data');
  assert.equal(invalid.metrics.leaks.invalidSamples, 1);
});

test('evaluateScenario treats fewer samples than configured as missing-data', () => {
  const result = evaluateScenario('demo', validDemoSamples(1), budgetFixture.scenarios.demo, 3);
  assert.equal(result.status, STATUS.MISSING_DATA);
  assert.equal(result.samplesObserved, 1);
  assert.equal(result.samplesExpected, 3);
  assert.equal(result.metrics.initMs.incomplete, true);
  assert.equal(result.metrics.initMs.missingSamples, 2);
  assert.equal(result.checks.every(check => check.status === STATUS.MISSING_DATA), true);
});

test('evaluateScenario reports scenario failures instead of masking them as pass', () => {
  const result = evaluateScenario('demo', [
    { error: 'fixture failed' },
    { error: 'fixture failed' },
    { error: 'fixture failed' }
  ], budgetFixture.scenarios.demo, 3);
  assert.equal(result.status, 'error');
  assert.equal(result.errors.length, 3);
  assert.equal(result.errors[0].message, 'fixture failed');
  assert.equal(result.checks.every(check => check.status === 'missing-data'), true);

  const summary = buildSummary({
    mode: 'report-only',
    build: { checks: [] },
    scenarios: { demo: result }
  });
  assert.equal(summary.status, 'error');
  assert.equal(summary.errors.length, 3);
  assert.notEqual(summary.status, 'pass');
});

test('evaluateBuild reports missing artifact metrics as missing-data', () => {
  const result = evaluateBuild({ rawBytes: null, gzipBytes: 20 }, budgetFixture.build);
  assert.equal(result.status, 'missing-data');
  assert.equal(result.checks.find(check => check.metric === 'rawBytes').status, 'missing-data');

  const over = evaluateBuild({ rawBytes: 200, gzipBytes: 20 }, budgetFixture.build);
  assert.equal(over.status, 'over-budget');
});

test('baseline diff reports deltas and missing baseline metrics explicitly', () => {
  const report = buildReport({
    rawSamples: { demo: validDemoSamples(3) },
    budgets: { ...budgetFixture, scenarios: { demo: budgetFixture.scenarios.demo } },
    buildMetrics: validBuildMetrics()
  });
  const baseline = createBaselineFromReport(report);
  const changed = buildReport({
    rawSamples: {
      demo: validDemoSamples(3).map(sample => ({ metrics: { ...sample.metrics, initMs: 30 } }))
    },
    budgets: { ...budgetFixture, scenarios: { demo: budgetFixture.scenarios.demo } },
    buildMetrics: { rawBytes: 96, gzipBytes: 30 }
  });
  const diff = diffBaseline(changed, baseline, 'baseline.json');
  assert.equal(diff.available, true);
  assert.equal(diff.build.rawBytes.delta, 16);
  assert.equal(diff.build.rawBytes.deltaPct, 20);
  assert.equal(diff.scenarios.demo.initMs.median.delta, 10);
  assert.equal(diff.scenarios.demo.initMs.median.deltaPct, 50);

  const missingBaseline = diffBaseline(changed, {
    ...baseline,
    scenarios: { demo: { metrics: { initMs: baseline.scenarios.demo.metrics.initMs } } }
  });
  assert.deepEqual(missingBaseline.missingBaseline, ['demo.leaks']);

  const missingCurrent = diffBaseline(report, {
    ...baseline,
    scenarios: {
      demo: {
        metrics: {
          ...baseline.scenarios.demo.metrics,
          removedMetric: { count: 1, min: 1, median: 1, p95: 1, max: 1 }
        }
      }
    }
  });
  assert.deepEqual(missingCurrent.missingCurrent, ['demo.removedMetric']);

  const unavailable = diffBaseline(report, { schemaVersion: 99 });
  assert.equal(unavailable.available, false);
  assert.match(unavailable.error, /версия/);

  const zeroBaseline = {
    ...baseline,
    build: { ...baseline.build, rawBytes: 0 }
  };
  const zeroReport = buildReport({
    rawSamples: { demo: validDemoSamples(3) },
    budgets: { ...budgetFixture, scenarios: { demo: budgetFixture.scenarios.demo } },
    buildMetrics: { rawBytes: 80, gzipBytes: 30 }
  });
  const zeroDiff = diffBaseline(zeroReport, zeroBaseline);
  assert.equal(zeroDiff.build.rawBytes.deltaPct, null);
  const zeroMarkdown = renderMarkdown({ ...zeroReport, baseline: zeroDiff });
  assert.match(zeroMarkdown, /\+∞/);
});

test('report summary and renderMarkdown expose pass, over-budget and missing data', () => {
  const budgets = {
    ...budgetFixture,
    build: budgetFixture.build,
    scenarios: { demo: budgetFixture.scenarios.demo }
  };
  const passing = buildReport({
    rawSamples: { demo: validDemoSamples() },
    budgets,
    buildMetrics: validBuildMetrics()
  });
  assert.equal(passing.summary.status, 'pass');
  assert.equal(shouldFail(passing), false);
  const markdown = renderMarkdown(passing);
  assert.match(markdown, /## Build size/);
  assert.match(markdown, /## Missing data and errors/);
  assert.match(markdown, /Status: \*\*pass\*\*/);
  assert.match(markdown, /none/);

  const overSamples = { demo: validDemoSamples().map(sample => ({ metrics: { ...sample.metrics, initMs: 200 } })) };
  const overReportOnly = buildReport({
    rawSamples: overSamples,
    budgets,
    mode: 'report-only',
    buildMetrics: validBuildMetrics()
  });
  assert.equal(overReportOnly.summary.status, 'over-budget');
  assert.equal(overReportOnly.summary.advisory, true);
  assert.equal(shouldFail(overReportOnly), false);
  assert.deepEqual(overReportOnly.summary.overBudget, ['demo.initMs']);

  const overEnforce = buildReport({
    rawSamples: overSamples,
    budgets,
    mode: 'enforce',
    buildMetrics: validBuildMetrics()
  });
  assert.equal(overEnforce.summary.status, 'over-budget');
  assert.equal(overEnforce.summary.advisory, false);
  assert.equal(shouldFail(overEnforce), true);

  const missing = buildReport({
    rawSamples: { demo: validDemoSamples().map(sample => ({ metrics: { initMs: sample.metrics.initMs } })) },
    budgets,
    buildMetrics: validBuildMetrics()
  });
  assert.equal(missing.summary.status, 'missing-data');
  assert.deepEqual(missing.summary.missingMetrics, ['demo.leaks']);
  assert.equal(shouldFail(missing), true);
  assert.match(renderMarkdown(missing), /demo\.leaks: missing data/);
});

test('runPerformance handles harness failure and missing metrics without passing', async () => {
  const failingRunner = async ({ samples, scenarios }) => ({
    browser: { product: 'TestBrowser' },
    samples: Object.fromEntries(scenarios.map(name => [
      name,
      Array.from({ length: samples }, () => ({ error: 'browser launch failed' }))
    ]))
  });
  const failureResult = await runPerformance({
    runner: failingRunner,
    writeOutput: false
  });
  assert.equal(failureResult.report.summary.status, 'error');
  assert.equal(failureResult.shouldFail, true);
  assert.match(failureResult.report.summary.errors[0], /browser launch failed/);
  assert.equal(failureResult.report.summary.missingMetrics.length > 0, true);

  const budgets = loadBudgets(DEFAULT_BUDGETS_PATH);
  const partialRunner = async () => {
    const samples = fullRawSamples(budgets);
    delete samples.navigation[0].metrics.duplicateUiElements;
    return { browser: { product: 'TestBrowser' }, samples };
  };
  const partialResult = await runPerformance({
    runner: partialRunner,
    writeOutput: false
  });
  assert.equal(partialResult.report.summary.status, 'missing-data');
  assert.ok(partialResult.report.summary.missingMetrics.includes('navigation.duplicateUiElements'));
  assert.equal(partialResult.shouldFail, true);

  const truncatedRunner = async ({ samples: requestedSamples }) => {
    const samples = fullRawSamples(budgets);
    for (const scenarioName of Object.keys(samples)) {
      samples[scenarioName] = samples[scenarioName].slice(0, 1);
    }
    assert.ok(requestedSamples > 1);
    return { browser: { product: 'TestBrowser' }, samples };
  };
  const truncatedResult = await runPerformance({
    runner: truncatedRunner,
    writeOutput: false
  });
  assert.equal(truncatedResult.report.summary.status, STATUS.MISSING_DATA);
  assert.ok(truncatedResult.report.summary.missingMetrics.includes('navigation.initMs'));
  assert.equal(truncatedResult.shouldFail, true);

  const passingRunner = async () => ({
    browser: { product: 'TestBrowser' },
    samples: fullRawSamples(budgets)
  });
  const passingResult = await runPerformance({
    runner: passingRunner,
    writeOutput: false
  });
  assert.equal(passingResult.report.summary.status, 'pass');
  assert.equal(passingResult.report.baseline.available, true);
  assert.equal(passingResult.shouldFail, false);
});

test('routeFragmentKey maps every fixture route to a unique fragment key', () => {
  const routes = {
    '/manga/test-title/chapters': 'chapters',
    '/user/42/about': 'profile',
    '/forum': 'forum',
    '/guild/top': 'guild-top',
    '/manga/test-title/1': 'reader',
    '/manga/test-title': 'title',
    '/catalog': 'catalog'
  };
  for (const [pathname, expected] of Object.entries(routes)) {
    assert.equal(routeFragmentKey(pathname), expected, pathname);
  }
});

test('CLI arguments are validated', () => {
  const options = parseArgs(['--samples', '3', '--enforce', '--output-dir', '/tmp/perf-test']);
  assert.equal(options.samples, 3);
  assert.equal(options.enforce, true);
  assert.equal(options.outputDir, '/tmp/perf-test');
  assert.throws(() => parseArgs(['--samples', '0']), /samples/);
  assert.throws(() => parseArgs(['--unknown']), /Неизвестный аргумент/);
});

test('performance instrumentation stays out of the production userscript', () => {
  const dist = fs.readFileSync(path.join(ROOT, 'dist', 'remanga-extension.user.js'), 'utf8');
  const srcFiles = [];
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath);
      } else if (entry.name.endsWith('.js')) {
        srcFiles.push(entryPath);
      }
    }
  };
  walk(path.join(ROOT, 'src'));

  assert.equal(dist.includes('__perf'), false);
  assert.equal(dist.includes('__perfScenarios'), false);
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(content.includes('__perf'), false, `${file} must not depend on performance harness`);
  }

  const fixtureDir = path.join(ROOT, 'test', 'fixtures', 'performance');
  const fixtureHtml = fs.readFileSync(path.join(fixtureDir, 'fixture.html'), 'utf8');
  assert.match(fixtureHtml, /instrumentation\.js[\s\S]*remanga-extension\.user\.js[\s\S]*scenarios\.js/);
  assert.match(fs.readFileSync(path.join(fixtureDir, 'instrumentation.js'), 'utf8'), /window\.__perf/);
});
