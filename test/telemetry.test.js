const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReceiver } = require('../scripts/otlp-receiver');
const { selectArtifacts } = require('../scripts/fetch-telemetry');

test('receiver writes each log export as one line and ignores everything else', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otlp-'));
  const out = path.join(dir, 'nested', 'telemetry.jsonl');
  const server = createReceiver(out);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(base + url, { method: 'POST', body }).then((r) => r.status);

  assert.equal(await post('/v1/logs', '{\n  "resourceLogs": []\n}'), 200);
  assert.equal(await post('/v1/metrics', '{"resourceMetrics":[]}'), 200);
  assert.equal(await post('/v1/logs', 'not json'), 400);
  assert.equal(await post('/v1/logs', '{"resourceLogs":[1]}'), 200);

  assert.equal(fs.readFileSync(out, 'utf8'), '{"resourceLogs":[]}\n{"resourceLogs":[1]}\n');
});

const artifact = (name, extra = {}) => ({
  name,
  expired: false,
  workflow_run: { repository_id: 1, head_repository_id: 1 },
  ...extra,
});
const names = (list) => list.map((a) => a.name);

test('selectArtifacts keeps every run of one issue, and no other issue', () => {
  const list = [
    artifact('telemetry-issue-4-100-1-planner'),
    artifact('telemetry-issue-4-200-1-planner'),
    artifact('telemetry-issue-42-100-1-planner'),
    artifact('wishlist-debug'),
  ];
  assert.deepEqual(names(selectArtifacts(list, '4')), ['telemetry-issue-4-100-1-planner', 'telemetry-issue-4-200-1-planner']);
});

test('selectArtifacts drops the skipped, expired, fork-made and oddly named', () => {
  const list = [
    artifact('telemetry-issue-4-1-1-deployer'),
    artifact('telemetry-issue-4-1-1-tester', { expired: true }),
    artifact('telemetry-issue-4-1-1-fork', { workflow_run: { repository_id: 1, head_repository_id: 2 } }),
    artifact('telemetry-issue-4-1-1-unknown', { workflow_run: null }),
    artifact('telemetry-issue-4-../../x'),
    artifact('telemetry-issue-4-1-1-analyzer'),
  ];
  assert.deepEqual(names(selectArtifacts(list, '4', 'telemetry-issue-4-1-1-deployer')), ['telemetry-issue-4-1-1-analyzer']);
});
