// Licht run dashboard: zero-dependency, read-only view of agent/*.json plus a feedback inbox.
import http from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.LICHT_ROOT || path.join(here, '..', '..'));
const PORT = Number(process.env.PORT || 7777);
const A = (f) => path.join(ROOT, 'agent', f);
const TYPES = ['comment', 'request-change', 'approve', 'reject'];
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.log': 'text/plain; charset=utf-8' };

const readJson = async (file, dflt) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return dflt; } };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

const git = () => new Promise((res) =>
  execFile('git', ['log', '--oneline', '-15', '--all'], { cwd: ROOT, timeout: 3000 }, (err, out) =>
    res(err ? [] : out.split('\n').filter(Boolean))));

async function state() {
  let status = await readJson(A('status.json'), {});
  if (!isObj(status)) status = {};
  let backlog = await readJson(A('backlog.json'), { items: [] });
  if (!isObj(backlog) || !Array.isArray(backlog.items)) backlog = { items: [] };
  let feedback = await readJson(A('feedback.json'), []);
  if (!Array.isArray(feedback)) feedback = [];
  let parity = isObj(status.parity) ? status.parity : { covered: 0, total: 0 };
  try {
    const m = (await readFile(path.join(ROOT, 'docs', 'parity-matrix.md'), 'utf8')).match(/<!--\s*parity:\s*covered=(\d+(?:\.\d+)?)\s+total=(\d+(?:\.\d+)?)\s*-->/);
    if (m) parity = { covered: +m[1], total: +m[2] };
  } catch { /* no matrix yet */ }
  return { status, backlog, feedback, parity, git: await git() };
}

// Serialise appends so concurrent POSTs cannot lose entries.
let chain = Promise.resolve();
const appendFeedback = (entry) => (chain = chain.then(async () => {
  const list = await readJson(A('feedback.json'), []);
  const next = Array.isArray(list) ? list : [];
  next.push(entry);
  const tmp = A(`feedback.json.${process.pid}.tmp`);
  await writeFile(tmp, JSON.stringify(next, null, 2) + '\n');
  await rename(tmp, A('feedback.json'));
}));

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { if (size - c.length <= limit) reject(Object.assign(new Error('too large'), { code: 413 })); return; } // keep draining so the 413 can be delivered
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function serveFile(res, rel) {
  let p;
  try { p = decodeURIComponent(rel); } catch { return send(res, 404, 'not found', 'text/plain'); }
  const abs = path.resolve(ROOT, p);
  const ok = ['docs', 'perf', 'agent'].some((d) => abs.startsWith(path.join(ROOT, d) + path.sep));
  if (!ok || p.includes('\0')) return send(res, 404, 'not found', 'text/plain');
  try {
    const data = await readFile(abs);
    send(res, 200, data, MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream');
  } catch { send(res, 404, 'not found', 'text/plain'); }
}

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, await readFile(path.join(here, 'index.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, await state());
    if (req.method === 'GET' && url.pathname.startsWith('/files/')) return serveFile(res, url.pathname.slice(7));
    if (req.method === 'POST' && url.pathname === '/api/feedback') {
      // Cross-site pages can only send "simple" content types without a CORS preflight; requiring JSON blocks CSRF.
      if (!/^application\/json/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'content-type must be application/json' });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, e.code === 413 ? 413 : 400, { error: e.code === 413 ? 'body too large' : 'invalid JSON' }); }
      const { target = '', type, text } = isObj(body) ? body : {};
      if (!TYPES.includes(type)) return send(res, 400, { error: 'invalid type' });
      if (typeof text !== 'string' || text.length < 1 || text.length > 4000) return send(res, 400, { error: 'text must be 1..4000 chars' });
      if (typeof target !== 'string' || target.length > 200) return send(res, 400, { error: 'target too long' });
      const entry = { id: 'F-' + Date.now() + randomBytes(2).toString('hex'), ts: new Date().toISOString(), target, type, text, status: 'new' };
      await appendFeedback(entry);
      return send(res, 201, entry);
    }
    send(res, 404, 'not found', 'text/plain');
  } catch (e) {
    if (!res.headersSent) send(res, 500, { error: String(e.message || e) });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, '127.0.0.1', () => console.log(`Licht dashboard: http://127.0.0.1:${PORT}`));
}
