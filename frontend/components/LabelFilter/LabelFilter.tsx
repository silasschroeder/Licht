"use client";

import { parseLabelSelector } from "@/lib/labelSelector";
import styles from "./LabelFilter.module.css";

interface LabelFilterProps {
  value: string;
  onChange: (v: string) => void;
  /** matches / total, shown while a selector is active */
  matched?: number;
  total?: number;
  loading?: boolean;
  serverError?: string | null;
}

export function LabelFilter({ value, onChange, matched, total, loading, serverError }: LabelFilterProps) {
  const parsed = parseLabelSelector(value);
  const clientError = parsed.ok ? null : parsed.error;
  const error = clientError ?? serverError ?? null;
  const active = value.trim() !== "" && !clientError;

  return (
    <div className={styles.bar}>
      <label className={styles.label} htmlFor="label-selector-input">
        labels
      </label>
      <input
        id="label-selector-input"
        className={`${styles.input} ${error ? styles.invalid : ""}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="app=web,tier!=db   env in (a,b)   !key"
        spellCheck={false}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "label-selector-error" : undefined}
        data-testid="label-selector-input"
      />
      {value !== "" && (
        <button className={styles.clear} onClick={() => onChange("")} aria-label="Clear label selector">
          clear
        </button>
      )}
      {active && !error && total !== undefined && (
        <span className={styles.count} role="status" data-testid="label-selector-count">
          {loading ? "matching..." : `${matched ?? 0} of ${total}`}
        </span>
      )}
      {error && (
        <span id="label-selector-error" className={styles.error} role="alert" data-testid="label-selector-error">
          {error}
        </span>
      )}
    </div>
  );
}
