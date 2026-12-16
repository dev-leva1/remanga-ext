const { STATUS } = require('./status.js');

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

function formatPercentDiff(deltaPct, delta, baseline) {
  if (typeof deltaPct === 'number' && Number.isFinite(deltaPct)) {
    return formatDelta(deltaPct, '%');
  }
  if (typeof delta === 'number' && Number.isFinite(delta) && baseline === 0 && delta !== 0) {
    return delta > 0 ? '+∞' : '-∞';
  }
  return '—';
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
    lines.push(`| ${formatCell(check.metric)} | ${formatNumber(check.actual, 0)} | ${formatNumber(check.budget, 0)} | ${check.status} | ${diff ? formatNumber(diff.baseline, 0) : '—'} | ${diff ? formatDelta(diff.delta) : '—'} | ${diff ? formatPercentDiff(diff.deltaPct, diff.delta, diff.baseline) : '—'} |`);
  }
  lines.push('');

  lines.push(
    '## Scenarios',
    '',
    '| Scenario | Status | Samples | Over-budget checks | Missing checks | Errors |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  );
  for (const [scenarioName, scenario] of Object.entries(report.scenarios)) {
    const over = scenario.checks.filter(check => check.status === STATUS.OVER_BUDGET).length;
    const missing = scenario.checks.filter(check => check.status === STATUS.MISSING_DATA).length;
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
        lines.push(`| ${formatCell(scenarioName)} | ${formatCell(metricName)} | ${formatNumber(diff.median.current, 2)} | ${formatNumber(diff.median.baseline, 2)} | ${formatDelta(diff.median.delta)} | ${formatPercentDiff(diff.median.deltaPct, diff.median.delta, diff.median.baseline)} | ${formatNumber(diff.p95.current, 2)} | ${formatNumber(diff.p95.baseline, 2)} | ${formatDelta(diff.p95.delta)} | ${formatPercentDiff(diff.p95.deltaPct, diff.p95.delta, diff.p95.baseline)} |`);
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
    for (const check of scenario.checks.filter(item => item.status === STATUS.MISSING_DATA)) {
      issueCount += 1;
      lines.push(`- ${formatCell(scenarioName)}.${formatCell(check.metric)}: missing data (${check.missingSamples}/${check.expectedSamples} samples missing)`);
    }
  }
  for (const check of report.build.checks.filter(item => item.status === STATUS.MISSING_DATA)) {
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

module.exports = {
  formatNumber,
  formatDelta,
  formatCell,
  formatPercentDiff,
  renderMarkdown
};
