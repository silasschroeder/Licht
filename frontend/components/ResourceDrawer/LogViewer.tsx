"use client";

import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { compileLogFilter, segmentLine } from "@/lib/logFilter";
import styles from "./LogViewer.module.css";

interface LogViewerProps {
  namespace: string | null;
  name: string;
}

const API_BASE = "";

/** Query for /api/pods/logs; shared by the stream and the full-log download. */
export function logParams(o: {
  namespace: string;
  name: string;
  container?: string;
  previous?: boolean;
  timestamps?: boolean;
  since?: string;
  tail: string;
}): URLSearchParams {
  const params = new URLSearchParams({ namespace: o.namespace, name: o.name });
  if (o.container) params.set("container", o.container);
  if (o.previous) params.set("previous", "true");
  if (o.timestamps) params.set("timestamps", "true");
  if (o.since && o.since !== "all") params.set("since", o.since);
  params.set("tail", o.tail);
  return params;
}

/** URL of the non-streaming full-log download (same options, no screen cap). */
export function logDownloadUrl(o: Parameters<typeof logParams>[0]): string {
  const params = logParams(o);
  params.set("download", "1");
  return `${API_BASE}/api/pods/logs?${params}`;
}

export function LogViewer({ namespace, name }: LogViewerProps) {
  const [lines, setLines] = useState<string[]>([]);
  // Lines received for the current stream, including ones trimmed from `lines`.
  const [received, setReceived] = useState(0);
  const [containers, setContainers] = useState<string[]>([]);
  const [container, setContainer] = useState<string>("");
  const [follow, setFollow] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previous, setPrevious] = useState(false);
  const [timestamps, setTimestamps] = useState(false);
  const [since, setSince] = useState("all");
  const [tail, setTail] = useState("500");
  const [filterText, setFilterText] = useState("");
  const [filterRegex, setFilterRegex] = useState(false);
  const [filterCase, setFilterCase] = useState(false);

  const outputRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(follow);
  followRef.current = follow;

  // Fetch the pod's containers for the selector.
  useEffect(() => {
    if (!namespace || !name) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/pods/containers?namespace=${encodeURIComponent(
            namespace
          )}&name=${encodeURIComponent(name)}`
        );
        if (!res.ok || cancelled) return;
        const names: string[] = await res.json();
        if (cancelled) return;
        setContainers(names);
        setContainer((c) => c || names[0] || "");
      } catch {
        /* selector stays empty; stream still works with default container */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [namespace, name]);

  // Open the log stream for the selected pod + container.
  useEffect(() => {
    if (!namespace || !name) return;
    setLines([]);
    setReceived(0);
    setError(null);

    const params = logParams({ namespace, name, container, previous, timestamps, since, tail });
    const es = new EventSource(`${API_BASE}/api/pods/logs?${params}`);

    es.addEventListener("log", (ev) => {
      try {
        const line = JSON.parse((ev as MessageEvent).data);
        setReceived((n) => n + 1);
        setLines((prev) => {
          // Cap retained lines so a long-running follow does not grow unbounded.
          const next = prev.length > 5000 ? prev.slice(-4000) : prev;
          return [...next, line];
        });
      } catch {
        /* ignore malformed line */
      }
    });
    es.addEventListener("error", (ev) => {
      const data = (ev as MessageEvent).data;
      // A non-following (previous) stream ends by closing; do not reconnect.
      if (previous && !data) es.close();
      if (data) {
        try {
          setError(JSON.parse(data));
        } catch {
          setError("Log stream error");
        }
      }
    });

    return () => es.close();
  }, [namespace, name, container, previous, timestamps, since, tail]);

  // Filter runs over the live buffer, so new lines are matched as they arrive.
  const filter = useMemo(
    () => compileLogFilter({ text: filterText, regex: filterRegex, caseSensitive: filterCase }),
    [filterText, filterRegex, filterCase]
  );
  const visible = useMemo(
    () => (filter.inactive ? lines : lines.filter((l) => filter.matches(l))),
    [lines, filter]
  );

  // Auto-scroll to bottom while following.
  useEffect(() => {
    if (followRef.current && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [visible]);

  // Scrolling up pauses follow; scrolling back to the bottom resumes it.
  const onScroll = useCallback(() => {
    const el = outputRef.current;
    if (!el) return;
    const atBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    setFollow(atBottom);
  }, []);

  const jumpToBottom = () => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setFollow(true);
  };

  // The on-screen buffer is capped, so download asks the server for the full
  // log with the same options instead of saving what is on screen.
  const downloadHref =
    namespace && name
      ? logDownloadUrl({ namespace, name, container, previous, timestamps, since, tail })
      : "";
  const hidden = received - lines.length;

  return (
    <div className={styles.logsPane}>
      <div className={styles.toolbar}>
        {containers.length > 1 && (
          <select
            className={styles.select}
            value={container}
            onChange={(e) => setContainer(e.target.value)}
            aria-label="Container"
          >
            {containers.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
        <button
          className={`${styles.toggle} ${previous ? styles.toggleOn : ""}`}
          onClick={() => setPrevious((p) => !p)}
          title="Logs of the previous (crashed/restarted) container instance"
        >
          previous
        </button>
        <button
          className={`${styles.toggle} ${timestamps ? styles.toggleOn : ""}`}
          onClick={() => setTimestamps((t) => !t)}
        >
          timestamps
        </button>
        <select
          className={styles.select}
          value={since}
          onChange={(e) => setSince(e.target.value)}
          aria-label="Since"
        >
          <option value="all">since: all</option>
          <option value="5m">last 5m</option>
          <option value="15m">last 15m</option>
          <option value="1h">last 1h</option>
          <option value="6h">last 6h</option>
        </select>
        <select
          className={styles.select}
          value={tail}
          onChange={(e) => setTail(e.target.value)}
          aria-label="Tail lines"
        >
          {["100", "500", "1000", "5000", "all"].map((t) => (
            <option key={t} value={t}>
              {t === "all" ? "all lines" : `tail ${t}`}
            </option>
          ))}
        </select>
        <a
          className={styles.toggle}
          href={downloadHref}
          download
          aria-label="Download full log"
          title="Download the full log from the server (not just what is shown)"
          aria-disabled={lines.length === 0}
          data-testid="log-download"
        >
          download
        </a>
        <button
          className={`${styles.toggle} ${wrap ? styles.toggleOn : ""}`}
          onClick={() => setWrap((w) => !w)}
        >
          wrap
        </button>
        <button
          className={`${styles.toggle} ${follow ? styles.toggleOn : ""}`}
          onClick={() => (follow ? setFollow(false) : jumpToBottom())}
        >
          {follow ? "following" : "follow"}
        </button>
      </div>

      <div className={styles.searchBar}>
        <input
          className={`${styles.searchInput} ${filter.error ? styles.searchInvalid : ""}`}
          type="search"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder={filterRegex ? "filter (regex)" : "filter lines"}
          aria-label="Filter log lines"
          aria-invalid={filter.error ? true : undefined}
          spellCheck={false}
          data-testid="log-filter-input"
        />
        <button
          className={`${styles.toggle} ${filterRegex ? styles.toggleOn : ""}`}
          onClick={() => setFilterRegex((v) => !v)}
          aria-pressed={filterRegex}
          title="Treat the filter as a regular expression"
          data-testid="log-filter-regex"
        >
          .*
        </button>
        <button
          className={`${styles.toggle} ${filterCase ? styles.toggleOn : ""}`}
          onClick={() => setFilterCase((v) => !v)}
          aria-pressed={filterCase}
          title="Match case"
          data-testid="log-filter-case"
        >
          Aa
        </button>
        {!filter.inactive && (
          <span className={styles.matchCount} role="status" data-testid="log-filter-count">
            {visible.length.toLocaleString()} / {lines.length.toLocaleString()} lines
          </span>
        )}
        {filter.error && (
          <span className={styles.searchError} role="alert" data-testid="log-filter-error">
            invalid regex: {filter.error}
          </span>
        )}
      </div>

      {hidden > 0 && !error && (
        <div className={styles.truncNote} role="status" data-testid="log-truncated-note">
          Showing last {lines.length.toLocaleString()} of {received.toLocaleString()} lines.{" "}
          {hidden.toLocaleString()} earlier lines are not shown; use download for the full log.
        </div>
      )}

      <div
        ref={outputRef}
        className={`${styles.output} ${wrap ? styles.wrap : ""}`}
        onScroll={onScroll}
      >
        {error ? (
          <span className={styles.error}>{error}</span>
        ) : lines.length === 0 ? (
          <span className={styles.placeholder}>Waiting for log output...</span>
        ) : visible.length === 0 ? (
          <span className={styles.placeholder}>No lines match the filter.</span>
        ) : (
          visible.map((line, i) => (
            <div key={i} className={styles.line}>
              {filter.inactive
                ? line
                : segmentLine(line, filter.ranges(line)).map((seg, j) =>
                    seg.hit ? (
                      <mark key={j} className={styles.hit} data-testid="log-hit">
                        {seg.text}
                      </mark>
                    ) : (
                      <span key={j}>{seg.text}</span>
                    )
                  )}
            </div>
          ))
        )}
      </div>

      {!follow && !error && (
        <button className={styles.jump} onClick={jumpToBottom}>
          jump to live
        </button>
      )}
    </div>
  );
}
