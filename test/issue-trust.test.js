const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const ROUTES = {
  issue: /issues\/7$/,
  comments: /issues\/7\/comments/,
  branches: /\/branches$/,
  agents: /contents\/\.agents/,
};

let nextId = 1;
const comment = (login, association, minute, body) => ({
  id: nextId++,
  user: { login },
  author_association: association,
  created_at: `2027-01-01T00:${String(minute).padStart(2, '0')}:00Z`,
  body,
});
const checkpoint = (minute) =>
  comment('claude[bot]', 'CONTRIBUTOR', minute, '🤖 **Pipeline checkpoint** done');

const issue = (association = 'OWNER') => ({
  title: 'Add the thing',
  state: 'open',
  body: 'ISSUE-BODY',
  author_association: association,
});

// Runs a real script against a stand-in `gh` that answers from `responses`.
function run(t, script, { pages = [[]], issueData = issue(), resume = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-trust-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const responses = {
    issue: issueData,
    comments: pages,
    branches: resume ? [{ name: 'issue-7-add-thing' }] : [],
    agents: [{ name: 'plan.md' }],
  };
  const routes = Object.entries(ROUTES).map(([k, re]) => [re.source, responses[k]]);
  fs.writeFileSync(
    path.join(dir, 'gh'),
    `#!${process.execPath}
const args = process.argv.slice(2);
const hit = ${JSON.stringify(routes)}.find(([re]) => new RegExp(re).test(args.at(-1)));
if (!hit) process.exit(1);
if (/comments/.test(hit[0]) && !(args.includes('--paginate') && args.includes('--slurp'))) process.exit(1);
console.log(JSON.stringify(hit[1]));
`,
    { mode: 0o755 }
  );
  const outputFile = path.join(dir, 'output');
  fs.writeFileSync(outputFile, '');
  const result = spawnSync(process.execPath, [path.join(SCRIPTS, script), '7'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: outputFile },
  });
  const output = fs.readFileSync(outputFile, 'utf8');
  return { ...result, output, everything: result.stdout + result.stderr + output };
}

const thread = () => [
  [comment('owner', 'OWNER', 1, 'OWNER-OLD'), checkpoint(2)],
  [
    comment('owner', 'OWNER', 3, 'OWNER-NEW'),
    ...['NONE', 'CONTRIBUTOR', 'COLLABORATOR', 'MEMBER', 'FIRST_TIME_CONTRIBUTOR'].map((a) =>
      comment('someone', a, 4, `OTHER-${a}`)
    ),
  ],
];

test('resume passes on owner comments after the checkpoint, across pages', (t) => {
  const r = run(t, 'resolve-pipeline-state.js', { pages: thread() });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.output, /^last_checkpoint_found=true$/m);
  assert.match(r.output, /OWNER-NEW/);
  assert.doesNotMatch(r.output, /OWNER-OLD/);
});

test('resume leaves everyone else out of outputs and logs, and counts them', (t) => {
  const r = run(t, 'resolve-pipeline-state.js', { pages: thread() });
  assert.doesNotMatch(r.everything, /OTHER-|someone/);
  assert.match(r.stdout, /Ignored 5 newer comment/);
});

test('only the pipeline\'s own comment counts as a checkpoint', (t) => {
  const imitation = comment('someone', 'NONE', 5, '🤖 **Pipeline checkpoint** OTHER');
  const real = run(t, 'resolve-pipeline-state.js', { pages: [...thread(), [imitation]] });
  assert.match(real.output, /OWNER-NEW/);
  const none = run(t, 'resolve-pipeline-state.js', { pages: [[imitation]] });
  assert.match(none.output, /^last_checkpoint_found=false$/m);
  assert.match(none.output, /^new_guidance=$/m);
});

test('a fresh start resolves a new branch with no guidance', (t) => {
  const r = run(t, 'resolve-pipeline-state.js', { resume: false });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.output, /^branch=issue-7-add-thing$/m);
  assert.match(r.output, /^is_resume=false$/m);
});

test('read-issue prints the issue and every owner comment, and nothing else', (t) => {
  const r = run(t, 'read-issue.js', { pages: thread() });
  assert.equal(r.status, 0, r.stderr);
  for (const expected of [/Add the thing/, /ISSUE-BODY/, /OWNER-OLD/, /OWNER-NEW/]) {
    assert.match(r.stdout, expected);
  }
  assert.doesNotMatch(r.everything, /OTHER-|someone|Pipeline checkpoint/);
});

test('both scripts refuse an issue the owner did not open', (t) => {
  for (const script of ['resolve-pipeline-state.js', 'read-issue.js']) {
    const r = run(t, script, { issueData: issue('NONE') });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not opened by the repository owner/);
    assert.equal(r.output, '');
    assert.doesNotMatch(r.everything, /ISSUE-BODY/);
  }
});

test('every pipeline stage blocks the unfiltered reads', () => {
  const yml = fs.readFileSync(
    path.join(__dirname, '..', '.github', 'workflows', 'agent-pipeline.yml'),
    'utf8'
  );
  const stages = yml.match(/uses: anthropics\/claude-code-action@/g).length;
  const guarded = yml.match(/--disallowedTools "[^"]*\$\{\{ env\.UNFILTERED_READS \}\}"/g).length;
  assert.equal(guarded, stages);
});
