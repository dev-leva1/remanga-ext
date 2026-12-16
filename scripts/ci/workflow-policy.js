const FORBIDDEN_PATTERNS = [
  {
    code: 'pull-request-target',
    pattern: /\bpull_request_target\b/,
    message: 'pull_request_target is forbidden'
  },
  {
    code: 'workflow-run',
    pattern: /\bworkflow_run\b/,
    message: 'workflow_run is forbidden'
  },
  {
    code: 'secrets',
    pattern: /\bsecrets\s*:\s*inherit\b|\$\{\{\s*secrets\./,
    message: 'workflow secrets are forbidden'
  },
  {
    code: 'write-all',
    pattern: /\bwrite-all\b/,
    message: 'write-all permissions are forbidden'
  },
  {
    code: 'self-hosted',
    pattern: /\bself-hosted\b/,
    message: 'self-hosted runners are forbidden'
  },
  {
    code: 'persist-credentials',
    pattern: /persist-credentials\s*:\s*true\b/,
    message: 'persist-credentials: true is forbidden'
  }
];

function lineIndent(line) {
  return line.length - line.trimStart().length;
}

function collectListBlocks(source) {
  const blocks = [];
  let current = null;
  let currentIndent = -1;

  for (const line of source.split('\n')) {
    const item = line.match(/^(\s*)-\s+(.*)$/);
    if (item) {
      if (current) {
        blocks.push(current);
      }
      currentIndent = item[1].length;
      current = { lines: [item[2].trim()] };
      continue;
    }
    if (!current) {
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      current.lines.push(trimmed);
      continue;
    }
    if (lineIndent(line) <= currentIndent) {
      blocks.push(current);
      current = null;
      continue;
    }
    current.lines.push(trimmed);
  }

  if (current) {
    blocks.push(current);
  }
  return blocks;
}

function assertNoRunExpressions(source, name) {
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\s*)run:\s*(.*)$/);
    if (!match) {
      continue;
    }
    const indent = match[1].length;
    const runLines = [match[2]];
    for (let next = index + 1; next < lines.length; next += 1) {
      const nextLine = lines[next];
      if (nextLine.trim() === '') {
        runLines.push('');
        continue;
      }
      if (lineIndent(nextLine) <= indent) {
        break;
      }
      runLines.push(nextLine);
    }
    if (runLines.join('\n').includes('${{')) {
      throw new Error(`${name}: run steps must pass expressions through env`);
    }
  }
}

function assertWorkflowPolicy(source, name, options = {}) {
  if (!/^permissions:\s*\{\}\s*(?:#.*)?$/m.test(source)) {
    throw new Error(`${name}: top-level permissions must default to empty`);
  }

  for (const { code, pattern, message } of FORBIDDEN_PATTERNS) {
    if (code === 'pull-request-target' && options.allowPullRequestTarget === true) {
      continue;
    }
    if (pattern.test(source)) {
      throw new Error(`${name}: ${message}`);
    }
  }
}

function assertTrustedPrMetadataWorkflow(source, name) {
  assertWorkflowPolicy(source, name, { allowPullRequestTarget: true });

  if (!/^\s{2}pull_request_target:/m.test(source)) {
    throw new Error(`${name}: must run on pull_request_target`);
  }
  if (/\bref:\s*\$\{\{/.test(source)) {
    throw new Error(`${name}: checkout ref must not be an expression`);
  }
  if (/\bcache:/.test(source)) {
    throw new Error(`${name}: dependency cache is forbidden in the trusted workflow`);
  }

  const checkoutBlocks = collectListBlocks(source)
    .filter(block => block.lines.some(line => /^uses:\s*actions\/checkout@/.test(line)));
  if (checkoutBlocks.length === 0) {
    throw new Error(`${name}: trusted workflow must checkout default-branch code`);
  }
  for (const block of checkoutBlocks) {
    const content = block.lines.join('\n');
    if (!/^ref:\s*main\s*(?:#.*)?$/m.test(content)) {
      throw new Error(`${name}: every checkout must use ref: main`);
    }
    if (!/^persist-credentials:\s*false\b/m.test(content)) {
      throw new Error(`${name}: every checkout must disable persisted credentials`);
    }
    if (/^repository:\s*\S/m.test(content)) {
      throw new Error(`${name}: checkout repository override is forbidden`);
    }
  }

  assertNoRunExpressions(source, name);
}

module.exports = { assertWorkflowPolicy, assertTrustedPrMetadataWorkflow };
