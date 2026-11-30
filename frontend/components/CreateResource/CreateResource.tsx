"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { backdropVariants, slideRightVariants } from "@/lib/animations";
import styles from "./CreateResource.module.css";
import {
  TEMPLATES,
  TEMPLATE_KINDS,
  TemplateKind,
  FormState,
  formToYaml,
} from "./templates";

interface CreateResourceProps {
  isOpen: boolean;
  onClose: () => void;
  namespaces: string[];
  selectedNamespace: string | null;
  onCreated: () => void;
}

type Mode = "form" | "yaml";

const CloseIcon = () => (
  <svg className={styles.closeIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

export function CreateResource({
  isOpen,
  onClose,
  namespaces,
  selectedNamespace,
  onCreated,
}: CreateResourceProps) {
  const defaultNs = selectedNamespace ?? namespaces[0] ?? "default";

  const [kind, setKind] = useState<TemplateKind>("Deployment");
  const [mode, setMode] = useState<Mode>("form");
  const [form, setForm] = useState<FormState>(() =>
    TEMPLATES["Deployment"].defaultForm(defaultNs)
  );
  const [yamlText, setYamlText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset to a fresh template whenever the dialog opens.
  useEffect(() => {
    if (!isOpen) return;
    setKind("Deployment");
    setMode("form");
    setForm(TEMPLATES["Deployment"].defaultForm(defaultNs));
    setError(null);
    // defaultNs intentionally captured on open; namespaces rarely change mid-dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Switching template kind resets the form to that template's defaults.
  function selectKind(next: TemplateKind) {
    setKind(next);
    setForm(TEMPLATES[next].defaultForm(defaultNs));
    setError(null);
  }

  // When entering YAML mode, seed the editor from the current form state so
  // edits carry over. Form mode stays the source of truth until then.
  function switchMode(next: Mode) {
    if (next === "yaml") setYamlText(formToYaml(kind, form));
    setMode(next);
  }

  function setField(key: string, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  async function handleCreate() {
    setSubmitting(true);
    setError(null);
    const body = mode === "yaml" ? yamlText : formToYaml(kind, form);
    try {
      const res = await fetch("/api/resource", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/x-yaml" },
        body,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `Create failed: ${res.status}`);
      }
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (typeof document === "undefined") return null;

  const template = TEMPLATES[kind];

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            className={styles.overlay}
            variants={backdropVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            onClick={onClose}
          />
          <motion.div
            className={styles.panel}
            variants={slideRightVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            role="dialog"
            aria-label="Create resource"
          >
            <div className={styles.header}>
              <div className={styles.headerInfo}>
                <div className={styles.headerKind}>Create</div>
                <div className={styles.headerName}>New {kind}</div>
              </div>
              <button className={styles.closeButton} onClick={onClose} aria-label="Close">
                <CloseIcon />
              </button>
            </div>

            <div className={styles.pickerRow}>
              {TEMPLATE_KINDS.map((k) => (
                <button
                  key={k}
                  className={`${styles.pickerChip} ${k === kind ? styles.pickerChipActive : ""}`}
                  onClick={() => selectKind(k)}
                >
                  {k}
                </button>
              ))}
            </div>

            <div className={styles.modeRow}>
              <button
                className={`${styles.modeButton} ${mode === "form" ? styles.modeButtonActive : ""}`}
                onClick={() => switchMode("form")}
              >
                Form
              </button>
              <button
                className={`${styles.modeButton} ${mode === "yaml" ? styles.modeButtonActive : ""}`}
                onClick={() => switchMode("yaml")}
              >
                YAML
              </button>
            </div>

            <div className={styles.content}>
              {mode === "form" ? (
                <div className={styles.form}>
                  {template.fields.map((field) => (
                    <label key={field.key} className={styles.field}>
                      <span className={styles.fieldLabel}>{field.label}</span>
                      {field.type === "select" ? (
                        <select
                          className={styles.input}
                          value={form[field.key] ?? ""}
                          onChange={(e) => setField(field.key, e.target.value)}
                        >
                          {(field.options ?? []).map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className={styles.input}
                          type={field.type === "number" ? "number" : "text"}
                          value={form[field.key] ?? ""}
                          placeholder={field.placeholder}
                          onChange={(e) => setField(field.key, e.target.value)}
                        />
                      )}
                    </label>
                  ))}
                </div>
              ) : (
                <div className={styles.yamlWrapper}>
                  <textarea
                    className={styles.yamlTextarea}
                    value={yamlText}
                    onChange={(e) => setYamlText(e.target.value)}
                    spellCheck={false}
                  />
                </div>
              )}
            </div>

            {error && <div className={styles.error}>{error}</div>}

            <div className={styles.footer}>
              <button className={styles.cancelButton} onClick={onClose} disabled={submitting}>
                Cancel
              </button>
              <button
                className={styles.createButton}
                onClick={handleCreate}
                disabled={submitting}
              >
                {submitting ? "Creating…" : "Create"}
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>,
    document.body
  );
}
