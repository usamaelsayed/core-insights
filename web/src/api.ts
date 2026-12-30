// Small fetch wrapper. Every write is JSON (the API refuses anything else).
// `draft`: the unfinished form this post completes; the server removes it, and refuses it a second time.
export class ApiError extends Error {
  constructor(public status: number, public body: any) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
  }
}

export async function api<T = any>(path: string, init: { method?: string; body?: unknown; draft?: string } = {}): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const res = await fetch(`/api${path}`, {
    method,
    // The server refuses any change not marked as JSON (its cross-site protection), a DELETE without a body included.
    headers: method === "GET" ? {} : { "content-type": "application/json", ...(init.draft ? { "x-draft": init.draft } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
  });
  const body = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/")) window.dispatchEvent(new Event("ci:unauthorized"));
    throw new ApiError(res.status, body);
  }
  return body as T;
}

export const qs = (params: Record<string, string | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};
