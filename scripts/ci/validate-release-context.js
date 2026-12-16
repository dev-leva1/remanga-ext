const EXPECTED_REPOSITORY = 'dev-leva1/remanga-ext';
const TAG_PATTERN = /^v\d+\.\d+\.\d+$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const ALLOWED_MAIN_STATUSES = new Set(['ahead', 'identical']);

function validateReleaseContext(env = {}) {
  if (env.GITHUB_REPOSITORY !== EXPECTED_REPOSITORY) {
    throw new Error(`Unexpected repository '${env.GITHUB_REPOSITORY}'`);
  }

  if (env.GITHUB_EVENT_NAME !== 'push') {
    throw new Error(`Release requires a tag push event, got '${env.GITHUB_EVENT_NAME}'`);
  }

  if (env.GITHUB_REF_TYPE !== 'tag') {
    throw new Error(`Release requires a tag ref, got '${env.GITHUB_REF_TYPE}'`);
  }

  const tag = env.TAG;
  if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) {
    throw new Error(`Invalid release tag '${tag}'`);
  }

  if (env.GITHUB_REF !== `refs/tags/${tag}`) {
    throw new Error(`Release ref '${env.GITHUB_REF}' does not match tag '${tag}'`);
  }

  return { tag };
}

function validateCommit(commit) {
  if (typeof commit !== 'string' || !COMMIT_PATTERN.test(commit)) {
    throw new Error(`Invalid commit SHA '${commit}'`);
  }
}

function validateCommitOnMain(comparison, commit) {
  validateCommit(commit);
  if (!comparison || typeof comparison.status !== 'string' || !ALLOWED_MAIN_STATUSES.has(comparison.status)) {
    const status = comparison && comparison.status;
    throw new Error(`Commit '${commit}' is not on main history (comparison status: '${status}')`);
  }
  return comparison.status;
}

async function fetchMainComparison({ repository, commit, token, fetchImpl = fetch }) {
  validateCommit(commit);
  const response = await fetchImpl(`https://api.github.com/repos/${repository}/compare/${commit}...main`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });

  if (!response.ok) {
    throw new Error(`Failed to compare '${commit}' with main (HTTP ${response.status})`);
  }

  return response.json();
}

async function run() {
  const env = process.env;
  const { tag } = validateReleaseContext(env);
  const commit = env.GITHUB_SHA;
  const token = env.GH_TOKEN;

  validateCommit(commit);
  if (!token) {
    throw new Error('GH_TOKEN is required to verify the release commit');
  }

  const comparison = await fetchMainComparison({
    repository: env.GITHUB_REPOSITORY,
    commit,
    token
  });
  const status = validateCommitOnMain(comparison, commit);
  process.stdout.write(`Release ${tag}: commit ${commit} verified on main (status: ${status})\n`);
}

module.exports = {
  EXPECTED_REPOSITORY,
  validateReleaseContext,
  validateCommit,
  validateCommitOnMain,
  fetchMainComparison
};

if (require.main === module) {
  run().catch(error => {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  });
}
