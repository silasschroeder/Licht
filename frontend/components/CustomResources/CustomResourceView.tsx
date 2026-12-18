"use client";

import { useMemo, useState } from "react";
import tableStyles from "@/app/page.module.css";
import { useCustomResources } from "@/hooks/useCustomResources";
import type { CRDInfo } from "@/types/kubernetes";
import styles from "./CustomResources.module.css";

interface Props {
  crd: CRDInfo;
  namespace: string | null;
  formatAge: (iso: string | null | undefined) => string;
  onOpen: (crd: CRDInfo, namespace: string | null, name: string) => void;
}

/**
 * Generic table for any custom resource type: Name, Namespace (namespaced
 * CRDs), the CRD's additionalPrinterColumns, Age. Read-only; a row opens the
 * YAML drawer.
 */
export function CustomResourceView({ crd, namespace, formatAge, onOpen }: Props) {
  const { data, loading, error } = useCustomResources(crd, namespace);
  const [filter, setFilter] = useState("");
  const namespaced = crd.scope === "Namespaced";
  const columns = data?.columns ?? crd.columns;

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const items = data?.items ?? [];
    return q ? items.filter((r) => r.name.toLowerCase().includes(q)) : items;
  }, [data, filter]);

  return (
    <div>
      <div className={styles.meta}>
        <span className={styles.gvk}>
          {crd.group}/{crd.version}
        </span>
        <span className={styles.scope}>{namespaced ? "namespaced" : "cluster-scoped"}</span>
        {crd.shortNames.length > 0 && (
          <span className={styles.short}>short: {crd.shortNames.join(", ")}</span>
        )}
        <input
          className={styles.filter}
          type="search"
          placeholder={`Filter ${crd.kind} by name`}
          aria-label={`Filter ${crd.kind} by name`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      {error && !data && (
        <div className={styles.error} role="alert">
          Could not load {crd.kind} resources: {error}
        </div>
      )}
      {loading && !data && <div className={styles.state}>Loading {crd.kind}...</div>}

      {data && rows.length === 0 && (
        <div className={styles.state}>
          {filter
            ? `No ${crd.kind} matches "${filter}".`
            : namespaced && namespace
              ? `No ${crd.kind} in namespace "${namespace}". Pick All namespaces to look wider.`
              : `No ${crd.kind} resources in this cluster.`}
        </div>
      )}

      {data && rows.length > 0 && (
        <div className={tableStyles.tableRegion}>
          <div className={tableStyles.tableWrapper}>
            <div className={tableStyles.tableInner}>
              <table
                className={tableStyles.table}
                role="table"
                aria-label={`${crd.kind} table`}
                data-testid="custom-resource-table"
              >
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    {namespaced && <th scope="col">Namespace</th>}
                    {columns.map((c) => (
                      <th key={c.name} scope="col">
                        {c.name}
                      </th>
                    ))}
                    <th scope="col">Age</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.namespace}/${r.name}`}>
                      <td>{r.name}</td>
                      {namespaced && <td>{r.namespace}</td>}
                      {columns.map((c) => (
                        <td key={c.name}>{r.cells[c.name] ?? ""}</td>
                      ))}
                      <td>{formatAge(r.createdAt)}</td>
                      <td>
                        <button
                          className={tableStyles.resourceTab}
                          onClick={() => onOpen(crd, r.namespace || null, r.name)}
                          aria-label={`View YAML for ${r.name}`}
                        >
                          Interact
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
