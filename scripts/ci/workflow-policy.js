const FORBIDDEN_PATTERNS = [
  {
    pattern: /^\s*['"]?pull_request_target['"]?\s*:/m,
    message: 'pull_request_target is forbidden'
  },
  {
    pattern: /^\s*['"]?workflow_run['"]?\s*:/m,
    message: 'workflow_run is forbidden'
  },
  {
    pattern: /\bsecrets\s*:\s*inherit\b/,
    message: 'secrets: inherit is forbidden'
  },
  {
    pattern: /^\s*permissions\s*:\s*write-all\s*$/m,
    message: 'write-all permissions are forbidden'
  },
  {
    pattern: /^\s*runs-on\s*:.*self-hosted/m,
    message: 'self-hosted runners are forbidden'
  },
  {
    pattern: /persist-credentials\s*:\s*true\b/,
    message: 'persist-credentials: true is forbidden'
  }
];

function assertWorkflowPolicy(source, name) {
  if (!/^permissions\s*:\s*\{\}\s*$/m.test(source)) {
    throw new Error(`${name}: top-level permissions must default to empty`);
  }

  for (const { pattern, message } of FORBIDDEN_PATTERNS) {
    if (pattern.test(source)) {
      throw new Error(`${name}: ${message}`);
    }
  }
}

module.exports = { assertWorkflowPolicy };
