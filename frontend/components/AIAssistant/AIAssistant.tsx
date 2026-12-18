"use client";

import { useCapabilities } from "@/hooks/useCapabilities";
import { useEffect, useRef, useState } from "react";
import styles from "./AIAssistant.module.css";

interface ProposedAction {
  op: "apply" | "scale" | "restart" | "delete";
  kind: string;
  namespace: string;
  name: string;
  replicas?: number;
  yaml?: string;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  action?: ProposedAction | null;
}

interface AIContext {
  kind: string;
  namespace: string | null;
  name: string;
}

interface AIAssistantProps {
  isOpen: boolean;
  onClose: () => void;
  context: AIContext | null; // the object/problem the user clicked "Explain" on
  seedPrompt?: string | null; // auto-sent first message, e.g. "Explain this problem"
}

export function AIAssistant({
  isOpen,
  onClose,
  context,
  seedPrompt,
}: AIAssistantProps) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Check configuration once.
  useEffect(() => {
    fetch("/api/ai/status")
      .then((r) => r.json())
      .then((d) => setEnabled(!!d.enabled))
      .catch(() => setEnabled(false));
  }, []);

  // Auto-send a seed prompt when opened with one (e.g. from an Explain button).
  useEffect(() => {
    if (isOpen && seedPrompt && enabled) {
      setMessages([]);
      send(seedPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, seedPrompt, enabled]);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight);
  }, [messages, sending]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || sending) return;
    const next = [...messages, { role: "user" as const, content }];
    setMessages(next);
    setInput("");
    setSending(true);
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: next.map(({ role, content }) => ({ role, content })),
          context: context
            ? { kind: context.kind, namespace: context.namespace || "", name: context.name }
            : { kind: "", namespace: "", name: "" },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || "Request failed");
      setMessages((m) => [
        ...m,
        { role: "assistant", content: data.reply, action: data.action },
      ]);
    } catch (err) {
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          content: `Error: ${err instanceof Error ? err.message : "failed"}`,
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  if (!isOpen) return null;

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <span className={styles.title}>Assistant</span>
        <button className={styles.close} onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>

      {enabled === false ? (
        <div className={styles.disabled}>
          AI assistant is off. Set <code>ai.enabled</code> and an
          OpenAI-compatible <code>AI_BASE_URL</code>/<code>AI_MODEL</code> (plus
          an API key Secret) in the Helm values to enable it.
        </div>
      ) : (
        <>
          <div className={styles.messages} ref={scrollRef}>
            {context?.name && (
              <div className={styles.contextChip}>
                Context: {context.kind} {context.name}
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`${styles.msg} ${styles[m.role]}`}>
                <div className={styles.msgText}>{m.content}</div>
                {m.action && <ActionCard action={m.action} />}
              </div>
            ))}
            {sending && <div className={styles.thinking}>Thinking…</div>}
          </div>

          <form
            className={styles.inputRow}
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <input
              className={styles.input}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about the cluster, or describe a change…"
              disabled={sending || enabled === null}
            />
            <button className={styles.sendBtn} disabled={sending || !input.trim()}>
              Send
            </button>
          </form>
        </>
      )}
    </div>
  );
}

// ActionCard renders a model-proposed change and only executes it on an
// explicit Apply click, via the same endpoints the drawer buttons use.
function ActionCard({ action }: { action: ProposedAction }) {
  const { readOnly } = useCapabilities();
  const [state, setState] = useState<"idle" | "applying" | "done" | "error">(
    "idle"
  );
  const [msg, setMsg] = useState("");

  async function apply() {
    setState("applying");
    try {
      const res = await runAction(action);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || `Failed: ${res.status}`);
      }
      setState("done");
    } catch (err) {
      setState("error");
      setMsg(err instanceof Error ? err.message : "failed");
    }
  }

  const summary =
    action.op === "scale"
      ? `Scale ${action.kind} ${action.name} to ${action.replicas} replicas`
      : action.op === "restart"
      ? `Restart ${action.kind} ${action.name}`
      : action.op === "delete"
      ? `Delete ${action.kind} ${action.name}`
      : `Apply YAML to ${action.kind} ${action.name}`;

  return (
    <div className={styles.actionCard}>
      <div className={styles.actionSummary}>⚠ Proposed: {summary}</div>
      {action.yaml && <pre className={styles.actionYaml}>{action.yaml}</pre>}
      {state === "done" ? (
        <div className={styles.actionDone}>Applied.</div>
      ) : state === "error" ? (
        <div className={styles.actionError}>{msg}</div>
      ) : readOnly ? (
        <div className={styles.actionError}>
          Read-only mode: this change can only be applied by an admin with write access.
        </div>
      ) : (
        <button
          className={styles.applyBtn}
          onClick={apply}
          disabled={state === "applying"}
        >
          {state === "applying" ? "Applying…" : "Apply"}
        </button>
      )}
    </div>
  );
}

export function runAction(a: ProposedAction): Promise<Response> {
  const json = { "Content-Type": "application/json" };
  switch (a.op) {
    case "scale":
      return fetch("/api/scale", {
        method: "POST",
        headers: json,
        body: JSON.stringify({
          kind: a.kind,
          namespace: a.namespace,
          name: a.name,
          replicas: a.replicas,
        }),
      });
    case "restart":
      return fetch("/api/restart", {
        method: "POST",
        headers: json,
        body: JSON.stringify({ kind: a.kind, namespace: a.namespace, name: a.name }),
      });
    case "delete": {
      const p = new URLSearchParams({ kind: a.kind, name: a.name });
      if (a.namespace) p.set("namespace", a.namespace);
      return fetch(`/api/resource?${p}`, { method: "DELETE" });
    }
    case "apply":
    default:
      // CreateResource does a server-side apply (works for create AND update),
      // taking the full manifest as the body — no required query params.
      return fetch("/api/resource", {
        method: "POST",
        headers: { "Content-Type": "text/yaml" },
        body: a.yaml || "",
      });
  }
}
