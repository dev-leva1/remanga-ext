const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEFAULT_BUDGETS_PATH = path.join(__dirname, 'performance', 'budgets.json');
const DEFAULT_BASELINE_PATH = path.join(__dirname, 'performance', 'baseline.json');
const DEFAULT_OUTPUT_DIR = path.join(ROOT, 'artifacts', 'performance');
const DIST_PATH = path.join(ROOT, 'dist', 'remanga-extension.user.js');
const SCHEMA_VERSION = 1;
const ALLOWED_AGGREGATES = new Set(['median', 'p95', 'max', 'min']);

function readJson(filePath, label) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Не удалось прочитать ${label} ${filePath}: ${error.message}`, { cause: error });
  }
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Некорректный JSON в ${label} ${filePath}: ${error.message}`, { cause: error });
  }
}

function validateBudgetEntry(entry, label) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`${label}: бюджет должен быть объектом`);
  }
  if (typeof entry.max !== 'number' || !Number.isFinite(entry.max) || entry.max < 0) {
    throw new Error(`${label}: max должен быть неотрицательным числом`);
  }
  if (typeof entry.aggregate !== 'string' || !ALLOWED_AGGREGATES.has(entry.aggregate)) {
    throw new Error(`${label}: aggregate должен быть одним из ${[...ALLOWED_AGGREGATES].join(', ')}`);
  }
  if (typeof entry.reason !== 'string' || entry.reason.trim().length === 0) {
    throw new Error(`${label}: нужна причина порога (reason)`);
  }
  return {
    aggregate: entry.aggregate,
    max: entry.max,
    reason: entry.reason.trim()
  };
}

function validateBudgets(budgets) {
  if (!budgets || typeof budgets !== 'object' || Array.isArray(budgets)) {
    throw new Error('Budgets должен быть объектом');
  }
  if (budgets.version !== SCHEMA_VERSION) {
    throw new Error(`Неподдерживаемая версия budgets: ${budgets.version}`);
  }
  if (!Number.isInteger(budgets.samples) || budgets.samples < 1) {
    throw new Error('Budgets.samples должен быть целым числом больше 0');
  }
  if (!['report-only', 'enforce'].includes(budgets.mode)) {
    throw new Error('Budgets.mode должен быть report-only или enforce');
  }
  if (!budgets.build || typeof budgets.build !== 'object' || Array.isArray(budgets.build)) {
    throw new Error('Budgets.build обязателен');
  }
  if (!budgets.scenarios || typeof budgets.scenarios !== 'object' || Array.isArray(budgets.scenarios)) {
    throw new Error('Budgets.scenarios обязателен');
  }

  const normalized = {
    version: budgets.version,
    mode: budgets.mode,
    samples: budgets.samples,
    notes: typeof budgets.notes === 'string' ? budgets.notes : '',
    build: {},
    scenarios: {}
  };

  for (const metric of ['rawBytes', 'gzipBytes']) {
    normalized.build[metric] = validateBudgetEntry(budgets.build[metric], `budgets.build.${metric}`);
  }

  const scenarioNames = Object.keys(budgets.scenarios);
  if (scenarioNames.length === 0) {
    throw new Error('Budgets.scenarios не должен быть пустым');
  }
  for (const scenario of scenarioNames) {
    const scenarioBudget = budgets.scenarios[scenario];
    if (!scenarioBudget || typeof scenarioBudget !== 'object' || Array.isArray(scenarioBudget)) {
      throw new Error(`budgets.scenarios.${scenario} должен быть объектом`);
    }
    if (!scenarioBudget.metrics || typeof scenarioBudget.metrics !== 'object' || Array.isArray(scenarioBudget.metrics)) {
      throw new Error(`budgets.scenarios.${scenario}.metrics обязателен`);
    }
    normalized.scenarios[scenario] = { metrics: {} };
    for (const metric of Object.keys(scenarioBudget.metrics)) {
      normalized.scenarios[scenario].metrics[metric] = validateBudgetEntry(
        scenarioBudget.metrics[metric],
        `budgets.scenarios.${scenario}.metrics.${metric}`
      );
    }
  }

  return normalized;
}

function loadBudgets(filePath = DEFAULT_BUDGETS_PATH) {
  return validateBudgets(readJson(filePath, 'budgets'));
}

function percentile(sortedValues, percent) {
  if (sortedValues.length === 0) {
    return null;
  }
  if (sortedValues.length === 1) {
    return sortedValues[0];
  }
  const rank = (percent / 100) * (sortedValues.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) {
    return sortedValues[lower];
  }
  const weight = rank - lower;
  return sortedValues[lower] + (sortedValues[upper] - sortedValues[lower]) * weight;
}

function computeStats(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return null;
  }
  const finite = values.filter(value => typeof value === 'number' && Number.isFinite(value));
  if (finite.length !== values.length) {
    return null;
  }
  const sorted = [...finite].sort((left, right) => left - right);
  return {
    count: sorted.length,
    min: sorted[0],
    median: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1]
  };
}

function summarizeMetric(values, sampleObservations) {
  const stats = computeStats(values);
  return {
    stats,
    observations: values,
    sampleCount: sampleObservations
  };
}

function evaluateScenario(scenarioName, rawSamples, scenarioBudget, expectedSamples) {
  if (!Array.isArray(rawSamples)) {
    throw new Error(`Сценарий ${scenarioName}: samples должен быть массивом`);
  }
  const expected = Number.isInteger(expectedSamples) && expectedSamples > 0
    ? expectedSamples
    : rawSamples.length;
  const errors = [];
  const metricPresence = new Map();
  let successfulSamples = 0;

  rawSamples.forEach((sample, index) => {
    if (sample && typeof sample.error === 'string' && sample.error.length > 0) {
      errors.push({ sample: index + 1, message: sample.error });
      return;
    }
    if (!sample || typeof sample !== 'object' || !sample.metrics || typeof sample.metrics !== 'object') {
      errors.push({ sample: index + 1, message: 'Отсутствуют metrics в результате сценария' });
      return;
    }
    successfulSamples += 1;
    const metrics = sample.metrics;
    for (const [metric, rawValue] of Object.entries(metrics)) {
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      const valid = values.length > 0 && values.every(value =>
        typeof value === 'number' && Number.isFinite(value)
      );
      if (!metricPresence.has(metric)) {
        metricPresence.set(metric, { presentSamples: 0, invalidSamples: 0, values: [] });
      }
      const presence = metricPresence.get(metric);
      if (valid) {
        presence.presentSamples += 1;
        presence.values.push(...values);
      } else {
        presence.invalidSamples += 1;
      }
    }
  });

  const metrics = {};
  for (const [metric, presence] of metricPresence) {
    metrics[metric] = {
      ...summarizeMetric(presence.values, presence.presentSamples),
      expectedSamples: expected,
      missingSamples: successfulSamples - presence.presentSamples,
      invalidSamples: presence.invalidSamples,
      incomplete: presence.invalidSamples > 0 || presence.presentSamples !== successfulSamples
    };
  }

  const checks = [];
  const budgetMetrics = scenarioBudget && scenarioBudget.metrics ? scenarioBudget.metrics : {};
  for (const [metric, entry] of Object.entries(budgetMetrics)) {
    if (!metrics[metric]) {
      metrics[metric] = {
        stats: null,
        observations: [],
        sampleCount: 0,
        expectedSamples: expected,
        missingSamples: successfulSamples,
        invalidSamples: 0,
        incomplete: true
      };
    }
    const summary = metrics[metric];
    const actual = summary.stats ? summary.stats[entry.aggregate] : null;
    let status = 'pass';
    if (actual === null || actual === undefined || !Number.isFinite(actual) || summary.incomplete) {
      status = 'missing-data';
    } else if (actual > entry.max) {
      status = 'over-budget';
    }
    checks.push({
      metric,
      aggregate: entry.aggregate,
      actual,
      budget: entry.max,
      status,
      reason: entry.reason,
      missingSamples: summary.missingSamples,
      expectedSamples: summary.expectedSamples
    });
  }

  const observedOnly = Object.keys(metrics).filter(metric => !Object.prototype.hasOwnProperty.call(budgetMetrics, metric));
  observedOnly.sort();
  const orderedMetrics = {};
  for (const metric of Object.keys(budgetMetrics)) {
    orderedMetrics[metric] = metrics[metric];
  }
  for (const metric of observedOnly) {
    orderedMetrics[metric] = metrics[metric];
  }

  let status = 'pass';
  if (errors.length > 0 || successfulSamples === 0) {
    status = 'error';
  } else if (checks.some(check => check.status === 'missing-data') || errors.length > 0) {
    status = 'missing-data';
  } else if (checks.some(check => check.status === 'over-budget')) {
    status = 'over-budget';
  }

  return {
    status,
    samplesObserved: successfulSamples,
    samplesExpected: expected,
    metrics: orderedMetrics,
    checks,
    errors
  };
}

function evaluateBuild(buildMetrics, buildBudget) {
  const checks = [];
  for (const [metric, entry] of Object.entries(buildBudget)) {
    const raw = buildMetrics ? buildMetrics[metric] : null;
    const actual = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    let status = 'pass';
    if (actual === null) {
      status = 'missing-data';
    } else if (actual > entry.max) {
      status = 'over-budget';
    }
    checks.push({
      metric,
      aggregate: entry.aggregate,
      actual,
      budget: entry.max,
      status,
      reason: entry.reason
    });
  }
  const status = checks.some(check => check.status === 'missing-data')
    ? 'missing-data'
    : checks.some(check => check.status === 'over-budget')
      ? 'over-budget'
      : 'pass';
  return {
    status,
    metrics: buildMetrics || { rawBytes: null, gzipBytes: null },
    checks
  };
}

function measureBuildSize(distPath = DIST_PATH) {
  try {
    const raw = fs.readFileSync(distPath);
    return {
      rawBytes: raw.length,
      gzipBytes: zlib.gzipSync(raw, { level: 9 }).length
    };
  } catch {
    return {
      rawBytes: null,
      gzipBytes: null
    };
  }
}

function readGitCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return null;
  }
}

function collectEnvironment({ samples, browser, mode }) {
  const cpus = os.cpus() || [];
  const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus[0] ? cpus[0].model : 'unknown',
    cpuCount: cpus.length,
    totalMemoryBytes: os.totalmem(),
    browser: browser || null,
    runner: process.env.GITHUB_ACTIONS === 'true'
      ? (process.env.RUNNER_NAME || 'github-actions')
      : 'local',
    runnerOs: process.env.RUNNER_OS || null,
    runnerImage: process.env.ImageOS || null,
    ci: process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true',
    userscriptVersion: packageJson.version,
    samples,
    mode,
    instrumentation: 'harness-only (fixture injection); production userscript is not instrumented',
    fixtures: 'test/fixtures/performance/'
  };
}

function roundDelta(value) {
  return Math.round(value * 100) / 100;
}

function percentDelta(current, baseline) {
  if (typeof current !== 'number' || typeof baseline !== 'number') {
    return null;
  }
  if (baseline === 0) {
    return current === 0 ? 0 : null;
  }
  return roundDelta(((current - baseline) / baseline) * 100);
}

function validateBaseline(baseline) {
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) {
    return { valid: false, message: 'baseline отсутствует или не является объектом' };
  }
  if (baseline.schemaVersion !== SCHEMA_VERSION) {
    return { valid: false, message: `неподдерживаемая версия baseline: ${baseline.schemaVersion}` };
  }
  if (!baseline.build || typeof baseline.build !== 'object') {
    return { valid: false, message: 'baseline.build отсутствует' };
  }
  if (!baseline.scenarios || typeof baseline.scenarios !== 'object' || Array.isArray(baseline.scenarios)) {
    return { valid: false, message: 'baseline.scenarios отсутствует' };
  }
  return { valid: true, message: null };
}

function diffBaseline(report, baseline, baselinePath = null) {
  const validation = validateBaseline(baseline);
  if (!validation.valid) {
    return {
      available: false,
      path: baselinePath,
      error: validation.message,
      build: {},
      scenarios: {}
    };
  }

  const build = {};
  for (const metric of ['rawBytes', 'gzipBytes']) {
    const current = report.build && report.build.metrics ? report.build.metrics[metric] : null;
    const previous = baseline.build[metric];
    build[metric] = {
      current,
      baseline: typeof previous === 'number' ? previous : null,
      delta: typeof current === 'number' && typeof previous === 'number' ? roundDelta(current - previous) : null,
      deltaPct: percentDelta(current, previous)
    };
  }

  const scenarios = {};
  const missingCurrent = [];
  const missingBaseline = [];
  for (const [scenarioName, scenario] of Object.entries(report.scenarios || {})) {
    scenarios[scenarioName] = {};
    const baselineScenario = baseline.scenarios[scenarioName];
    const baselineMetrics = baselineScenario && baselineScenario.metrics ? baselineScenario.metrics : {};
    for (const [metricName, metric] of Object.entries(scenario.metrics || {})) {
      const baselineMetric = baselineMetrics[metricName];
      if (!baselineMetric) {
        missingBaseline.push(`${scenarioName}.${metricName}`);
        continue;
      }
      const currentStats = metric.stats;
      const baselineMedian = typeof baselineMetric.median === 'number' ? baselineMetric.median : null;
      const baselineP95 = typeof baselineMetric.p95 === 'number' ? baselineMetric.p95 : null;
      scenarios[scenarioName][metricName] = {
        median: {
          current: currentStats ? currentStats.median : null,
          baseline: baselineMedian,
          delta: currentStats && baselineMedian !== null ? roundDelta(currentStats.median - baselineMedian) : null,
          deltaPct: currentStats ? percentDelta(currentStats.median, baselineMedian) : null
        },
        p95: {
          current: currentStats ? currentStats.p95 : null,
          baseline: baselineP95,
          delta: currentStats && baselineP95 !== null ? roundDelta(currentStats.p95 - baselineP95) : null,
          deltaPct: currentStats ? percentDelta(currentStats.p95, baselineP95) : null
        }
      };
    }
  }

  const reportScenarios = report.scenarios || {};
  for (const scenarioName of Object.keys(baseline.scenarios)) {
    for (const metricName of Object.keys(baseline.scenarios[scenarioName].metrics || {})) {
      if (!reportScenarios[scenarioName] || !reportScenarios[scenarioName].metrics[metricName]) {
        missingCurrent.push(`${scenarioName}.${metricName}`);
      }
    }
  }

  return {
    available: true,
    path: baselinePath,
    capturedAt: baseline.capturedAt || null,
    commit: baseline.commit || null,
    environment: baseline.environment || null,
    samples: baseline.samples || null,
    build,
    scenarios,
    missingBaseline: missingBaseline.sort(),
    missingCurrent: missingCurrent.sort()
  };
}

function buildSummary(report) {
  const missingMetrics = [];
  const overBudget = [];
  const errors = [];
  const buildChecks = report.build && Array.isArray(report.build.checks) ? report.build.checks : [];
  for (const check of buildChecks) {
    if (check.status === 'missing-data') {
      missingMetrics.push(`build.${check.metric}`);
    } else if (check.status === 'over-budget') {
      overBudget.push(`build.${check.metric}`);
    }
  }
  for (const [scenarioName, scenario] of Object.entries(report.scenarios || {})) {
    for (const error of scenario.errors || []) {
      errors.push(`${scenarioName} sample ${error.sample}: ${error.message}`);
    }
    for (const check of scenario.checks || []) {
      if (check.status === 'missing-data') {
        missingMetrics.push(`${scenarioName}.${check.metric}`);
      } else if (check.status === 'over-budget') {
        overBudget.push(`${scenarioName}.${check.metric}`);
      }
    }
  }

  let status = 'pass';
  if (errors.length > 0) {
    status = 'error';
  } else if (missingMetrics.length > 0) {
    status = 'missing-data';
  } else if (overBudget.length > 0) {
    status = 'over-budget';
  }

  return {
    status,
    advisory: report.mode !== 'enforce' && status === 'over-budget',
    missingMetrics,
    overBudget,
    errors
  };
}

function buildReport({
  rawSamples,
  budgets,
  browser = null,
  mode,
  baseline = null,
  baselinePath = null,
  budgetsPath = DEFAULT_BUDGETS_PATH,
  buildMetrics = measureBuildSize(),
  generatedAt = new Date().toISOString()
}) {
  const effectiveMode = mode || budgets.mode;
  const report = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    mode: effectiveMode,
    environment: collectEnvironment({ samples: budgets.samples, browser, mode: effectiveMode }),
    budgets: {
      path: budgetsPath,
      notes: budgets.notes || ''
    },
    build: evaluateBuild(buildMetrics, budgets.build),
    scenarios: {},
    baseline: null,
    summary: null
  };

  for (const [scenarioName, scenarioBudget] of Object.entries(budgets.scenarios)) {
    const samples = rawSamples && rawSamples[scenarioName] ? rawSamples[scenarioName] : [];
    report.scenarios[scenarioName] = evaluateScenario(
      scenarioName,
      samples,
      scenarioBudget,
      budgets.samples
    );
  }

  report.baseline = diffBaseline(report, baseline, baselinePath);
  report.summary = buildSummary(report);
  return report;
}

function formatNumber(value, digits = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(digits);
}

function formatDelta(value, suffix = '') {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatNumber(value)}${suffix}`;
}

function formatCell(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '<br>')
    .replace(/\|/g, '\\|');
}

function renderMarkdown(report) {
  const env = report.environment;
  const lines = [
    `# Remanga performance report (${report.mode})`,
    '',
    '> Report-only measurements on local fixtures. No live ReManga requests and no production latency guarantee.',
    ''
  ];

  lines.push(
    '## Environment',
    '',
    `- Node: ${env.node} (${env.platform}/${env.arch}, kernel ${env.osRelease})`,
    `- CPU: ${env.cpuModel} × ${env.cpuCount}`,
    `- Memory: ${Math.round(env.totalMemoryBytes / (1024 * 1024))} MiB`,
    `- Browser: ${env.browser ? `${env.browser.product || env.browser.version} (${env.browser.path || 'browser'})` : 'not available'}`,
    `- Runner: ${env.runner}${env.runnerOs ? ` / ${env.runnerOs}` : ''}${env.runnerImage ? ` / ${env.runnerImage}` : ''}`,
    `- Userscript version: ${env.userscriptVersion}`,
    `- Samples per scenario: ${env.samples}`,
    `- Instrumentation: ${env.instrumentation}`,
    `- Fixtures: ${env.fixtures}`,
    ''
  );

  const summary = report.summary;
  lines.push(
    '## Summary',
    '',
    `- Status: **${summary.status}**${summary.advisory ? ' (advisory: report-only)' : ''}`,
    `- Over-budget metrics: ${summary.overBudget.length > 0 ? summary.overBudget.join(', ') : 'none'}`,
    `- Missing metrics: ${summary.missingMetrics.length > 0 ? summary.missingMetrics.join(', ') : 'none'}`,
    `- Errors: ${summary.errors.length > 0 ? summary.errors.length : 'none'}`,
    ''
  );

  lines.push(
    '## Build size',
    '',
    '| Metric | Actual bytes | Budget max | Status | Baseline bytes | Δ bytes | Δ % |',
    '| --- | ---: | ---: | --- | ---: | ---: | ---: |'
  );
  for (const check of report.build.checks) {
    const diff = report.baseline.available ? report.baseline.build[check.metric] : null;
    lines.push(`| ${formatCell(check.metric)} | ${formatNumber(check.actual, 0)} | ${formatNumber(check.budget, 0)} | ${check.status} | ${diff ? formatNumber(diff.baseline, 0) : '—'} | ${diff ? formatDelta(diff.delta) : '—'} | ${diff && diff.deltaPct !== null ? formatDelta(diff.deltaPct, '%') : '—'} |`);
  }
  lines.push('');

  lines.push(
    '## Scenarios',
    '',
    '| Scenario | Status | Samples | Over-budget checks | Missing checks | Errors |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  );
  for (const [scenarioName, scenario] of Object.entries(report.scenarios)) {
    const over = scenario.checks.filter(check => check.status === 'over-budget').length;
    const missing = scenario.checks.filter(check => check.status === 'missing-data').length;
    lines.push(`| ${formatCell(scenarioName)} | ${scenario.status} | ${scenario.samplesObserved}/${scenario.samplesExpected} | ${over} | ${missing} | ${scenario.errors.length} |`);
  }
  lines.push('');

  lines.push(
    '## Budget checks',
    '',
    '| Scenario | Metric | Aggregate | Actual | Budget max | Status | Threshold reason |',
    '| --- | --- | --- | ---: | ---: | --- | --- |'
  );
  const allChecks = [
    ...report.build.checks.map(check => ({ scenario: 'build', check })),
    ...Object.entries(report.scenarios).flatMap(([scenarioName, scenario]) =>
      scenario.checks.map(check => ({ scenario: scenarioName, check }))
    )
  ];
  for (const { scenario, check } of allChecks) {
    lines.push(`| ${formatCell(scenario)} | ${formatCell(check.metric)} | ${check.aggregate} | ${formatNumber(check.actual, 0)} | ${formatNumber(check.budget, 0)} | ${check.status} | ${formatCell(check.reason)} |`);
  }
  lines.push('');

  lines.push(
    '## Metric statistics',
    '',
    '| Scenario | Metric | Samples | Median | p95 | Max |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  );
  for (const [scenarioName, scenario] of Object.entries(report.scenarios)) {
    for (const [metricName, metric] of Object.entries(scenario.metrics)) {
      const stats = metric.stats;
      lines.push(`| ${formatCell(scenarioName)} | ${formatCell(metricName)} | ${metric.sampleCount}/${metric.expectedSamples}${metric.incomplete ? ' (incomplete)' : ''} | ${stats ? formatNumber(stats.median, 2) : '—'} | ${stats ? formatNumber(stats.p95, 2) : '—'} | ${stats ? formatNumber(stats.max, 2) : '—'} |`);
    }
  }
  lines.push('');

  lines.push(
    '## Baseline diff',
    ''
  );
  if (!report.baseline.available) {
    lines.push(`Baseline unavailable: ${report.baseline.error}.`, '');
  } else {
    lines.push(`Baseline: ${report.baseline.path || 'baseline'}` +
      `${report.baseline.commit ? `, commit ${report.baseline.commit}` : ''}` +
      `${report.baseline.capturedAt ? `, captured ${report.baseline.capturedAt}` : ''}.`, '');
    lines.push(
      '| Scenario | Metric | Median current | Median baseline | Δ median | Δ median % | p95 current | p95 baseline | Δ p95 | Δ p95 % |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
    );
    for (const metric of ['rawBytes', 'gzipBytes']) {
      const diff = report.baseline.build[metric];
      lines.push(`| build | ${metric} | ${formatNumber(diff.current, 0)} | ${formatNumber(diff.baseline, 0)} | ${formatDelta(diff.delta)} | ${diff.deltaPct !== null ? formatDelta(diff.deltaPct, '%') : '—'} | — | — | — | — |`);
    }
    for (const [scenarioName, metrics] of Object.entries(report.baseline.scenarios)) {
      for (const [metricName, diff] of Object.entries(metrics)) {
        lines.push(`| ${formatCell(scenarioName)} | ${formatCell(metricName)} | ${formatNumber(diff.median.current, 2)} | ${formatNumber(diff.median.baseline, 2)} | ${formatDelta(diff.median.delta)} | ${diff.median.deltaPct !== null ? formatDelta(diff.median.deltaPct, '%') : '—'} | ${formatNumber(diff.p95.current, 2)} | ${formatNumber(diff.p95.baseline, 2)} | ${formatDelta(diff.p95.delta)} | ${diff.p95.deltaPct !== null ? formatDelta(diff.p95.deltaPct, '%') : '—'} |`);
      }
    }
    lines.push('');
    if (report.baseline.missingBaseline.length > 0) {
      lines.push(`Metrics without baseline: ${report.baseline.missingBaseline.join(', ')}`, '');
    }
    if (report.baseline.missingCurrent.length > 0) {
      lines.push(`Baseline metrics missing in current report: ${report.baseline.missingCurrent.join(', ')}`, '');
    }
  }

  lines.push(
    '## Missing data and errors',
    '',
    'Missing metrics and scenario failures are never reported as PASS.',
    ''
  );
  let issueCount = 0;
  for (const [scenarioName, scenario] of Object.entries(report.scenarios)) {
    for (const error of scenario.errors) {
      issueCount += 1;
      lines.push(`- ${formatCell(scenarioName)} sample ${error.sample}: ${formatCell(error.message)}`);
    }
    for (const check of scenario.checks.filter(item => item.status === 'missing-data')) {
      issueCount += 1;
      lines.push(`- ${formatCell(scenarioName)}.${formatCell(check.metric)}: missing data (${check.missingSamples}/${check.expectedSamples} samples missing)`);
    }
  }
  for (const check of report.build.checks.filter(item => item.status === 'missing-data')) {
    issueCount += 1;
    lines.push(`- build.${formatCell(check.metric)}: build artifact is missing`);
  }
  if (issueCount === 0) {
    lines.push('- none');
  }
  lines.push(
    '',
    '## Process',
    '',
    `- Current mode: \`${report.mode}\`. CI runs report-only: budget overruns are advisory and do not fail the job; missing data or harness failures are reported explicitly.`,
    '- To promote to a merge gate after stable baseline review: update thresholds in `scripts/performance/budgets.json`, run with `--enforce`, and make the CI check required.',
    '- Live ReManga latency and network timings are out of scope for these offline fixtures.',
    ''
  );

  return `${lines.join('\n')}\n`;
}

function shouldFail(report) {
  if (report.summary.status === 'error' || report.summary.status === 'missing-data') {
    return true;
  }
  return report.summary.status === 'over-budget' && report.mode === 'enforce';
}

function createBaselineFromReport(report) {
  const scenarios = {};
  for (const [scenarioName, scenario] of Object.entries(report.scenarios)) {
    scenarios[scenarioName] = { metrics: {} };
    for (const [metricName, metric] of Object.entries(scenario.metrics)) {
      if (metric.stats) {
        scenarios[scenarioName].metrics[metricName] = { ...metric.stats };
      }
    }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    capturedAt: report.generatedAt,
    commit: process.env.GITHUB_SHA || readGitCommit(),
    environment: report.environment,
    samples: report.environment.samples,
    build: {
      rawBytes: report.build.metrics.rawBytes,
      gzipBytes: report.build.metrics.gzipBytes
    },
    scenarios
  };
}

function parseArgs(argv) {
  const options = {
    samples: null,
    outputDir: DEFAULT_OUTPUT_DIR,
    budgetsPath: DEFAULT_BUDGETS_PATH,
    baselinePath: DEFAULT_BASELINE_PATH,
    enforce: false,
    updateBaseline: false
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--enforce') {
      options.enforce = true;
    } else if (arg === '--update-baseline') {
      options.updateBaseline = true;
    } else if (arg === '--samples') {
      options.samples = Number(argv[++index]);
    } else if (arg.startsWith('--samples=')) {
      options.samples = Number(arg.slice('--samples='.length));
    } else if (arg === '--output-dir') {
      options.outputDir = path.resolve(argv[++index]);
    } else if (arg.startsWith('--output-dir=')) {
      options.outputDir = path.resolve(arg.slice('--output-dir='.length));
    } else if (arg === '--budgets') {
      options.budgetsPath = path.resolve(argv[++index]);
    } else if (arg.startsWith('--budgets=')) {
      options.budgetsPath = path.resolve(arg.slice('--budgets='.length));
    } else if (arg === '--baseline') {
      options.baselinePath = path.resolve(argv[++index]);
    } else if (arg.startsWith('--baseline=')) {
      options.baselinePath = path.resolve(arg.slice('--baseline='.length));
    } else {
      throw new Error(`Неизвестный аргумент: ${arg}`);
    }
  }
  if (options.samples !== null && (!Number.isInteger(options.samples) || options.samples < 1)) {
    throw new Error('--samples должен быть целым числом больше 0');
  }
  return options;
}

function loadBaselineSafe(baselinePath) {
  if (!fs.existsSync(baselinePath)) {
    return { baseline: null, error: `файл не найден: ${baselinePath}` };
  }
  try {
    return { baseline: JSON.parse(fs.readFileSync(baselinePath, 'utf8')), error: null };
  } catch (error) {
    return { baseline: null, error: `некорректный JSON: ${error.message}` };
  }
}

async function runPerformance({
  budgetsPath = DEFAULT_BUDGETS_PATH,
  baselinePath = DEFAULT_BASELINE_PATH,
  outputDir = DEFAULT_OUTPUT_DIR,
  samples = null,
  enforce = false,
  updateBaseline = false,
  runner = null,
  buildMetrics = null,
  writeOutput = true,
  appendStepSummary = false
} = {}) {
  const budgets = loadBudgets(budgetsPath);
  const effectiveSamples = samples === null ? budgets.samples : samples;
  if (!Number.isInteger(effectiveSamples) || effectiveSamples < 1) {
    throw new Error('samples должен быть целым числом больше 0');
  }
  const mode = enforce || budgets.mode === 'enforce' ? 'enforce' : 'report-only';
  const runScenarios = runner || require('./performance/browser').runBrowserScenarios;
  const scenarios = Object.keys(budgets.scenarios);

  let rawSamples;
  let browser = null;
  let harnessError = null;
  try {
    const result = await runScenarios({ samples: effectiveSamples, scenarios });
    rawSamples = result && result.samples ? result.samples : {};
    browser = result ? result.browser || null : null;
  } catch (error) {
    harnessError = error;
    rawSamples = Object.fromEntries(scenarios.map(name => [
      name,
      Array.from({ length: effectiveSamples }, (_, index) => ({
        error: index === 0 ? `performance harness failed: ${error.message}` : 'performance harness failed'
      }))
    ]));
  }

  const baselineLoad = loadBaselineSafe(baselinePath);
  const report = buildReport({
    rawSamples,
    budgets: { ...budgets, samples: effectiveSamples },
    browser,
    mode,
    baseline: baselineLoad.baseline,
    baselinePath,
    budgetsPath,
    buildMetrics: buildMetrics || measureBuildSize()
  });

  const markdown = renderMarkdown(report);
  let written = null;
  if (writeOutput) {
    fs.mkdirSync(outputDir, { recursive: true });
    const jsonPath = path.join(outputDir, 'performance-report.json');
    const markdownPath = path.join(outputDir, 'performance-report.md');
    fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    fs.writeFileSync(markdownPath, markdown, 'utf8');
    written = { jsonPath, markdownPath };
  }

  if (updateBaseline && !harnessError && !shouldFail(report)) {
    const baseline = createBaselineFromReport(report);
    fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
    written = { ...(written || {}), baselinePath };
  }

  if (appendStepSummary && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, 'utf8');
  }

  return { report, markdown, written, shouldFail: shouldFail(report) };
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const result = await runPerformance({
    budgetsPath: options.budgetsPath,
    baselinePath: options.baselinePath,
    outputDir: options.outputDir,
    samples: options.samples,
    enforce: options.enforce,
    updateBaseline: options.updateBaseline,
    appendStepSummary: true
  });

  const { report, written } = result;
  const summaryLines = [
    `Performance report: ${report.summary.status}${report.summary.advisory ? ' (advisory)' : ''}`,
    `Mode: ${report.mode}`,
    `Samples: ${report.environment.samples}`,
    `Build: raw=${formatNumber(report.build.metrics.rawBytes, 0)}B, gzip=${formatNumber(report.build.metrics.gzipBytes, 0)}B`
  ];
  if (report.summary.overBudget.length > 0) {
    summaryLines.push(`Over budget: ${report.summary.overBudget.join(', ')}`);
  }
  if (report.summary.missingMetrics.length > 0) {
    summaryLines.push(`Missing metrics: ${report.summary.missingMetrics.join(', ')}`);
  }
  if (report.summary.errors.length > 0) {
    summaryLines.push(`Errors: ${report.summary.errors.join('; ')}`);
  }
  if (written) {
    summaryLines.push(`Artifacts: ${written.jsonPath}, ${written.markdownPath}${written.baselinePath ? `, ${written.baselinePath}` : ''}`);
  }
  process.stdout.write(`${summaryLines.join('\n')}\n`);

  if (result.shouldFail) {
    process.exitCode = 1;
  }
}

module.exports = {
  ROOT,
  DEFAULT_BUDGETS_PATH,
  DEFAULT_BASELINE_PATH,
  DEFAULT_OUTPUT_DIR,
  SCHEMA_VERSION,
  ALLOWED_AGGREGATES,
  validateBudgets,
  loadBudgets,
  percentile,
  computeStats,
  evaluateScenario,
  evaluateBuild,
  measureBuildSize,
  collectEnvironment,
  validateBaseline,
  diffBaseline,
  buildSummary,
  buildReport,
  renderMarkdown,
  shouldFail,
  createBaselineFromReport,
  parseArgs,
  runPerformance,
  main
};

if (require.main === module) {
  main().catch(error => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
