// Initial REST load for the dashboard. Core kinds are required: any failure
// rejects (the UI shows the load error). Optional kinds (RBAC, which many
// least-privilege ServiceAccounts cannot list) fail soft: the result is an
// empty list and the key is reported in `unavailable` so the view can say why.

export const OPTIONAL_KEYS: ReadonlySet<string> = new Set([
  "roles",
  "clusterRoles",
  "roleBindings",
  "clusterRoleBindings",
  "storageClasses",
]);

export interface InitialLoadResult {
  data: Record<string, any>;
  /** optional keys that could not be listed (e.g. 403), mapped to HTTP status (0 = network). */
  unavailable: Record<string, number>;
}

export async function loadInitial(
  endpoints: Record<string, string>,
  fetchFn: typeof fetch = fetch,
  apiBase = "",
  optional: ReadonlySet<string> = OPTIONAL_KEYS
): Promise<InitialLoadResult> {
  const unavailable: Record<string, number> = {};
  const entries = await Promise.all(
    Object.entries(endpoints).map(async ([key, path]): Promise<[string, any]> => {
      try {
        const res = await fetchFn(`${apiBase}${path}`, { credentials: "include" });
        if (!res.ok) {
          if (optional.has(key)) {
            unavailable[key] = res.status;
            return [key, []];
          }
          throw new Error(`Failed ${key} (${res.status})`);
        }
        return [key, await res.json()];
      } catch (e) {
        if (optional.has(key)) {
          unavailable[key] = unavailable[key] ?? 0;
          return [key, []];
        }
        throw e;
      }
    })
  );
  return { data: Object.fromEntries(entries), unavailable };
}
