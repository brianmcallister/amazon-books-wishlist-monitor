// Which issue text the pipeline's agents may act on: only what the repository
// owner wrote. Shared by resolve-pipeline-state.js and read-issue.js. See
// docs/AGENT_HARNESS.md's "Whose text the agents act on".

'use strict';

const { execFileSync } = require('child_process');

const CHECKPOINT_MARKER = '🤖 **Pipeline checkpoint';
const BOT_LOGIN = 'claude[bot]';

function ghJson(args) {
  return JSON.parse(
    execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  );
}

const isOwner = (item) => item.author_association === 'OWNER';

function fetchIssue(issueNumber) {
  const issue = ghJson([`repos/{owner}/{repo}/issues/${issueNumber}`]);
  if (!isOwner(issue)) {
    throw new Error(
      `Issue #${issueNumber} was not opened by the repository owner. Open a new issue with the details the pipeline should use, and run it on that one.`
    );
  }
  return issue;
}

// Every page: the API returns 30 comments at a time by default, oldest first,
// so reading one page would lose the newest guidance on a long thread.
function fetchComments(issueNumber) {
  return ghJson([
    '--paginate',
    '--slurp',
    `repos/{owner}/{repo}/issues/${issueNumber}/comments?per_page=100`,
  ]).flat();
}

function formatOwnerComments(comments) {
  const trusted = comments.filter(isOwner);
  return {
    text: trusted
      .map((c) => `--- comment by ${c.user.login} at ${c.created_at} ---\n${c.body}`)
      .join('\n\n'),
    ignored: comments.length - trusted.length,
  };
}

// Owner comments posted since the pipeline's own last checkpoint comment.
function guidanceSinceCheckpoint(comments) {
  const last = comments
    .filter((c) => c.user?.login === BOT_LOGIN && c.body?.startsWith(CHECKPOINT_MARKER))
    .at(-1);
  if (!last) return { checkpointFound: false, text: '', ignored: 0 };
  const lastTime = Date.parse(last.created_at);
  const after = comments.filter((c) => c.id !== last.id && Date.parse(c.created_at) > lastTime);
  return { checkpointFound: true, ...formatOwnerComments(after) };
}

module.exports = {
  ghJson,
  fetchIssue,
  fetchComments,
  formatOwnerComments,
  guidanceSinceCheckpoint,
};
