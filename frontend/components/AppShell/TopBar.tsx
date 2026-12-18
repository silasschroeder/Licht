"use client";

import { useCapabilities } from "@/hooks/useCapabilities";
import styles from "./TopBar.module.css";

interface TopBarProps {
  namespaces: string[];
  selectedNamespace: string | null;
  onNamespaceChange: (ns: string | null) => void;
  connectionState: "connecting" | "live" | "reconnecting";
  lastUpdated: Date | null;
  onSearchClick: () => void;
  onCreateClick: () => void;
  onAIClick: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}

const CONNECTION_LABEL = {
  connecting: "connecting",
  live: "live",
  reconnecting: "reconnecting",
} as const;

export default function TopBar({
  namespaces,
  selectedNamespace,
  onNamespaceChange,
  connectionState,
  lastUpdated,
  onSearchClick,
  onCreateClick,
  onAIClick,
  theme,
  onToggleTheme,
}: TopBarProps) {
  const { readOnly } = useCapabilities();
  return (
    <header className={styles.bar}>
      <span className={styles.host}>kubernetes.default.svc</span>

      <label className={styles.scope}>
        <span className={styles.scopeLabel}>ns</span>
        <select
          className={styles.scopeSelect}
          value={selectedNamespace ?? ""}
          onChange={(e) => onNamespaceChange(e.target.value || null)}
          aria-label="Namespace scope"
        >
          <option value="">all namespaces</option>
          {namespaces.map((ns) => (
            <option key={ns} value={ns}>
              {ns}
            </option>
          ))}
        </select>
      </label>

      <button
        className={styles.search}
        onClick={onSearchClick}
        aria-label="Search resources"
      >
        <span>Search</span>
        <kbd className={styles.kbd}>⌘K</kbd>
      </button>

      {readOnly ? (
        <span
          className={styles.readOnly}
          title="Writes are disabled on this server (READ_ONLY=true)"
          data-testid="read-only-badge"
        >
          read-only
        </span>
      ) : (
        <button
          className={styles.create}
          onClick={onCreateClick}
          aria-label="Create resource"
        >
          <span className={styles.createPlus} aria-hidden>
            +
          </span>
          <span>New</span>
        </button>
      )}

      <button
        className={styles.create}
        onClick={onAIClick}
        aria-label="Open AI assistant"
      >
        <span>Ask AI</span>
      </button>

      <div className={styles.right}>
        <span
          className={`${styles.conn} ${styles[connectionState]}`}
          title={lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString()}` : ""}
        >
          <span className={styles.dot} aria-hidden />
          {CONNECTION_LABEL[connectionState]}
        </span>
        <button
          className={styles.themeToggle}
          onClick={onToggleTheme}
          aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}
        >
          {theme === "light" ? "dark" : "light"}
        </button>
      </div>
    </header>
  );
}
