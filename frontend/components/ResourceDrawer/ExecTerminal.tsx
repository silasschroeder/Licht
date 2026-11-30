"use client";

import { useEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import styles from "./ExecTerminal.module.css";

interface ExecTerminalProps {
  namespace: string | null;
  name: string;
}

export function ExecTerminal({ namespace, name }: ExecTerminalProps) {
  const [containers, setContainers] = useState<string[]>([]);
  const [container, setContainer] = useState<string>("");
  const [ready, setReady] = useState(false); // containers resolved (or gave up)
  const [status, setStatus] = useState<"connecting" | "open" | "closed">(
    "connecting"
  );
  const mountRef = useRef<HTMLDivElement>(null);

  // Load the pod's containers for the selector (same endpoint as the log viewer).
  useEffect(() => {
    if (!namespace || !name) return;
    let cancelled = false;
    fetch(
      `/api/pods/containers?namespace=${encodeURIComponent(
        namespace
      )}&name=${encodeURIComponent(name)}`
    )
      .then((res) => (res.ok ? res.json() : []))
      .then((names: string[]) => {
        if (cancelled) return;
        setContainers(names || []);
        setContainer((c) => c || names?.[0] || "");
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setReady(true); // open anyway; server picks the container
      });
    return () => {
      cancelled = true;
    };
  }, [namespace, name]);

  // Open the terminal + WebSocket once the container list has resolved (gated
  // on `ready` so it runs once, not first with "" then again after the fetch).
  useEffect(() => {
    if (!namespace || !name || !ready || !mountRef.current) return;
    setStatus("connecting");
    let ws: WebSocket | null = null;
    let term: { dispose: () => void } | null = null;
    let onResize: (() => void) | null = null;
    let disposed = false;

    (async () => {
      const { Terminal } = await import("@xterm/xterm");
      const { FitAddon } = await import("@xterm/addon-fit");
      if (disposed || !mountRef.current) return;

      const t = new Terminal({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 13,
        cursorBlink: true,
        theme: { background: "#0b0e14" },
      });
      term = t;
      const fit = new FitAddon();
      t.loadAddon(fit);
      t.open(mountRef.current);
      fit.fit();
      t.focus();

      const proto = location.protocol === "https:" ? "wss" : "ws";
      const params = new URLSearchParams({ namespace, name });
      if (container) params.set("container", container);
      const socket = new WebSocket(
        `${proto}://${location.host}/api/pods/exec?${params}`
      );
      ws = socket;
      socket.binaryType = "arraybuffer";

      socket.onopen = () => setStatus("open");
      socket.onclose = () => setStatus("closed");
      socket.onerror = () => setStatus("closed");
      socket.onmessage = (ev) => {
        const data =
          typeof ev.data === "string"
            ? ev.data
            : new TextDecoder().decode(ev.data as ArrayBuffer);
        t.write(data);
      };
      t.onData((d) => socket.readyState === WebSocket.OPEN && socket.send(d));

      onResize = () => fit.fit();
      window.addEventListener("resize", onResize);
    })();

    return () => {
      disposed = true;
      if (onResize) window.removeEventListener("resize", onResize);
      ws?.close();
      term?.dispose();
    };
  }, [namespace, name, container, ready]);

  return (
    <div className={styles.wrapper}>
      <div className={styles.toolbar}>
        {containers.length > 1 && (
          <select
            className={styles.select}
            value={container}
            onChange={(e) => setContainer(e.target.value)}
          >
            {containers.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
        <span className={styles.status} data-state={status}>
          {status}
        </span>
      </div>
      <div ref={mountRef} className={styles.term} />
    </div>
  );
}
