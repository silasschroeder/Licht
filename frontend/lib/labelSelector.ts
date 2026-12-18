// Client-side validator for Kubernetes label-selector syntax, so the input can
// flag mistakes before a request is made. The server (labels.Parse) stays the
// authority; this mirrors its grammar:
//   key  !key  key=v  key==v  key!=v  key in (a,b)  key notin (a,b)  key>3  key<3

export type SelectorOp = "exists" | "notexists" | "=" | "!=" | "in" | "notin" | ">" | "<";

export interface SelectorRequirement {
  key: string;
  op: SelectorOp;
  values: string[];
}

export type SelectorResult =
  | { ok: true; requirements: SelectorRequirement[] }
  | { ok: false; error: string };

const KEY_NAME = /^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
const KEY_PREFIX = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
const VALUE = /^([A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?)?$/;

function checkKey(key: string): string | null {
  if (key === "") return "missing label key";
  const slash = key.lastIndexOf("/");
  const prefix = slash >= 0 ? key.slice(0, slash) : "";
  const name = slash >= 0 ? key.slice(slash + 1) : key;
  if (slash >= 0 && (prefix === "" || prefix.length > 253 || !KEY_PREFIX.test(prefix))) {
    return `invalid key prefix "${prefix}"`;
  }
  if (name.length > 63 || !KEY_NAME.test(name)) return `invalid label key "${key}"`;
  return null;
}

function checkValue(v: string): string | null {
  if (v.length > 63 || !VALUE.test(v)) return `invalid label value "${v}"`;
  return null;
}

/** Split on commas that are not inside parentheses. */
function splitTop(s: string): string[] | string {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") {
      depth--;
      if (depth < 0) return "unbalanced parentheses";
    }
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (depth !== 0) return "unbalanced parentheses";
  out.push(cur);
  return out;
}

function parseOne(raw: string): SelectorRequirement | string {
  const t = raw.trim();
  if (t === "") return "empty requirement (stray comma?)";

  if (t.startsWith("!")) {
    const key = t.slice(1).trim();
    const err = checkKey(key);
    return err ?? { key, op: "notexists", values: [] };
  }

  const setMatch = /^(\S+)\s+(in|notin)\s*\((.*)\)$/.exec(t);
  if (setMatch) {
    const [, key, word, list] = setMatch;
    const kerr = checkKey(key);
    if (kerr) return kerr;
    const values = list.split(",").map((v) => v.trim());
    if (values.length === 1 && values[0] === "") return `"${word}" needs at least one value`;
    for (const v of values) {
      const verr = checkValue(v);
      if (verr) return verr;
    }
    return { key, op: word as "in" | "notin", values };
  }
  if (/\s(in|notin)\b/.test(t)) return `expected "key ${/\snotin\b/.test(t) ? "notin" : "in"} (v1,v2)"`;

  const cmp = /^([^=!<>\s]+)\s*(==|=|!=|>|<)\s*(.*)$/.exec(t);
  if (cmp) {
    const [, key, opRaw, value] = cmp;
    const kerr = checkKey(key);
    if (kerr) return kerr;
    const verr = checkValue(value.trim());
    if (verr) return verr;
    if ((opRaw === ">" || opRaw === "<") && !/^-?\d+$/.test(value.trim())) {
      return `"${opRaw}" needs an integer value`;
    }
    return { key, op: opRaw === "==" ? "=" : (opRaw as SelectorOp), values: [value.trim()] };
  }

  if (/\s/.test(t)) return `cannot parse "${t}"`;
  const err = checkKey(t);
  return err ?? { key: t, op: "exists", values: [] };
}

export function parseLabelSelector(input: string): SelectorResult {
  const s = input.trim();
  if (s === "") return { ok: true, requirements: [] };
  if (s.length > 1024) return { ok: false, error: "selector too long" };
  const parts = splitTop(s);
  if (typeof parts === "string") return { ok: false, error: parts };
  const requirements: SelectorRequirement[] = [];
  for (const p of parts) {
    const r = parseOne(p);
    if (typeof r === "string") return { ok: false, error: r };
    requirements.push(r);
  }
  return { ok: true, requirements };
}
