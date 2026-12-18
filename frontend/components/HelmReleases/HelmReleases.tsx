"use client";

import tableStyles from "@/app/page.module.css";
import { useHelmReleases } from "@/hooks/useCustomResources";
import styles from "./HelmReleases.module.css";

interface Props {
  namespace: string | null;
  formatAge: (iso: string | null | undefined) => string;
}

// Helm release status -> status token family.
function tone(status: string): string {
  switch (status) {
    case "deployed":
      return styles.ok;
    case "failed":
      return styles.bad;
    case "unknown":
    case "uninstalled":
    case "superseded":
      return styles.muted;
    default: // pending-install, pending-upgrade, pending-rollback, uninstalling
      return styles.warn;
  }
}

/** Read-only list of Helm v3 releases (latest revision each). */
export function HelmReleases({ namespace, formatAge }: Props) {
  const { data, loading, error } = useHelmReleases(true, namespace);

  if (error && !data) {
    return (
      <div className={styles.error} role="alert">
        Could not load Helm releases: {error}
      </div>
    );
  }
  if (loading && !data) return <div className={styles.state}>Loading releases...</div>;
  if (!data || data.length === 0) {
    return (
      <div className={styles.state}>
        {namespace
          ? `No Helm releases in namespace "${namespace}".`
          : "No Helm releases found. Releases installed with Helm 3 appear here."}
      </div>
    );
  }

  return (
    <div className={tableStyles.tableRegion}>
      <div className={tableStyles.tableWrapper}>
        <div className={tableStyles.tableInner}>
          <table
            className={tableStyles.table}
            role="table"
            aria-label="Helm releases table"
            data-testid="helm-table"
          >
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Namespace</th>
                <th scope="col">Chart</th>
                <th scope="col">Version</th>
                <th scope="col">App version</th>
                <th scope="col">Status</th>
                <th scope="col">Revision</th>
                <th scope="col">Updated (age)</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={`${r.namespace}/${r.name}`}>
                  <td>{r.name}</td>
                  <td>{r.namespace}</td>
                  <td>{r.chart || "-"}</td>
                  <td>{r.version || "-"}</td>
                  <td>{r.appVersion || "-"}</td>
                  <td>
                    <span className={`${styles.badge} ${tone(r.status)}`}>
                      <span className={styles.dot} />
                      {r.status || "unknown"}
                    </span>
                  </td>
                  <td>{r.revision}</td>
                  <td title={r.updated}>{formatAge(r.updated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
