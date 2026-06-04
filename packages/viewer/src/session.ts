/**
 * session.ts — the launcher handshake.
 *
 * The launcher server (`@tome/server`) serves `index.html` with a per-session
 * token injected as `<meta name="tome-session-token" content="<64-hex>">`. That
 * token gates every `/api/*` route (E-SEC4). This module:
 *
 *   - reads the token (absent ⇒ STATIC mode: no launcher, no narration),
 *   - wraps `fetch` to attach the `x-tome-token` header, and
 *   - wraps `EventSource` to attach `?token=` (an EventSource can't set headers).
 *
 * Everything the front end does against the server goes through here so the
 * token is never forgotten and the launcher-vs-static decision is made once.
 */

/** Read the injected session token, or null when it is absent (static mode). */
export function readSessionToken(): string | null {
  const meta = document.querySelector('meta[name="tome-session-token"]');
  const token = meta?.getAttribute("content")?.trim();
  // The server injects a real 64-hex token; treat empty/placeholder as absent.
  if (!token || !/^[a-f0-9]{16,}$/i.test(token)) return null;
  return token;
}

/** True when served by the launcher (a token is present). */
export function isLauncherMode(): boolean {
  return readSessionToken() !== null;
}

/** Append the session token to a URL's query string (for EventSource). */
export function withToken(path: string, token: string): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}token=${encodeURIComponent(token)}`;
}

/** Build a launcher EventSource with the token in the query string. */
export function apiEventSource(path: string, token: string): EventSource {
  return new EventSource(withToken(path, token));
}

/** Error thrown when an `/api/*` call returns a non-2xx status. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** `fetch` an `/api/*` route with the session token header attached. */
export async function apiFetch<T = unknown>(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-tome-token", token);
  const res = await fetch(path, { ...init, headers, cache: "no-store" });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) detail = body.error;
    } catch {
      /* non-JSON body — keep the status line */
    }
    throw new ApiError(detail, res.status);
  }
  return (await res.json()) as T;
}
