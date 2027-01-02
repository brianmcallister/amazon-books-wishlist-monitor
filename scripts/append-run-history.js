#!/usr/bin/env node
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');

const RUN_RECORD_PATH = 'run-record.json';
const HISTORY_PATH = 'run-history.jsonl';
const NOTIFIED_PATH = 'notified.json';
const MAX_PUSH_ATTEMPTS = 3;

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8' });
}

function loadRunRecord(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    return null;
  }
}

function buildWorkflowErrorRecord(env, now) {
  return {
    timestamp: now.toISOString(),
    run_id: env.GITHUB_RUN_ID || null,
    run_attempt: env.GITHUB_RUN_ATTEMPT || null,
    sha: env.GITHUB_SHA || null,
    duration_ms: null,
    outcome: 'workflow_error',
    attempts: [],
    items: null,
    priced: null,
    matches: null,
    fresh: null,
    emailed: null,
    reloaded: null,
    error: { name: 'WorkflowError', code: null, message: `${RUN_RECORD_PATH} is missing or invalid` },
    body_preview: null,
  };
}

function hasChanges(filePath) {
  return sh('git', ['status', '--porcelain', '--', filePath]).trim().length > 0;
}

function configureGitIdentity() {
  sh('git', ['config', 'user.name', 'github-actions[bot]']);
  sh('git', ['config', 'user.email', 'github-actions[bot]@users.noreply.github.com']);
}

function pushWithRebaseRetry(maxAttempts) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      sh('git', ['push', 'origin', 'HEAD:main']);
      return true;
    } catch (err) {
      if (attempt === maxAttempts) return false;
      console.log(`Push attempt ${attempt} failed; fetching and rebasing before retrying.`);
      sh('git', ['fetch', 'origin', 'main']);
      try {
        sh('git', ['rebase', 'origin/main']);
      } catch (rebaseErr) {
        sh('git', ['rebase', '--abort']);
        return false;
      }
    }
  }
  return false;
}

function main() {
  const env = process.env;
  if (env.GITHUB_REF !== 'refs/heads/main' || env.DRY_RUN === 'true') {
    console.log(`Skipping run-history append (GITHUB_REF=${env.GITHUB_REF}, DRY_RUN=${env.DRY_RUN}).`);
    return;
  }

  let notifiedChanged = true; // until git says otherwise, assume there is state to lose
  let failure = null;
  try {
    notifiedChanged = hasChanges(NOTIFIED_PATH);
    if (!saveHistory(env, notifiedChanged)) failure = 'could not push to main';
  } catch (err) {
    failure = err.message;
  }
  if (!failure) return;

  // A lost history line is only worth a warning. Lost notification state means
  // repeat emails, so that still fails the run.
  console.log(`::${notifiedChanged ? 'error' : 'warning'}::Failed to save run history: ${failure.split('\n')[0]}`);
  if (notifiedChanged) process.exit(1);
}

function saveHistory(env, notifiedChanged) {
  const record = loadRunRecord(RUN_RECORD_PATH) || buildWorkflowErrorRecord(env, new Date());
  fs.appendFileSync(HISTORY_PATH, `${JSON.stringify(record)}\n`);

  const pathsToCommit = notifiedChanged ? [HISTORY_PATH, NOTIFIED_PATH] : [HISTORY_PATH];

  configureGitIdentity();
  sh('git', ['add', ...pathsToCommit]);
  sh('git', ['commit', '-m', 'Record run history']);

  return pushWithRebaseRetry(MAX_PUSH_ATTEMPTS);
}

module.exports = { loadRunRecord, buildWorkflowErrorRecord, hasChanges, main, pushWithRebaseRetry };

if (require.main === module) {
  main();
}
