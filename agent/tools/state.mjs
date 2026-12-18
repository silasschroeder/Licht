#!/usr/bin/env node
// Tiny state updater for agent/status.json + agent/backlog.json (zero deps).
// Usage (from repo root):
//   node agent/tools/state.mjs agent <name> <status> "<task>"
//   node agent/tools/state.mjs item <B-NNN> <status> [evidence ...]
//   node agent/tools/state.mjs note <B-NNN> "<notes>"
//   node agent/tools/state.mjs log "<text>" [who]
//   node agent/tools/state.mjs run key=value ...        (numbers/bools parsed)
//   node agent/tools/state.mjs verify                    (append perf/last-verify.json to verify[])
//   node agent/tools/state.mjs question <id> "<text>" "<default>"
import fs from 'node:fs';

const S = 'agent/status.json', B = 'agent/backlog.json';
const rd = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const wr = (f, j) => fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
const now = new Date().toISOString();
const [cmd, ...a] = process.argv.slice(2);
const s = rd(S);
s.run.updatedAt = now;
const parse = (v) => (v === 'true' ? true : v === 'false' ? false : v !== '' && !isNaN(+v) ? +v : v);

switch (cmd) {
  case 'agent': {
    const [name, status, task] = a;
    let r = s.agents.find((x) => x.name === name);
    if (!r) s.agents.push((r = { name, role: name, task: '', branch: '', status: 'idle', lastActivity: now }));
    r.status = status; if (task) r.task = task; r.lastActivity = now;
    break;
  }
  case 'item': case 'note': {
    const b = rd(B);
    const [id, val, ...ev] = a;
    const i = b.items.find((x) => x.id === id);
    if (!i) throw new Error('no item ' + id);
    if (cmd === 'item') { i.status = val; for (const e of ev) if (!i.evidence.includes(e)) i.evidence.push(e); }
    else i.notes = val;
    wr(B, b);
    break;
  }
  case 'log': (s.activity ||= []).push({ ts: now, who: a[1] || 'orchestrator', text: a[0] }); break;
  case 'run': for (const kv of a) { const k = kv.slice(0, kv.indexOf('=')); s.run[k] = parse(kv.slice(kv.indexOf('=') + 1)); } break;
  case 'verify': (s.verify ||= []).push(rd('perf/last-verify.json')); break;
  case 'question': {
    const [id, text, def] = a;
    s.openQuestions ||= [];
    const q = s.openQuestions.find((x) => x.id === id);
    if (q) Object.assign(q, { text, default: def }); else s.openQuestions.push({ id, text, default: def });
    break;
  }
  default: console.error('unknown command'); process.exit(2);
}
wr(S, s);
