import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'licht-dash-'));
mkdirSync(path.join(root, 'agent'));
process.env.LICHT_ROOT = root; // must be set before the server module loads
writeFileSync(path.join(root, 'secret.txt'), 'nope');
let base, server;

before(async () => {
  ({ server } = await import('./server.mjs'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (body) => fetch(base + '/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
// Raw http.get so the client does not normalise "../" out of the path.
const rawStatus = (p) => new Promise((res) => http.get({ host: '127.0.0.1', port: server.address().port, path: p }, (x) => { x.resume(); res(x.statusCode); }));

test('/api/state with missing files returns defaults', async () => {
  const s = await (await fetch(base + '/api/state')).json();
  assert.deepEqual(s.status, {});
  assert.deepEqual(s.backlog, { items: [] });
  assert.deepEqual(s.feedback, []);
  assert.deepEqual(s.parity, { covered: 0, total: 0 });
  assert.ok(Array.isArray(s.git));
});

test('/api/state tolerates invalid JSON and reads parity matrix', async () => {
  writeFileSync(path.join(root, 'agent', 'status.json'), '{oops');
  mkdirSync(path.join(root, 'docs'));
  writeFileSync(path.join(root, 'docs', 'parity-matrix.md'), '<!-- parity: covered=3 total=10 -->');
  const s = await (await fetch(base + '/api/state')).json();
  assert.deepEqual(s.status, {});
  assert.deepEqual(s.parity, { covered: 3, total: 10 });
  // Half-points are used by the parity matrix (e.g. covered=20.5); they must not be dropped.
  writeFileSync(path.join(root, 'docs', 'parity-matrix.md'), '<!-- parity: covered=20.5 total=36 -->');
  assert.deepEqual((await (await fetch(base + '/api/state')).json()).parity, { covered: 20.5, total: 36 });
});

test('feedback POST valid appends and returns 201', async () => {
  const r = await post({ target: 'backlog:B-004', type: 'comment', text: 'hi' });
  assert.equal(r.status, 201);
  const e = await r.json();
  assert.match(e.id, /^F-\d+/);
  assert.equal(e.status, 'new');
  const disk = JSON.parse(readFileSync(path.join(root, 'agent', 'feedback.json'), 'utf8'));
  assert.equal(disk.length, 1);
  assert.equal(disk[0].id, e.id);
});

test('feedback POST rejects bad type, empty/long text, long target, bad JSON, big body', async () => {
  assert.equal((await post({ target: 'x', type: 'nope', text: 'hi' })).status, 400);
  assert.equal((await post({ target: 'x', type: 'comment', text: '' })).status, 400);
  assert.equal((await post({ target: 'x', type: 'comment', text: 'a'.repeat(4001) })).status, 400);
  assert.equal((await post({ target: 'x'.repeat(201), type: 'comment', text: 'hi' })).status, 400);
  assert.equal((await post('{bad')).status, 400);
  assert.equal((await post({ target: 'x', type: 'comment', text: 'a'.repeat(20000) })).status, 413);
});

test('/files serves allowed dirs and blocks traversal', async () => {
  assert.equal((await fetch(base + '/files/agent/feedback.json')).status, 200);
  assert.equal((await fetch(base + '/files/secret.txt')).status, 404);
  for (const p of ['/files/../secret.txt', '/files/docs/../secret.txt', '/files/agent/%2e%2e/secret.txt', '/files/%2e%2e/%2e%2e/etc/passwd']) {
    assert.equal(await rawStatus(p), 404, p);
  }
});

test('feedback POST without JSON content-type is rejected (CSRF)', async () => {
  const r = await fetch(base + '/api/feedback', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ type: 'comment', text: 'x' }) });
  assert.equal(r.status, 415);
});
