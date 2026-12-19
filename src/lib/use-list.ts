import { useCallback, useEffect, useState } from "react";
import { fetchList } from "./fetch-list";

/**
 * Load a JSON array from the API and keep it in state.
 *
 * `error` holds the load failure, and pages may also put their own action
 * errors there with `setError`. A later successful load only clears the load
 * failure, so an action error stays visible after the list refreshes.
 */
export function useList<T>(url: string, loadErrorMessage: string) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await fetchList<T>(url);
        if (cancelled) return;
        setItems(data);
        setError((prev) => (prev === loadErrorMessage ? null : prev));
      } catch {
        if (!cancelled) setError(loadErrorMessage);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url, loadErrorMessage, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  return { items, setItems, loading, error, setError, reload };
}
