"use client";

import { useState } from "react";
import styles from "./ResourceRail.module.css";
import type { CRDInfo } from "@/types/kubernetes";

// All views the rail can navigate. Home is standalone; the rest live under a
// group. Short mono marks instead of icons, matching the monospace identity.
export type RailView =
  | "home"
  | "health"
  | "events"
  | "ops"
  | "lint"
  | "namespaces"
  | "nodes"
  | "pods"
  | "deployments"
  | "services"
  | "replicaSets"
  | "statefulSets"
  | "daemonSets"
  | "jobs"
  | "cronJobs"
  | "persistentVolumeClaims"
  | "persistentVolumes"
  | "storageClasses"
  | "ingresses"
  | "horizontalPodAutoscalers"
  | "configMaps"
  | "secrets"
  | "serviceAccounts"
  | "roles"
  | "clusterRoles"
  | "roleBindings"
  | "clusterRoleBindings"
  | "helm"
  | `crd:${string}`; // custom resource type, keyed by CRD name (plural.group)

export const crdView = (crd: CRDInfo): RailView => `crd:${crd.name}`;

type GroupId = "troubleshooting" | "resources" | "access" | "apps";

interface RailItem {
  key: RailView;
  label: string;
  mark: string;
  group?: GroupId; // absent = standalone top-level entry
}

// Order in this array IS render order. Add a future child by inserting a row
// with the right group; no other change needed.
const ITEMS: RailItem[] = [
  { key: "home", label: "Home", mark: "ho" },
  { key: "health", label: "Health", mark: "he", group: "troubleshooting" },
  { key: "events", label: "Events", mark: "ev", group: "troubleshooting" },
  { key: "ops", label: "AI Ops", mark: "ai", group: "troubleshooting" },
  { key: "lint", label: "Lint", mark: "li", group: "troubleshooting" },
  { key: "namespaces", label: "Namespaces", mark: "ns", group: "resources" },
  { key: "nodes", label: "Nodes", mark: "no", group: "resources" },
  { key: "pods", label: "Pods", mark: "po", group: "resources" },
  { key: "deployments", label: "Deployments", mark: "de", group: "resources" },
  { key: "services", label: "Services", mark: "sv", group: "resources" },
  { key: "replicaSets", label: "ReplicaSets", mark: "rs", group: "resources" },
  { key: "statefulSets", label: "StatefulSets", mark: "ss", group: "resources" },
  { key: "daemonSets", label: "DaemonSets", mark: "ds", group: "resources" },
  { key: "jobs", label: "Jobs", mark: "jo", group: "resources" },
  { key: "cronJobs", label: "CronJobs", mark: "cj", group: "resources" },
  { key: "configMaps", label: "ConfigMaps", mark: "cm", group: "resources" },
  { key: "secrets", label: "Secrets", mark: "se", group: "resources" },
  { key: "ingresses", label: "Ingresses", mark: "in", group: "resources" },
  { key: "persistentVolumeClaims", label: "PVCs", mark: "pc", group: "resources" },
  { key: "persistentVolumes", label: "PVs", mark: "pv", group: "resources" },
  { key: "storageClasses", label: "StorageClasses", mark: "sc", group: "resources" },
  { key: "horizontalPodAutoscalers", label: "HPAs", mark: "hp", group: "resources" },
  { key: "serviceAccounts", label: "ServiceAccounts", mark: "sa", group: "access" },
  { key: "roles", label: "Roles", mark: "ro", group: "access" },
  { key: "clusterRoles", label: "ClusterRoles", mark: "cr", group: "access" },
  { key: "roleBindings", label: "RoleBindings", mark: "rb", group: "access" },
  { key: "clusterRoleBindings", label: "ClusterRoleBindings", mark: "cb", group: "access" },
  { key: "helm", label: "Helm Releases", mark: "hr", group: "apps" },
];

const GROUP_LABELS: Record<GroupId, string> = {
  troubleshooting: "Troubleshooting",
  resources: "Resources",
  access: "Access (read-only)",
  apps: "Apps (read-only)",
};

interface ResourceRailProps {
  active: RailView;
  counts: Record<string, number>;
  crds?: CRDInfo[];
  onSelect: (view: RailView) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}

export default function ResourceRail({
  active,
  counts,
  crds = [],
  onSelect,
  collapsed,
  onToggleCollapsed,
}: ResourceRailProps) {
  const [open, setOpen] = useState<Record<GroupId, boolean>>({
    troubleshooting: true,
    resources: true,
    access: true,
    apps: true,
  });
  const [crdOpen, setCrdOpen] = useState(true);
  // API groups the user folded open; the one holding the active view is
  // always open. Folded by default: a cluster can carry dozens of groups.
  const [openApiGroups, setOpenApiGroups] = useState<Record<string, boolean>>({});

  // The group holding the active view is always treated as open, so a folded
  // group can never hide the current view (e.g. after a Cmd+K jump).
  const activeGroup = ITEMS.find((i) => i.key === active)?.group;

  const renderItem = (item: RailItem) => {
    const isActive = item.key === active;
    const count = counts[item.key] ?? 0;
    const isChild = !!item.group;
    return (
      <li key={item.key}>
        <button
          className={`${styles.item} ${isChild ? styles.child : ""} ${
            isActive ? styles.active : ""
          }`}
          onClick={() => onSelect(item.key)}
          aria-current={isActive ? "page" : undefined}
          title={item.label}
        >
          <span className={styles.mark}>{item.mark}</span>
          <span className={styles.label}>{item.label}</span>
          {count > 0 && <span className={styles.count}>{count}</span>}
        </button>
      </li>
    );
  };

  const rows: React.ReactNode[] = [];
  let prevGroup: GroupId | undefined;
  for (const item of ITEMS) {
    // Emit a group header when entering a new group (expanded mode only).
    if (item.group && item.group !== prevGroup && !collapsed) {
      const g = item.group;
      rows.push(
        <li key={`group-${g}`}>
          <button
            className={styles.groupHeader}
            onClick={() => setOpen((o) => ({ ...o, [g]: !o[g] }))}
            aria-expanded={open[g] || activeGroup === g}
          >
            <span className={styles.chevron} aria-hidden>
              {open[g] || activeGroup === g ? "▾" : "▸"}
            </span>
            <span className={styles.groupLabel}>{GROUP_LABELS[g]}</span>
          </button>
        </li>
      );
    }
    prevGroup = item.group;

    // In expanded mode, hide children of a folded group (unless it is active).
    if (item.group && !collapsed) {
      const groupOpen = open[item.group] || activeGroup === item.group;
      if (!groupOpen) continue;
    }
    rows.push(renderItem(item));
  }

  // Custom Resources: one header, then a folder per API group (expanded mode
  // only; a flat list of CRD marks would swamp the collapsed rail).
  if (!collapsed && crds.length > 0) {
    const byGroup = new Map<string, CRDInfo[]>();
    for (const c of crds) byGroup.set(c.group, [...(byGroup.get(c.group) ?? []), c]);
    const activeCrdGroup = crds.find((c) => crdView(c) === active)?.group;
    const crdSectionOpen = crdOpen || !!activeCrdGroup;

    rows.push(
      <li key="group-crds">
        <button
          className={styles.groupHeader}
          onClick={() => setCrdOpen((o) => !o)}
          aria-expanded={crdSectionOpen}
        >
          <span className={styles.chevron} aria-hidden>
            {crdSectionOpen ? "▾" : "▸"}
          </span>
          <span className={styles.groupLabel}>Custom Resources</span>
          <span className={styles.groupCount}>{crds.length}</span>
        </button>
      </li>
    );
    if (crdSectionOpen) {
      for (const [group, list] of byGroup) {
        const groupOpen = openApiGroups[group] || activeCrdGroup === group;
        rows.push(
          <li key={`api-${group}`}>
            <button
              className={styles.apiGroupHeader}
              onClick={() => setOpenApiGroups((o) => ({ ...o, [group]: !o[group] }))}
              aria-expanded={groupOpen}
              title={group}
            >
              <span className={styles.chevron} aria-hidden>
                {groupOpen ? "▾" : "▸"}
              </span>
              <span className={styles.apiGroupLabel}>{group}</span>
              <span className={styles.groupCount}>{list.length}</span>
            </button>
          </li>
        );
        if (!groupOpen) continue;
        for (const crd of list) {
          const key = crdView(crd);
          const isActive = key === active;
          rows.push(
            <li key={key}>
              <button
                className={`${styles.item} ${styles.child} ${styles.crdItem} ${
                  isActive ? styles.active : ""
                }`}
                onClick={() => onSelect(key)}
                aria-current={isActive ? "page" : undefined}
                title={`${crd.kind} (${crd.name})`}
              >
                <span className={styles.mark}>{crd.kind.slice(0, 2).toLowerCase()}</span>
                <span className={styles.label}>{crd.kind}</span>
              </button>
            </li>
          );
        }
      }
    }
  }

  return (
    <nav
      className={`${styles.rail} ${collapsed ? styles.collapsed : ""}`}
      aria-label="Navigation"
    >
      <div className={styles.logo}>
        <button
          className={styles.logoMark}
          onClick={onToggleCollapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          L
        </button>
        <span className={styles.logoWord}>Licht</span>
        <button
          className={styles.collapseButton}
          onClick={onToggleCollapsed}
          aria-label="Collapse sidebar"
        >
          «
        </button>
      </div>
      <ul className={styles.list}>{rows}</ul>
    </nav>
  );
}
