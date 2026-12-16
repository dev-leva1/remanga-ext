const API_BASE = 'https://api.github.com';
const MAX_FILE_PAGES = 30;
const MAX_COMMENT_PAGES = 30;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/i;
const REPORT_MARKER = '<!-- remanga-ext:pr-report:v1 -->';
const BOT_LOGIN = 'github-actions[bot]';
const RISK_RULES_VERSION = 1;
const RISK_LEVELS = ['none', 'high'];
const TEST_DECLARATION_PATTERN = /^\s*(?:await\s+)?(?:test|it|describe)(?:\.(?:only|skip|todo|concurrent))*\s*\(/;
const TEST_SCOPE_PATTERN = /^(?:test|feedback-bot\/test)\//;
const FIXTURE_PATH_PATTERN = /(?:^|\/)fixtures\//i;
const TEST_SOURCE_EXTENSION_PATTERN = /\.(?:[cm]?[jt]sx?)$/i;

const CATEGORY_NAMES = ['production', 'tests', 'docs', 'lockfiles', 'generated', 'migrations'];
const CATEGORY_PRIORITY = ['migrations', 'production', 'tests', 'docs', 'generated', 'lockfiles'];

// Zero meaningful lines (docs/generated/lockfile-only or empty renames) are intentionally unrated:
// thresholds start at 1 so generated dist and metadata noise never produce size:XS.
const SIZE_LABEL_DEFINITIONS = [
  {
    name: 'size:XS',
    min: 1,
    max: 9,
    color: '0e8a16',
    description: '1-9 meaningful production or test-only lines'
  },
  {
    name: 'size:S',
    min: 10,
    max: 29,
    color: '5eb95e',
    description: '10-29 meaningful production or test-only lines'
  },
  {
    name: 'size:M',
    min: 30,
    max: 99,
    color: 'fbca04',
    description: '30-99 meaningful production or test-only lines'
  },
  {
    name: 'size:L',
    min: 100,
    max: 499,
    color: 'f0ad4e',
    description: '100-499 meaningful production or test-only lines'
  },
  {
    name: 'size:XL',
    min: 500,
    max: 999,
    color: 'd9534f',
    description: '500-999 meaningful production or test-only lines'
  },
  {
    name: 'size:XXL',
    min: 1000,
    max: null,
    color: 'b60205',
    description: '1000+ meaningful production or test-only lines'
  }
];

const SIZE_THRESHOLDS = SIZE_LABEL_DEFINITIONS.map(({ name, min, max }) => ({ name, min, max }));

const HIGH_RISK_LABEL_DEFINITION = {
  name: 'high-risk',
  color: 'a40e26',
  description: 'Advisory: touches high-risk paths (heuristic, not a security audit)'
};

const MIGRATION_PATH_PATTERN = /(?:^|\/)migrations?\//i;
const GENERATED_PATH_PATTERN = /^(?:dist|coverage)\//i;
const GENERATED_FILE_PATTERN = /(?:^|\/)[^/]+\.min\.(?:js|css)$|\.map$/i;
const ASSET_EXTENSION_PATTERN = /\.(?:png|jpe?g|gif|svg|ico|webp|avif|bmp|woff2?|ttf|otf|eot|pdf|zip|tar|gz|tgz|mp4|webm|mov)$/i;
const LOCKFILE_PATTERN = /(?:^|\/)(?:[^/]+\.lock|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb?|go\.sum|Package\.resolved)$/i;
const TEST_PATH_PATTERN = /(?:^|\/)(?:test|tests|__tests__)\//i;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[^/]+$/i;
const DOCS_PATH_PATTERN = /(?:^|\/)docs\//i;
const DOCS_FILE_PATTERN = /\.(?:md|mdx)$/i;
const LICENSE_FILE_PATTERN = /(?:^|\/)LICENSE(?:\.[^/]+)?$/i;

class IncompleteMetadataError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IncompleteMetadataError';
    this.code = 'INCOMPLETE_METADATA';
  }
}

class StalePullRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StalePullRequestError';
    this.code = 'STALE_PULL_REQUEST';
  }
}

function classifyPath(filePath) {
  if (GENERATED_PATH_PATTERN.test(filePath) || GENERATED_FILE_PATTERN.test(filePath) || ASSET_EXTENSION_PATTERN.test(filePath)) {
    return 'generated';
  }
  if (LOCKFILE_PATTERN.test(filePath)) {
    return 'lockfiles';
  }
  if (TEST_PATH_PATTERN.test(filePath) || TEST_FILE_PATTERN.test(filePath)) {
    return 'tests';
  }
  if (DOCS_PATH_PATTERN.test(filePath) || DOCS_FILE_PATTERN.test(filePath) || LICENSE_FILE_PATTERN.test(filePath)) {
    return 'docs';
  }
  if (MIGRATION_PATH_PATTERN.test(filePath)) {
    return 'migrations';
  }
  return 'production';
}

function validateFileEntry(file) {
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw new IncompleteMetadataError('PR file entry is malformed');
  }
  if (typeof file.filename !== 'string' || file.filename.length === 0) {
    throw new IncompleteMetadataError('PR file entry has no filename');
  }
  if (file.previous_filename !== undefined && file.previous_filename !== null &&
    (typeof file.previous_filename !== 'string' || file.previous_filename.length === 0)) {
    throw new IncompleteMetadataError('PR file entry has an invalid previous_filename');
  }
  for (const field of ['additions', 'deletions']) {
    if (!Number.isInteger(file[field]) || file[field] < 0) {
      throw new IncompleteMetadataError(`PR file entry has an invalid ${field} count`);
    }
  }
  if (file.patch !== undefined && file.patch !== null && typeof file.patch !== 'string') {
    throw new IncompleteMetadataError('PR file entry has an invalid patch');
  }
}

const RISK_RULES = [
  {
    code: 'api-auth',
    label: 'API/Auth/Credentials',
    patterns: [
      /^src\/core\/ApiClient\.js$/i,
      /(?:^|\/)(?:credentials?|auth|tokens?|allowlist)(?:[-_.][^/]*)?$/i
    ]
  },
  {
    code: 'storage-migrations',
    label: 'Storage/Migrations',
    patterns: [
      /^src\/core\/Config\.js$/i,
      /(?:^|\/)migrations?\//i
    ]
  },
  {
    code: 'automation-concurrency',
    label: 'Automation/Concurrency',
    patterns: [
      /^src\/features\/(?:ChapterManager|AutoLiker|AutoCommenter|CommentRateLimiter|CommentSectionDetector)\.js$/i
    ]
  },
  {
    code: 'bot-db-security',
    label: 'Feedback-bot DB/Security',
    patterns: [
      /^feedback-bot\/src\/database\//i,
      /^feedback-bot\/src\/.*(?:db|database|security|auth|token|permission)/i
    ]
  },
  {
    code: 'ci-release-build',
    label: 'CI/Release/Build/Permissions',
    patterns: [
      /^\.github\//i,
      /^scripts\/ci\//i,
      /^scripts\/release-notes\.js$/i,
      /^build\.js$/i
    ]
  }
];

const COMPONENT_PATTERNS = [
  ['generated', /^dist\//i],
  ['ci-workflows', /^\.github\//i],
  ['ci-scripts', /^scripts\//i],
  ['feedback-bot', /^feedback-bot\//i],
  ['tests', /^test\//i],
  ['core', /^src\/core\//i],
  ['features', /^src\/features\//i],
  ['ui', /^src\/ui\//i],
  ['utils', /^src\/utils\//i],
  ['userscript', /^src\//i],
  ['docs', /^docs\/|\.(?:md|mdx)$|(?:^|\/)LICENSE(?:\.[^/]+)?$/i],
  ['dependencies', /(?:^|\/)(?:package-lock\.json|[^/]+\.lock)$/i],
  ['build', /^(?:build\.js|package\.json|eslint\.config\.js)$/i]
];

function normalizePath(filePath) {
  return filePath.replace(/\\/g, '/');
}

function componentForPath(filePath) {
  const normalized = normalizePath(filePath);
  const match = COMPONENT_PATTERNS.find(([, pattern]) => pattern.test(normalized));
  return match ? match[0] : 'other';
}

function isTestDeclarationFile(file) {
  const paths = [file.filename, file.previous_filename].filter(Boolean).map(value => value.replace(/\\/g, '/'));
  if (paths.some(value => FIXTURE_PATH_PATTERN.test(value))) {
    return false;
  }
  return paths.some(value => TEST_SCOPE_PATTERN.test(value) && TEST_SOURCE_EXTENSION_PATTERN.test(value));
}

function analyzeTestDeclarationDelta(files) {
  let added = 0;
  let removed = 0;
  let filesInScope = 0;
  let missingPatchFiles = 0;
  let partial = false;

  for (const file of files) {
    if (!isTestDeclarationFile(file)) {
      continue;
    }
    const churn = file.additions + file.deletions;
    if (churn === 0) {
      continue;
    }
    filesInScope += 1;

    const patch = typeof file.patch === 'string' ? file.patch : null;
    if (patch === null) {
      missingPatchFiles += 1;
      partial = true;
      continue;
    }

    let visibleAdded = 0;
    let visibleRemoved = 0;
    let inHunk = false;
    for (const line of patch.split(/\r?\n/)) {
      if (line.startsWith('@@')) {
        inHunk = true;
        continue;
      }
      if (!inHunk) {
        continue;
      }
      if (line.startsWith('+')) {
        visibleAdded += 1;
        const content = line.slice(1);
        if (TEST_DECLARATION_PATTERN.test(content)) {
          added += 1;
        }
      } else if (line.startsWith('-')) {
        visibleRemoved += 1;
        const content = line.slice(1);
        if (TEST_DECLARATION_PATTERN.test(content)) {
          removed += 1;
        }
      }
    }
    if (visibleAdded !== file.additions || visibleRemoved !== file.deletions) {
      partial = true;
    }
  }

  return {
    added,
    removed,
    net: added - removed,
    files: filesInScope,
    partial,
    missingPatchFiles
  };
}

function analyzePullRequestRisk(files) {
  const reasons = [];

  for (const rule of RISK_RULES) {
    let matchedFiles = 0;
    const matchedPaths = new Set();
    for (const file of files) {
      if (['generated', 'tests', 'docs', 'lockfiles'].includes(file.category) || file.churn === 0) {
        continue;
      }
      const paths = [file.filename, file.previousFilename]
        .filter(Boolean)
        .map(normalizePath);
      const matches = paths.filter(value => rule.patterns.some(pattern => pattern.test(value)));
      if (matches.length > 0) {
        matchedFiles += 1;
        for (const match of matches) {
          matchedPaths.add(match);
        }
      }
    }
    if (matchedFiles > 0) {
      reasons.push({
        code: rule.code,
        label: rule.label,
        files: matchedFiles,
        paths: [...matchedPaths].sort()
      });
    }
  }

  return {
    version: RISK_RULES_VERSION,
    level: reasons.length > 0 ? 'high' : 'none',
    reasons
  };
}

function classifyFile(file) {
  validateFileEntry(file);
  const paths = [file.filename, file.previous_filename].filter(Boolean);
  const categories = paths.map(classifyPath);
  return CATEGORY_PRIORITY.find(category => categories.includes(category));
}

function selectSizeLabel(lines) {
  if (!Number.isInteger(lines) || lines < 0) {
    throw new Error(`Invalid meaningful line count '${lines}'`);
  }
  if (lines === 0) {
    return null;
  }
  const definition = SIZE_LABEL_DEFINITIONS.find(({ min, max }) =>
    lines >= min && (max === null || lines <= max)
  );
  if (!definition) {
    throw new Error(`No size label configured for ${lines} lines`);
  }
  return definition.name;
}

function analyzePullRequestFiles(files) {
  if (!Array.isArray(files)) {
    throw new IncompleteMetadataError('PR file list is malformed');
  }

  const categories = Object.fromEntries(CATEGORY_NAMES.map(name => [
    name,
    { files: 0, additions: 0, deletions: 0, churn: 0 }
  ]));
  const components = {};
  const normalizedFiles = [];

  for (const file of files) {
    const category = classifyFile(file);
    const additions = file.additions;
    const deletions = file.deletions;
    const churn = additions + deletions;
    const component = componentForPath(file.filename);

    categories[category].files += 1;
    categories[category].additions += additions;
    categories[category].deletions += deletions;
    categories[category].churn += churn;

    if (!components[component]) {
      components[component] = { files: 0, additions: 0, deletions: 0, churn: 0 };
    }
    components[component].files += 1;
    components[component].additions += additions;
    components[component].deletions += deletions;
    components[component].churn += churn;

    normalizedFiles.push({
      filename: file.filename,
      previousFilename: file.previous_filename || null,
      status: typeof file.status === 'string' ? file.status : null,
      category,
      additions,
      deletions,
      churn
    });
  }

  const productionLines = categories.production.churn + categories.migrations.churn;
  const testLines = categories.tests.churn;
  let basis = 'none';
  let lines = 0;

  if (productionLines > 0) {
    basis = 'production';
    lines = productionLines;
  } else if (testLines > 0) {
    basis = 'tests';
    lines = testLines;
  }

  const label = selectSizeLabel(lines);

  return {
    version: 1,
    files: normalizedFiles,
    categories,
    components,
    testDelta: analyzeTestDeclarationDelta(files),
    risk: analyzePullRequestRisk(normalizedFiles),
    meaningfulProductionLines: productionLines,
    testLines,
    size: {
      label,
      lines,
      basis,
      unrated: label === null,
      zeroNoise: lines === 0
    }
  };
}

function isManagedSizeLabel(label) {
  return typeof label === 'string' && label.startsWith('size:');
}

function normalizeExistingLabels(existingLabels) {
  return Array.isArray(existingLabels)
    ? existingLabels.filter(label => typeof label === 'string')
    : [];
}

function planSizeLabelChanges(existingLabels, desiredLabel) {
  if (desiredLabel !== null && !SIZE_LABEL_DEFINITIONS.some(({ name }) => name === desiredLabel)) {
    throw new Error(`Unknown size label '${desiredLabel}'`);
  }

  const labels = normalizeExistingLabels(existingLabels);
  const managed = [...new Set(labels.filter(isManagedSizeLabel))].sort();
  const preserved = [...new Set(labels.filter(label => !isManagedSizeLabel(label)))].sort();
  const add = desiredLabel && !managed.includes(desiredLabel) ? [desiredLabel] : [];
  const remove = managed.filter(label => label !== desiredLabel).sort();

  return {
    desiredLabel,
    add,
    remove,
    preserved,
    changed: add.length > 0 || remove.length > 0
  };
}

function validateRiskResult(risk) {
  if (!risk || typeof risk !== 'object' || Array.isArray(risk) || !RISK_LEVELS.includes(risk.level)) {
    throw new Error('Risk analysis result is missing or malformed');
  }
  if (!Array.isArray(risk.reasons)) {
    throw new Error('Risk analysis result is missing reasons');
  }
  for (const reason of risk.reasons) {
    const pathsValid = Array.isArray(reason?.paths) &&
      reason.paths.every(value => typeof value === 'string' && value.length > 0);
    if (!reason || typeof reason !== 'object' || Array.isArray(reason) ||
      typeof reason.code !== 'string' || reason.code.length === 0 ||
      typeof reason.label !== 'string' || reason.label.length === 0 ||
      !Number.isInteger(reason.files) || reason.files < 1 || !pathsValid) {
      throw new Error('Risk analysis result contains a malformed reason');
    }
  }
  if ((risk.level === 'high') !== (risk.reasons.length > 0)) {
    throw new Error('Risk analysis result has an inconsistent level');
  }
}

// high-risk is add-only: the maintainer removes it manually after review, so neutral PRs never clear it.
function planHighRiskLabelChanges(existingLabels, risk) {
  validateRiskResult(risk);
  const labels = normalizeExistingLabels(existingLabels);
  const hasHighRisk = labels.some(label => label.toLowerCase() === HIGH_RISK_LABEL_DEFINITION.name.toLowerCase());
  const add = risk.level === 'high' && !hasHighRisk ? [HIGH_RISK_LABEL_DEFINITION.name] : [];
  return {
    add,
    changed: add.length > 0
  };
}

function planMetadataLabelChanges(existingLabels, analysis) {
  const sizePlan = planSizeLabelChanges(existingLabels, analysis.size.label);
  const riskPlan = planHighRiskLabelChanges(existingLabels, analysis.risk);
  const add = [...new Set([...sizePlan.add, ...riskPlan.add])];
  return {
    desiredLabel: sizePlan.desiredLabel,
    add,
    remove: sizePlan.remove,
    preserved: sizePlan.preserved,
    changed: add.length > 0 || sizePlan.remove.length > 0
  };
}

function formatSigned(value) {
  if (value > 0) {
    return `+${value}`;
  }
  return String(value);
}

function formatReportPath(path) {
  const safe = [...path]
    .map(char => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/`/g, "'");
  return `\`${safe}\``;
}

function renderPullRequestReport(analysis) {
  const testDelta = analysis.testDelta;
  const size = analysis.size;
  const risk = analysis.risk;
  const sizeText = `${size.label || 'unrated'} (${size.lines} meaningful line${size.lines === 1 ? '' : 's'}; basis: ${size.basis}; zero noise: ${size.zeroNoise ? 'yes' : 'no'})`;
  const formatRiskReason = reason => {
    const filesText = `${reason.files} file${reason.files === 1 ? '' : 's'}`;
    const pathsText = reason.paths.length > 0 ? `: ${reason.paths.map(formatReportPath).join(', ')}` : '';
    return `${reason.label} (${reason.code}, ${filesText}${pathsText})`;
  };
  const riskText = risk.level === 'high'
    ? `high — ${risk.reasons.map(formatRiskReason).join('; ')}`
    : 'none';
  const testDeltaText = testDelta.partial
    ? `unknown (partial patch; visible +${testDelta.added} / -${testDelta.removed} / net ${formatSigned(testDelta.net)}; missing patch: ${testDelta.missingPatchFiles}; declarations only, not coverage)`
    : `+${testDelta.added} / -${testDelta.removed} / net ${formatSigned(testDelta.net)} (declarations only, not coverage)`;

  const lines = [
    REPORT_MARKER,
    '## PR triage report (advisory)',
    '',
    '> Advisory report, not a merge gate. Generated from trusted GitHub metadata; no PR code executed.',
    '',
    `**Size:** ${sizeText}`,
    `**Risk:** ${riskText} (rules v${risk.version})`,
    `**Test delta:** ${testDeltaText}`,
    '',
    '### Categories',
    '',
    '| Category | Files | Added | Deleted | Churn |',
    '| --- | ---: | ---: | ---: | ---: |'
  ];

  for (const name of CATEGORY_NAMES) {
    const category = analysis.categories[name];
    lines.push(`| ${name} | ${category.files} | ${category.additions} | ${category.deletions} | ${category.churn} |`);
  }

  lines.push('', '### Components', '', '| Component | Files | Churn |', '| --- | ---: | ---: |');
  const componentNames = Object.keys(analysis.components)
    .filter(name => analysis.components[name].files > 0)
    .sort();
  if (componentNames.length === 0) {
    lines.push('| _none_ | 0 | 0 |');
  } else {
    for (const name of componentNames) {
      const component = analysis.components[name];
      lines.push(`| ${name} | ${component.files} | ${component.churn} |`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function validateRepository(repository) {
  if (typeof repository !== 'string' || !REPOSITORY_PATTERN.test(repository)) {
    throw new Error(`Invalid repository '${repository}'`);
  }
  return repository;
}

function validatePullNumber(value) {
  const pullNumber = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(pullNumber) || pullNumber < 1) {
    throw new Error(`Invalid pull request number '${value}'`);
  }
  return pullNumber;
}

function validateHeadSha(sha) {
  if (typeof sha !== 'string' || !COMMIT_PATTERN.test(sha)) {
    throw new Error(`Invalid head SHA '${sha}'`);
  }
  return sha.toLowerCase();
}

function validateToken(token) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('GitHub token is required');
  }
  return token;
}

function apiHeaders(token, extra = {}) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra
  };
}

async function readErrorDetails(response) {
  try {
    if (typeof response.text === 'function') {
      return (await response.text()).slice(0, 200);
    }
  } catch {
    return '';
  }
  return '';
}

async function requestJson(fetchImpl, token, url) {
  let response;
  try {
    response = await fetchImpl(url, { headers: apiHeaders(token) });
  } catch (error) {
    throw new IncompleteMetadataError(`GitHub API request failed: ${error.message}`);
  }
  if (!response || typeof response.ok !== 'boolean') {
    throw new IncompleteMetadataError('GitHub API returned no response');
  }
  if (!response.ok) {
    throw new IncompleteMetadataError(`GitHub API request failed (HTTP ${response.status})`);
  }
  try {
    return await response.json();
  } catch {
    throw new IncompleteMetadataError('GitHub API returned invalid JSON');
  }
}

async function requestWrite(fetchImpl, token, url, { method, body }) {
  const init = {
    method,
    headers: apiHeaders(token, body !== undefined ? { 'Content-Type': 'application/json' } : {})
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    throw new Error(`GitHub API ${method} request failed: ${error.message}`, { cause: error });
  }
  if (!response || typeof response.ok !== 'boolean') {
    throw new Error(`GitHub API ${method} request returned no response`);
  }
  if (!response.ok) {
    const details = await readErrorDetails(response);
    throw new Error(`GitHub API ${method} ${url} failed (HTTP ${response.status})${details ? `: ${details}` : ''}`);
  }
}

function getResponseHeader(response, name) {
  const headers = response && response.headers;
  if (!headers) {
    return '';
  }
  if (typeof headers.get === 'function') {
    return headers.get(name) || '';
  }
  const lowerName = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lowerName) {
      return headers[key] || '';
    }
  }
  return '';
}

function hasNextLink(linkHeader) {
  return /\brel="?next"?\b/i.test(linkHeader);
}

function validatePullRequestShape(pullRequest) {
  if (!pullRequest || typeof pullRequest !== 'object' || Array.isArray(pullRequest)) {
    throw new IncompleteMetadataError('Pull request response is malformed');
  }
  if (typeof pullRequest.state !== 'string') {
    throw new IncompleteMetadataError('Pull request response has no state');
  }
  if (!pullRequest.head || typeof pullRequest.head.sha !== 'string' || !COMMIT_PATTERN.test(pullRequest.head.sha)) {
    throw new IncompleteMetadataError('Pull request response has no valid head SHA');
  }
  if (!Number.isInteger(pullRequest.changed_files) || pullRequest.changed_files < 0) {
    throw new IncompleteMetadataError('Pull request response has no valid changed_files count');
  }
  if (!Array.isArray(pullRequest.labels)) {
    throw new IncompleteMetadataError('Pull request response has no labels list');
  }
  for (const label of pullRequest.labels) {
    if (!label || typeof label.name !== 'string') {
      throw new IncompleteMetadataError('Pull request response has a malformed label');
    }
  }
}

function assertPullRequestIsCurrent(pullRequest, expectedHeadSha) {
  const expected = validateHeadSha(expectedHeadSha);
  if (pullRequest.state !== 'open') {
    throw new StalePullRequestError(`Pull request is not open (state: ${pullRequest.state})`);
  }
  const actual = pullRequest.head.sha.toLowerCase();
  if (actual !== expected) {
    throw new StalePullRequestError(`Pull request head is stale (expected ${expected}, got ${actual})`);
  }
}

function validateRunId(value) {
  const runId = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(runId) || runId < 1) {
    throw new Error(`Invalid workflow run id '${value}'`);
  }
  return runId;
}

async function assertWorkflowRunIsCurrent({ repository, runId, headSha, token, fetchImpl = fetch }) {
  validateRepository(repository);
  const currentRunId = validateRunId(runId);
  const head = validateHeadSha(headSha);
  validateToken(token);

  const url = `${API_BASE}/repos/${repository}/actions/workflows/pr-metadata.yml/runs?event=pull_request_target&head_sha=${head}&per_page=10`;
  let response;
  try {
    response = await requestJson(fetchImpl, token, url);
  } catch (error) {
    if (error instanceof IncompleteMetadataError) {
      throw error;
    }
    throw new IncompleteMetadataError(`Failed to verify workflow run: ${error.message}`);
  }
  if (!response || !Array.isArray(response.workflow_runs)) {
    throw new IncompleteMetadataError('Workflow runs response is malformed');
  }
  const runIds = response.workflow_runs.map(run => {
    if (!run || !Number.isSafeInteger(run.id) || run.id < 1) {
      throw new IncompleteMetadataError('Workflow runs response contains a malformed run');
    }
    return run.id;
  });
  const newestRunId = Math.max(0, ...runIds);
  if (newestRunId > currentRunId) {
    throw new StalePullRequestError(`Workflow run ${currentRunId} is stale (newer run ${newestRunId} exists)`);
  }
  return true;
}

async function fetchPullRequest({ repository, pullNumber, token, fetchImpl = fetch }) {
  validateRepository(repository);
  const number = validatePullNumber(pullNumber);
  validateToken(token);
  const url = `${API_BASE}/repos/${repository}/pulls/${number}`;
  let pullRequest;
  try {
    pullRequest = await requestJson(fetchImpl, token, url);
  } catch (error) {
    if (error instanceof IncompleteMetadataError) {
      throw error;
    }
    throw new IncompleteMetadataError(`Failed to fetch pull request #${number}: ${error.message}`);
  }
  validatePullRequestShape(pullRequest);
  return pullRequest;
}

async function fetchPullRequestFiles({ repository, pullNumber, token, fetchImpl = fetch }) {
  validateRepository(repository);
  const number = validatePullNumber(pullNumber);
  validateToken(token);

  const files = [];
  let page = 1;

  while (true) {
    if (page > MAX_FILE_PAGES) {
      throw new IncompleteMetadataError('PR files pagination limit exceeded');
    }

    const url = `${API_BASE}/repos/${repository}/pulls/${number}/files?per_page=100&page=${page}`;
    let response;
    try {
      response = await fetchImpl(url, { headers: apiHeaders(token) });
    } catch (error) {
      throw new IncompleteMetadataError(`Failed to fetch PR files page ${page}: ${error.message}`);
    }
    if (!response || typeof response.ok !== 'boolean') {
      throw new IncompleteMetadataError(`Failed to fetch PR files page ${page}: no response`);
    }
    if (!response.ok) {
      throw new IncompleteMetadataError(`Failed to fetch PR files page ${page} (HTTP ${response.status})`);
    }

    let pageFiles;
    try {
      pageFiles = await response.json();
    } catch {
      throw new IncompleteMetadataError(`Failed to fetch PR files page ${page}: invalid JSON`);
    }
    if (!Array.isArray(pageFiles)) {
      throw new IncompleteMetadataError(`Failed to fetch PR files page ${page}: expected an array`);
    }
    for (const file of pageFiles) {
      validateFileEntry(file);
    }

    const hasNext = hasNextLink(getResponseHeader(response, 'link'));
    if (pageFiles.length === 0 && hasNext) {
      throw new IncompleteMetadataError(`PR files page ${page} is empty before the last page`);
    }
    files.push(...pageFiles);

    if (!hasNext) {
      break;
    }
    page += 1;
  }

  return files;
}

function validateCommentEntry(comment) {
  if (!comment || typeof comment !== 'object' || Array.isArray(comment)) {
    throw new IncompleteMetadataError('PR comment entry is malformed');
  }
  if (!Number.isSafeInteger(comment.id) || comment.id < 1) {
    throw new IncompleteMetadataError('PR comment entry has an invalid id');
  }
  if (typeof comment.body !== 'string') {
    throw new IncompleteMetadataError('PR comment entry has an invalid body');
  }
  if (!comment.user || typeof comment.user !== 'object' ||
    typeof comment.user.login !== 'string' || typeof comment.user.type !== 'string') {
    throw new IncompleteMetadataError('PR comment entry has an invalid author');
  }
}

async function fetchPullRequestComments({ repository, pullNumber, token, fetchImpl = fetch }) {
  validateRepository(repository);
  const number = validatePullNumber(pullNumber);
  validateToken(token);

  const comments = [];
  let page = 1;

  while (true) {
    if (page > MAX_COMMENT_PAGES) {
      throw new IncompleteMetadataError('PR comments pagination limit exceeded');
    }
    const url = `${API_BASE}/repos/${repository}/issues/${number}/comments?per_page=100&page=${page}`;
    let response;
    try {
      response = await fetchImpl(url, { headers: apiHeaders(token) });
    } catch (error) {
      throw new IncompleteMetadataError(`Failed to fetch PR comments page ${page}: ${error.message}`);
    }
    if (!response || typeof response.ok !== 'boolean') {
      throw new IncompleteMetadataError(`Failed to fetch PR comments page ${page}: no response`);
    }
    if (!response.ok) {
      throw new IncompleteMetadataError(`Failed to fetch PR comments page ${page} (HTTP ${response.status})`);
    }
    let pageComments;
    try {
      pageComments = await response.json();
    } catch {
      throw new IncompleteMetadataError(`Failed to fetch PR comments page ${page}: invalid JSON`);
    }
    if (!Array.isArray(pageComments)) {
      throw new IncompleteMetadataError(`Failed to fetch PR comments page ${page}: expected an array`);
    }
    for (const comment of pageComments) {
      validateCommentEntry(comment);
    }
    const hasNext = hasNextLink(getResponseHeader(response, 'link'));
    if (pageComments.length === 0 && hasNext) {
      throw new IncompleteMetadataError(`PR comments page ${page} is empty before the last page`);
    }
    comments.push(...pageComments);
    if (!hasNext) {
      break;
    }
    page += 1;
  }

  return comments;
}

function isManagedReportComment(comment, botLogin = BOT_LOGIN) {
  return Boolean(
    comment && comment.user &&
    comment.user.login === botLogin &&
    comment.user.type === 'Bot' &&
    typeof comment.body === 'string' &&
    comment.body.includes(REPORT_MARKER)
  );
}

function planReportComment({ comments, desiredBody, botLogin = BOT_LOGIN }) {
  if (typeof desiredBody !== 'string' || !desiredBody.includes(REPORT_MARKER)) {
    throw new Error('Report body must contain the fixed marker');
  }
  if (typeof botLogin !== 'string' || botLogin.length === 0) {
    throw new Error('Bot login is required');
  }
  if (!Array.isArray(comments)) {
    throw new IncompleteMetadataError('PR comments list is malformed');
  }

  const managed = comments
    .filter(comment => isManagedReportComment(comment, botLogin))
    .sort((left, right) => left.id - right.id);

  if (managed.length === 0) {
    return {
      action: 'create',
      targetId: null,
      bodyChanged: true,
      deleteIds: [],
      changed: true
    };
  }

  const target = managed[0];
  const bodyChanged = target.body !== desiredBody;
  const deleteIds = managed.slice(1).map(comment => comment.id);
  const changed = bodyChanged || deleteIds.length > 0;
  return {
    action: changed ? (bodyChanged ? 'update' : 'cleanup') : 'noop',
    targetId: target.id,
    bodyChanged,
    deleteIds,
    changed
  };
}

function validateCommentId(id) {
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error(`Invalid comment id '${id}'`);
  }
  return id;
}

async function applyCommentPlan({ repository, pullNumber, token, fetchImpl, plan, body }) {
  if (!plan.changed) {
    return;
  }
  validateRepository(repository);
  const number = validatePullNumber(pullNumber);
  validateToken(token);
  if (typeof body !== 'string' || !body.includes(REPORT_MARKER)) {
    throw new Error('Report body must contain the fixed marker');
  }

  if (plan.targetId !== null && plan.bodyChanged) {
    validateCommentId(plan.targetId);
    await requestWrite(fetchImpl, token, `${API_BASE}/repos/${repository}/issues/comments/${plan.targetId}`, {
      method: 'PATCH',
      body: { body }
    });
  }
  for (const id of plan.deleteIds) {
    validateCommentId(id);
    await requestWrite(fetchImpl, token, `${API_BASE}/repos/${repository}/issues/comments/${id}`, {
      method: 'DELETE'
    });
  }
  if (plan.targetId === null) {
    await requestWrite(fetchImpl, token, `${API_BASE}/repos/${repository}/issues/${number}/comments`, {
      method: 'POST',
      body: { body }
    });
  }
}

async function analyzePullRequest({ repository, pullNumber, expectedHeadSha, token, fetchImpl = fetch }) {
  validateHeadSha(expectedHeadSha);
  const pullRequest = await fetchPullRequest({ repository, pullNumber, token, fetchImpl });
  assertPullRequestIsCurrent(pullRequest, expectedHeadSha);

  const files = await fetchPullRequestFiles({ repository, pullNumber, token, fetchImpl });

  const latestPullRequest = await fetchPullRequest({ repository, pullNumber, token, fetchImpl });
  assertPullRequestIsCurrent(latestPullRequest, expectedHeadSha);

  if (files.length !== latestPullRequest.changed_files) {
    throw new IncompleteMetadataError(
      `PR file list is incomplete (expected ${latestPullRequest.changed_files}, got ${files.length})`
    );
  }

  const analysis = analyzePullRequestFiles(files);
  return { pullRequest: latestPullRequest, files, analysis };
}

async function applyLabelPlan({ repository, pullNumber, token, fetchImpl, plan }) {
  if (!plan.changed) {
    return;
  }
  const number = validatePullNumber(pullNumber);
  const baseUrl = `${API_BASE}/repos/${repository}/issues/${number}/labels`;

  for (const label of plan.remove) {
    await requestWrite(fetchImpl, token, `${baseUrl}/${encodeURIComponent(label)}`, {
      method: 'DELETE'
    });
  }
  if (plan.add.length > 0) {
    await requestWrite(fetchImpl, token, baseUrl, {
      method: 'POST',
      body: { labels: plan.add }
    });
  }
}

async function runPullRequestMetadata({
  repository,
  pullNumber,
  expectedHeadSha,
  token,
  apply = false,
  includeReport = false,
  botLogin = BOT_LOGIN,
  runId = null,
  fetchImpl = fetch
}) {
  const { pullRequest, files, analysis } = await analyzePullRequest({
    repository,
    pullNumber,
    expectedHeadSha,
    token,
    fetchImpl
  });

  const report = includeReport ? renderPullRequestReport(analysis) : null;
  let latestPullRequest = pullRequest;
  let plan = planMetadataLabelChanges(
    latestPullRequest.labels.map(label => label.name),
    analysis
  );
  let comments = null;
  let commentPlan = null;
  if (includeReport) {
    comments = await fetchPullRequestComments({ repository, pullNumber, token, fetchImpl });
    commentPlan = planReportComment({ comments, desiredBody: report, botLogin });
  }
  let applied = false;
  let appliedLabels = false;
  let appliedComment = false;

  if (apply && (plan.changed || (commentPlan && commentPlan.changed))) {
    latestPullRequest = await fetchPullRequest({ repository, pullNumber, token, fetchImpl });
    assertPullRequestIsCurrent(latestPullRequest, expectedHeadSha);
    if (runId !== null) {
      await assertWorkflowRunIsCurrent({
        repository,
        runId,
        headSha: expectedHeadSha,
        token,
        fetchImpl
      });
    }
    plan = planMetadataLabelChanges(
      latestPullRequest.labels.map(label => label.name),
      analysis
    );
    if (includeReport) {
      comments = await fetchPullRequestComments({ repository, pullNumber, token, fetchImpl });
      commentPlan = planReportComment({ comments, desiredBody: report, botLogin });
    }

    if (plan.changed) {
      await applyLabelPlan({
        repository,
        pullNumber,
        token,
        fetchImpl,
        plan
      });
      applied = true;
      appliedLabels = true;
    }
    if (commentPlan && commentPlan.changed) {
      await applyCommentPlan({
        repository,
        pullNumber,
        token,
        fetchImpl,
        plan: commentPlan,
        body: report
      });
      applied = true;
      appliedComment = true;
    }
  }

  return {
    pullRequest: latestPullRequest,
    files,
    analysis,
    plan,
    commentPlan,
    comments,
    report,
    applied,
    appliedLabels,
    appliedComment,
    mode: apply ? 'apply' : 'dry-run'
  };
}

function formatResult(result, pullNumber) {
  const { analysis, plan, commentPlan, report, applied, mode } = result;
  const lines = [
    `PR #${pullNumber} size: ${analysis.size.label || 'unrated'}`,
    `Meaningful lines: ${analysis.size.lines} (${analysis.size.basis}${analysis.size.zeroNoise ? ', zero noise' : ''})`,
    `Categories: ${CATEGORY_NAMES.map(name => `${name}=${analysis.categories[name].churn}`).join(', ')}`,
    `${mode === 'apply' ? 'Apply' : 'Dry-run'} plan: add=[${plan.add.join(', ')}] remove=[${plan.remove.join(', ')}]`
  ];
  if (commentPlan) {
    lines.push(`Comment plan: ${commentPlan.action} target=${commentPlan.targetId === null ? 'none' : commentPlan.targetId} delete=[${commentPlan.deleteIds.join(', ')}]`);
  }
  if (mode === 'apply') {
    lines.push(applied ? `Updated (labels=${result.appliedLabels}, comment=${result.appliedComment})` : 'No metadata changes needed');
  }
  if (report) {
    lines.push('', report.trimEnd());
  }
  return `${lines.join('\n')}\n`;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const apply = argv.includes('--apply');
  if (apply && argv.includes('--dry-run')) {
    throw new Error('Use either --dry-run or --apply');
  }

  const pullNumber = validatePullNumber(env.PR_NUMBER);
  const result = await runPullRequestMetadata({
    repository: env.GITHUB_REPOSITORY,
    pullNumber,
    expectedHeadSha: env.PR_HEAD_SHA,
    token: env.GH_TOKEN,
    apply,
    includeReport: true,
    runId: env.GITHUB_RUN_ID || null
  });

  process.stdout.write(formatResult(result, pullNumber));
}

module.exports = {
  API_BASE,
  CATEGORY_NAMES,
  SIZE_LABEL_DEFINITIONS,
  SIZE_THRESHOLDS,
  REPORT_MARKER,
  BOT_LOGIN,
  RISK_RULES_VERSION,
  HIGH_RISK_LABEL_DEFINITION,
  RISK_RULES,
  IncompleteMetadataError,
  StalePullRequestError,
  classifyPath,
  classifyFile,
  selectSizeLabel,
  analyzePullRequestFiles,
  analyzePullRequestRisk,
  isManagedSizeLabel,
  planSizeLabelChanges,
  planHighRiskLabelChanges,
  planMetadataLabelChanges,
  renderPullRequestReport,
  validateRepository,
  validatePullNumber,
  validateHeadSha,
  fetchPullRequest,
  assertWorkflowRunIsCurrent,
  fetchPullRequestFiles,
  fetchPullRequestComments,
  isManagedReportComment,
  planReportComment,
  applyCommentPlan,
  assertPullRequestIsCurrent,
  analyzePullRequest,
  applyLabelPlan,
  runPullRequestMetadata,
  formatResult,
  main
};

if (require.main === module) {
  main().catch(error => {
    if (error instanceof StalePullRequestError) {
      console.warn(`Skipping PR metadata without writes: ${error.message}`);
      return;
    }
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
