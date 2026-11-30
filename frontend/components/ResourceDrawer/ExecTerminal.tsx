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
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [namespace, name]);

  // Open the terminal + WebSocket once we have a container selected.
  useEffect(() => {
    if (!namespace || !name || !mountRef.current) return;
    setStatus("connecting");
    let disposed = false;
    let cleanup = () => {};

    (async () => {
      const { Terminal } = await import("@xterm/xterm");
      const { FitAddon } = await import("@xterm/addon-fit");
      if (disposed || !mountRef.current) return;

      const term = new Terminal({
        fontFamily: "var(--font-mono), monospace",
        fontSize: 13,
        cursorBlink: true,
        theme: { background: "#0b0e14" },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(mountRef.current);
      fit.fit();

      const proto = location.protocol === "https:" ? "wss" : "ws";
      const params = new URLSearchParams({ namespace, name });
      if (container) params.set("container", container);
      const ws = new WebSocket(
        `${proto}://${location.host}/api/pods/exec?${params}`
      );
      ws.binaryType = "arraybuffer";

      ws.onopen = () => setStatus("open");
      ws.onclose = () => setStatus("closed");
      ws.onmessage = (ev) => {
        const data =
          typeof ev.data === "string"
            ? ev.data
            : new TextDecoder().decode(ev.data as ArrayBuffer);
        term.write(data);
      };
      term.onData((d) => ws.readyState === WebSocket.OPEN && ws.send(d));

      const onResize = () => fit.fit();
      window.addEventListener("resize", onResize);

      cleanup = () => {
        window.removeEventListener("resize", onResize);
        ws.close();
        term.dispose();
      };
    })();

    return () => {
      disposed = true;
      cleanup();
    };
  }, [namespace, name, container]);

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
