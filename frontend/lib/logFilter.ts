// Text filter for the log viewer: plain substring or regex, optional case
// sensitivity. Pure functions so the live-stream buffer can be filtered cheaply.

export interface LogFilterOptions {
  text: string;
  regex: boolean;
  caseSensitive: boolean;
}

export interface LogFilter {
  /** true when there is no (valid) pattern: every line passes */
  inactive: boolean;
  /** set when the pattern is an invalid regex */
  error: string | null;
  matches: (line: string) => boolean;
  /** [start, end) ranges of every match in the line, non-overlapping, non-empty */
  ranges: (line: string) => [number, number][];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const PASS: LogFilter = {
  inactive: true,
  error: null,
  matches: () => true,
  ranges: () => [],
};

export function compileLogFilter(o: LogFilterOptions): LogFilter {
  if (o.text === "") return PASS;
  let re: RegExp;
  try {
    re = new RegExp(o.regex ? o.text : escapeRe(o.text), o.caseSensitive ? "g" : "gi");
  } catch (e) {
    const msg = e instanceof Error ? e.message.replace(/^Invalid regular expression: /, "") : "invalid regex";
    // An invalid pattern must not hide the whole log: pass everything, flag the error.
    return { ...PASS, error: msg };
  }
  const ranges = (line: string): [number, number][] => {
    const out: [number, number][] = [];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++; // zero-width match (e.g. /^/): skip, avoid an infinite loop
        continue;
      }
      out.push([m.index, m.index + m[0].length]);
    }
    return out;
  };
  return {
    inactive: false,
    error: null,
    matches: (line) => {
      re.lastIndex = 0;
      return re.test(line);
    },
    ranges,
  };
}

/** Split a line into alternating plain/match segments for highlighting. */
export function segmentLine(line: string, ranges: [number, number][]): { text: string; hit: boolean }[] {
  if (ranges.length === 0) return [{ text: line, hit: false }];
  const out: { text: string; hit: boolean }[] = [];
  let pos = 0;
  for (const [s, e] of ranges) {
    if (s > pos) out.push({ text: line.slice(pos, s), hit: false });
    out.push({ text: line.slice(s, e), hit: true });
    pos = e;
  }
  if (pos < line.length) out.push({ text: line.slice(pos), hit: false });
  return out;
}
