const FORBIDDEN_PATTERNS = [
  {
    pattern: /\bpull_request_target\b/,
    message: 'pull_request_target is forbidden'
  },
  {
    pattern: /\bworkflow_run\b/,
    message: 'workflow_run is forbidden'
  },
  {
    pattern: /\bsecrets\s*:\s*inherit\b|\$\{\{\s*secrets\./,
    message: 'workflow secrets are forbidden'
  },
  {
    pattern: /\bwrite-all\b/,
    message: 'write-all permissions are forbidden'
  },
  {
    pattern: /\bself-hosted\b/,
    message: 'self-hosted runners are forbidden'
  },
  {
    pattern: /persist-credentials\s*:\s*true\b/,
    message: 'persist-credentials: true is forbidden'
  }
];

function assertWorkflowPolicy(source, name) {
  if (!/^permissions:\s*\{\}\s*(?:#.*)?$/m.test(source)) {
    throw new Error(`${name}: top-level permissions must default to empty`);
  }

  for (const { pattern, message } of FORBIDDEN_PATTERNS) {
    if (pattern.test(source)) {
      throw new Error(`${name}: ${message}`);
    }
  }
}

module.exports = { assertWorkflowPolicy };
