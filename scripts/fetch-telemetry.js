#!/usr/bin/env node
// Downloads every telemetry artifact the pipeline has saved for one issue,
// including those from earlier runs, so the report covers what the whole
// pull request cost. See docs/AGENT_HARNESS.md's "Observability" section.
//
// Usage: node scripts/fetch-telemetry.js <issue-number> <output-dir> [artifact-to-skip]
// The skipped artifact is the calling job's own, which it reads from disk.

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PER_PAGE = 100;

function selectArtifacts(artifacts, issueNumber, skipName) {
  const prefix = `telemetry-issue-${issueNumber}-`;
  return artifacts.filter(
    (a) =>
      a.name.startsWith(prefix) &&
      /^[\w-]+$/.test(a.name) &&
      a.name !== skipName &&
      !a.expired &&
      // This repo is public: a pull request from a fork can upload an
      // artifact under any name, so only trust runs of this repo's own code.
      a.workflow_run &&
      a.workflow_run.head_repository_id === a.workflow_run.repository_id
  );
}

function gh(args, options = {}) {
  return execFileSync('gh', ['api', ...args], { maxBuffer: 256 * 1024 * 1024, ...options });
}

function listArtifacts(repo) {
  const all = [];
  for (let page = 1; ; page++) {
    const { artifacts } = JSON.parse(
      gh([`repos/${repo}/actions/artifacts?per_page=${PER_PAGE}&page=${page}`]).toString('utf8')
    );
    all.push(...artifacts);
    if (artifacts.length < PER_PAGE) return all;
  }
}

function main() {
  const [issueNumber, outDir, skipName] = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY;
  if (!/^\d+$/.test(issueNumber || '') || !outDir || !repo) {
    console.error('Usage: GITHUB_REPOSITORY=<owner/repo> node scripts/fetch-telemetry.js <issue-number> <output-dir> [artifact-to-skip]');
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const artifacts = selectArtifacts(listArtifacts(repo), issueNumber, skipName);
  for (const artifact of artifacts) {
    const zipPath = path.join(outDir, `${artifact.id}.zip`);
    fs.writeFileSync(zipPath, gh([`repos/${repo}/actions/artifacts/${artifact.id}/zip`]));
    execFileSync('unzip', ['-q', '-o', zipPath, '-d', path.join(outDir, String(artifact.id))]);
    fs.unlinkSync(zipPath);
  }
  console.log(`Fetched ${artifacts.length} telemetry artifact(s) for issue #${issueNumber}.`);
}

if (require.main === module) main();

module.exports = { selectArtifacts };
