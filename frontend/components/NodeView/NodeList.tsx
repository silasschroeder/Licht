"use client";

import { useState } from "react";
import type { Node } from "@/types/kubernetes";
import { useCapabilities } from "@/hooks/useCapabilities";
import { NodeActionDialog, type NodeAction } from "./NodeActionDialog";
import styles from "./NodeView.module.css";

interface Props {
  nodes: Node[];
  onOpen: (kind: string, namespace: string | null, name: string) => void;
}

const isControlPlane = (n: Node) => /control-plane|master/.test(n.roles || "");

export function NodeList({ nodes, onOpen }: Props) {
  const { readOnly } = useCapabilities();
  const [dlg, setDlg] = useState<{ action: NodeAction; node: string } | null>(null);

  return (
    <>
      <ul className={styles.nodeList}>
        {nodes.map((node) => (
          <li key={node.name} className={styles.nodeRow} data-testid={`node-row-${node.name}`}>
            <button className={styles.nodeName} onClick={() => onOpen("Node", null, node.name)}>
              {node.name}
            </button>
            <span className={styles.nodeMeta}>{node.status || "-"}</span>
            {node.unschedulable && (
              <span className={styles.cordoned} data-testid={`node-cordoned-${node.name}`}>
                SchedulingDisabled
              </span>
            )}
            <span className={styles.nodeMeta}>{node.roles || "-"}</span>
            <span className={styles.nodeMeta}>{node.version || "-"}</span>
            <span className={styles.nodeMeta}>{node.age || "-"}</span>
            {!readOnly && (
              <span className={styles.rowActions}>
                <button
                  className={styles.btn}
                  onClick={() => setDlg({ action: node.unschedulable ? "uncordon" : "cordon", node: node.name })}
                  aria-label={`${node.unschedulable ? "Uncordon" : "Cordon"} ${node.name}`}
                >
                  {node.unschedulable ? "Uncordon" : "Cordon"}
                </button>
                {!isControlPlane(node) && (
                  <button
                    className={styles.btn}
                    onClick={() => setDlg({ action: "drain", node: node.name })}
                    aria-label={`Drain ${node.name}`}
                  >
                    Drain
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
        {nodes.length === 0 && <li className={styles.empty}>no nodes visible</li>}
      </ul>
      {dlg && <NodeActionDialog action={dlg.action} node={dlg.node} onClose={() => setDlg(null)} />}
    </>
  );
}
