const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { loadRunRecord, buildWorkflowErrorRecord, hasChanges, main, pushWithRebaseRetry } = require('../scripts/append-run-history');

function sh(cwd, cmd, args) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8' });
}

// git 2.45+'s safe.bareRepository=explicit rejects commands run with cwd set
// directly to a bare repo; --git-dir sidesteps that regardless of git version
// or the running environment's safe.bareRepository config.
function shBare(originPath, args) {
  return execFileSync('git', ['--git-dir', originPath, ...args], { encoding: 'utf8' });
}

// Sets up a bare "origin" repo plus a working clone with an initial commit
// already on main, with notified.json and run-history.jsonl present so tests
// can dirty them.
function setupRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-history-'));
  const originPath = path.join(root, 'origin.git');
  const workPath = path.join(root, 'work');
  sh(root, 'git', ['init', '--bare', '-b', 'main', originPath]);
  sh(root, 'git', ['clone', originPath, workPath]);
  sh(workPath, 'git', ['config', 'user.email', 'test@example.com']);
  sh(workPath, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(workPath, 'notified.json'), '{}\n');
  fs.writeFileSync(path.join(workPath, 'run-history.jsonl'), '');
  sh(workPath, 'git', ['add', 'notified.json', 'run-history.jsonl']);
  sh(workPath, 'git', ['commit', '-m', 'initial']);
  sh(workPath, 'git', ['push', 'origin', 'main']);
  return { root, originPath, workPath };
}

function runMainIn(workPath) {
  const originalCwd = process.cwd();
  process.chdir(workPath);
  try {
    main();
  } finally {
    process.chdir(originalCwd);
  }
}

function withEnv(env, fn) {
  const saved = {};
  for (const key of Object.keys(env)) saved[key] = process.env[key];
  Object.assign(process.env, env);
  try {
    fn();
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('loadRunRecord returns null when the file is missing', () => {
  assert.equal(loadRunRecord(path.join(os.tmpdir(), 'does-not-exist.json')), null);
});

test('loadRunRecord returns null for an empty file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-record-'));
  const filePath = path.join(dir, 'run-record.json');
  fs.writeFileSync(filePath, '');
  assert.equal(loadRunRecord(filePath), null);
});

test('loadRunRecord returns null for truncated/invalid JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-record-'));
  const filePath = path.join(dir, 'run-record.json');
  fs.writeFileSync(filePath, '{"outcome": "ok"');
  assert.equal(loadRunRecord(filePath), null);
});

test('loadRunRecord returns the parsed record for valid JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-record-'));
  const filePath = path.join(dir, 'run-record.json');
  fs.writeFileSync(filePath, JSON.stringify({ outcome: 'ok' }));
  assert.deepEqual(loadRunRecord(filePath), { outcome: 'ok' });
});

test('buildWorkflowErrorRecord builds a record with outcome workflow_error', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  const record = buildWorkflowErrorRecord({ GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'deadbeef' }, now);
  assert.equal(record.outcome, 'workflow_error');
  assert.equal(record.timestamp, '2026-01-01T00:00:00.000Z');
  assert.equal(record.run_id, '9');
  assert.equal(record.sha, 'deadbeef');
  assert.equal(record.items, null);
  assert.deepEqual(record.attempts, []);
  assert.ok(record.error && record.error.message);
});

test('main appends a normal record and pushes to main', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok', items: 3 }));
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined }, () => runMainIn(workPath));

  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 2); // initial + the new history commit
  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8').trim().split('\n');
  assert.equal(historyLines.length, 1);
  assert.deepEqual(JSON.parse(historyLines[0]), { outcome: 'ok', items: 3 });
});

test('main falls back to a workflow_error record when run-record.json is missing', () => {
  const { workPath, originPath } = setupRepo();
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined, GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'abc' }, () => runMainIn(workPath));

  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8').trim().split('\n');
  assert.equal(JSON.parse(historyLines[0]).outcome, 'workflow_error');
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 2);
});

test('main commits notified.json together with run-history.jsonl when notified.json changed', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"B000000000":"2026-01-01T00:00:00.000Z"}\n');
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined }, () => runMainIn(workPath));

  const lastCommitFiles = shBare(originPath, ['show', '--name-only', '--format=', 'main']).trim().split('\n').sort();
  assert.deepEqual(lastCommitFiles, ['notified.json', 'run-history.jsonl']);
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 2); // still exactly one combined commit
});

test('main does nothing on a feature branch', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));
  withEnv({ GITHUB_REF: 'refs/heads/issue-42-something', DRY_RUN: undefined }, () => runMainIn(workPath));

  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8');
  assert.equal(historyLines, '');
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 1); // unchanged
});

test('main does nothing when DRY_RUN is true', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: 'true' }, () => runMainIn(workPath));

  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8');
  assert.equal(historyLines, '');
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 1);
});

test('pushWithRebaseRetry rebases and retries when main moved, then succeeds', () => {
  const { workPath, originPath, root } = setupRepo();

  // A second clone pushes a non-conflicting commit to origin/main first.
  const otherClone = path.join(root, 'other');
  sh(root, 'git', ['clone', originPath, otherClone]);
  sh(otherClone, 'git', ['config', 'user.email', 'test@example.com']);
  sh(otherClone, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(otherClone, 'run-history.jsonl'), '{"outcome":"ok"}\n');
  sh(otherClone, 'git', ['add', 'run-history.jsonl']);
  sh(otherClone, 'git', ['commit', '-m', 'concurrent run']);
  sh(otherClone, 'git', ['push', 'origin', 'main']);

  // The original clone commits its own change on top of its now-stale main.
  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"B111111111":"2026-01-01T00:00:00.000Z"}\n');
  sh(workPath, 'git', ['add', 'notified.json']);
  sh(workPath, 'git', ['commit', '-m', 'local change']);

  const originalCwd = process.cwd();
  process.chdir(workPath);
  let pushed;
  try {
    pushed = pushWithRebaseRetry(3);
  } finally {
    process.chdir(originalCwd);
  }

  assert.equal(pushed, true);
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 3); // initial + concurrent run + local change, rebased on top
});

test('pushWithRebaseRetry gives up after maxAttempts on a genuine conflict and leaves no rebase in progress', () => {
  const { workPath, originPath, root } = setupRepo();

  const otherClone = path.join(root, 'other-conflict');
  sh(root, 'git', ['clone', originPath, otherClone]);
  sh(otherClone, 'git', ['config', 'user.email', 'test@example.com']);
  sh(otherClone, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(otherClone, 'notified.json'), '{"conflict":"from-other"}\n');
  sh(otherClone, 'git', ['add', 'notified.json']);
  sh(otherClone, 'git', ['commit', '-m', 'conflicting change']);
  sh(otherClone, 'git', ['push', 'origin', 'main']);

  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"conflict":"from-work"}\n');
  sh(workPath, 'git', ['add', 'notified.json']);
  sh(workPath, 'git', ['commit', '-m', 'conflicting local change']);

  const originalCwd = process.cwd();
  process.chdir(workPath);
  let pushed;
  try {
    pushed = pushWithRebaseRetry(3);
  } finally {
    process.chdir(originalCwd);
  }

  assert.equal(pushed, false);
  assert.equal(fs.existsSync(path.join(workPath, '.git', 'rebase-merge')), false);
  assert.equal(fs.existsSync(path.join(workPath, '.git', 'rebase-apply')), false);
});

test('main exits 1 when push ultimately fails and notified.json had changes', () => {
  const { workPath, originPath, root } = setupRepo();
  const otherClone = path.join(root, 'other-fail');
  sh(root, 'git', ['clone', originPath, otherClone]);
  sh(otherClone, 'git', ['config', 'user.email', 'test@example.com']);
  sh(otherClone, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(otherClone, 'notified.json'), '{"conflict":"from-other"}\n');
  sh(otherClone, 'git', ['add', 'notified.json']);
  sh(otherClone, 'git', ['commit', '-m', 'conflicting change']);
  sh(otherClone, 'git', ['push', 'origin', 'main']);

  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"conflict":"from-work"}\n');
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));

  const result = require('node:child_process').spawnSync(
    process.execPath,
    [path.join(__dirname, '..', 'scripts', 'append-run-history.js')],
    { cwd: workPath, env: { ...process.env, GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined } }
  );

  assert.equal(result.status, 1);
});

function runScript(workPath) {
  const env = { ...process.env, GITHUB_REF: 'refs/heads/main' };
  delete env.DRY_RUN;
  return require('node:child_process').spawnSync(
    process.execPath,
    [path.join(__dirname, '..', 'scripts', 'append-run-history.js')],
    { cwd: workPath, env, encoding: 'utf8' }
  );
}

test('an unreachable remote only warns when notified.json is unchanged', () => {
  const { workPath, root } = setupRepo();
  sh(workPath, 'git', ['remote', 'set-url', 'origin', path.join(root, 'gone.git')]);
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));
  const result = runScript(workPath);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^::warning::/m);
});

test('an unreachable remote fails the run when notified.json changed', () => {
  const { workPath, root } = setupRepo();
  sh(workPath, 'git', ['remote', 'set-url', 'origin', path.join(root, 'gone.git')]);
  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"B000000000":"2026-01-01T00:00:00.000Z"}\n');
  assert.equal(runScript(workPath).status, 1);
});

test('records history from a shallow clone when main moved, with no history file yet', () => {
  const { workPath, originPath, root } = setupRepo();
  sh(workPath, 'git', ['rm', '-q', 'run-history.jsonl']);
  sh(workPath, 'git', ['commit', '-m', 'no history yet']);
  sh(workPath, 'git', ['push', 'origin', 'main']);
  const shallow = path.join(root, 'shallow');
  sh(root, 'git', ['clone', '--depth', '1', `file://${originPath}`, shallow]);
  fs.writeFileSync(path.join(workPath, 'other.txt'), 'x');
  sh(workPath, 'git', ['add', 'other.txt']);
  sh(workPath, 'git', ['commit', '-m', 'main moved']);
  sh(workPath, 'git', ['push', 'origin', 'main']);

  fs.writeFileSync(path.join(shallow, 'run-record.json'), JSON.stringify({ outcome: 'no_items' }));
  assert.equal(runScript(shallow).status, 0);
  assert.equal(shBare(originPath, ['show', 'main:run-history.jsonl']), '{"outcome":"no_items"}\n');
  assert.equal(shBare(originPath, ['show', 'main:other.txt']), 'x');
});
