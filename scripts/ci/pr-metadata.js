const API_BASE = 'https://api.github.com';
const MAX_FILE_PAGES = 30;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/i;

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
  const normalizedFiles = [];

  for (const file of files) {
    const category = classifyFile(file);
    const additions = file.additions;
    const deletions = file.deletions;
    const churn = additions + deletions;

    categories[category].files += 1;
    categories[category].additions += additions;
    categories[category].deletions += deletions;
    categories[category].churn += churn;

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

function planSizeLabelChanges(existingLabels, desiredLabel) {
  if (desiredLabel !== null && !SIZE_LABEL_DEFINITIONS.some(({ name }) => name === desiredLabel)) {
    throw new Error(`Unknown size label '${desiredLabel}'`);
  }

  const labels = Array.isArray(existingLabels)
    ? existingLabels.filter(label => typeof label === 'string')
    : [];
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
  fetchImpl = fetch
}) {
  const { pullRequest, files, analysis } = await analyzePullRequest({
    repository,
    pullNumber,
    expectedHeadSha,
    token,
    fetchImpl
  });

  let latestPullRequest = pullRequest;
  let plan = planSizeLabelChanges(
    latestPullRequest.labels.map(label => label.name),
    analysis.size.label
  );
  let applied = false;

  if (apply && plan.changed) {
    latestPullRequest = await fetchPullRequest({ repository, pullNumber, token, fetchImpl });
    assertPullRequestIsCurrent(latestPullRequest, expectedHeadSha);
    plan = planSizeLabelChanges(
      latestPullRequest.labels.map(label => label.name),
      analysis.size.label
    );

    if (plan.changed) {
      await applyLabelPlan({
        repository,
        pullNumber,
        token,
        fetchImpl,
        plan
      });
      applied = true;
    }
  }

  return {
    pullRequest: latestPullRequest,
    files,
    analysis,
    plan,
    applied,
    mode: apply ? 'apply' : 'dry-run'
  };
}

function formatResult(result, pullNumber) {
  const { analysis, plan, applied, mode } = result;
  const lines = [
    `PR #${pullNumber} size: ${analysis.size.label || 'unrated'}`,
    `Meaningful lines: ${analysis.size.lines} (${analysis.size.basis}${analysis.size.zeroNoise ? ', zero noise' : ''})`,
    `Categories: ${CATEGORY_NAMES.map(name => `${name}=${analysis.categories[name].churn}`).join(', ')}`,
    `${mode === 'apply' ? 'Apply' : 'Dry-run'} plan: add=[${plan.add.join(', ')}] remove=[${plan.remove.join(', ')}]`
  ];
  if (mode === 'apply') {
    lines.push(applied ? 'Labels updated' : 'No label changes needed');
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
    apply
  });

  process.stdout.write(formatResult(result, pullNumber));
}

module.exports = {
  API_BASE,
  CATEGORY_NAMES,
  SIZE_LABEL_DEFINITIONS,
  SIZE_THRESHOLDS,
  IncompleteMetadataError,
  StalePullRequestError,
  classifyPath,
  classifyFile,
  selectSizeLabel,
  analyzePullRequestFiles,
  isManagedSizeLabel,
  planSizeLabelChanges,
  validateRepository,
  validatePullNumber,
  validateHeadSha,
  fetchPullRequest,
  fetchPullRequestFiles,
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
      console.warn(`Skipping PR metadata without label changes: ${error.message}`);
      return;
    }
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
