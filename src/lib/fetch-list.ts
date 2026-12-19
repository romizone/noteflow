/**
 * GET a JSON array from the API. Throws on a non-2xx response (for example
 * 401 after the session expired) so callers never try to render an error
 * object as if it were a list.
 */
export async function fetchList<T>(url: string): Promise<T[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  const data = await res.json();
  return Array.isArray(data) ? (data as T[]) : [];
}
