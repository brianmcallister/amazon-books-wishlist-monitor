#!/usr/bin/env node
// Prints an issue's title, body and comments for a pipeline stage to read,
// limited to what the repository owner wrote. Stages use this instead of
// `gh issue view`. See docs/AGENT_HARNESS.md's "Whose text the agents act on".
//
// Usage: node scripts/read-issue.js <issue-number>

'use strict';

const { fetchIssue, fetchComments, formatOwnerComments } = require('./issue-trust');

const issueNumber = process.argv[2];
if (!/^\d+$/.test(issueNumber || '')) {
  console.error('Usage: node scripts/read-issue.js <issue-number>');
  process.exit(1);
}

const issue = fetchIssue(issueNumber);
const { text, ignored } = formatOwnerComments(fetchComments(issueNumber));
console.log(`# ${issue.title} (#${issueNumber}, ${issue.state})\n\n${issue.body || '(no description)'}`);
if (text) console.log(`\n${text}`);
console.error(`Ignored ${ignored} comment(s) not written by the repository owner.`);
