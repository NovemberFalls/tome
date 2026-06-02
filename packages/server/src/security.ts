/**
 * Launcher-server security primitives (the board's E-SEC4).
 *
 * The server binds to 127.0.0.1 only, but a browser tab on the user's machine
 * can still be tricked by a malicious page into talking to a localhost server
 * (DNS-rebinding / CSRF). Two cheap, layered defenses close that:
 *
 *   1. HOST ALLOWLIST — every request's `Host` header must be exactly
 *      `localhost` or `127.0.0.1` (optionally with the bound port). A rebinding
 *      attack arrives with the attacker's hostname in `Host`, so this rejects it
 *      before any handler runs.
 *   2. PER-SESSION TOKEN — a random token is minted at startup and injected into
 *      the served `index.html`. Every `/api/*` call must present it (header
 *      `x-tome-token` or `?token=`). A cross-origin page cannot read the token
 *      out of our HTML (same-origin policy), so it cannot forge an API call.
 *
 * Both checks are constant work and run on every request. No external deps.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";

/** Mint a URL-safe, unguessable per-session token (32 bytes → 64 hex chars). */
export function mintSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Constant-time token comparison. Returns false for any length mismatch or a
 * missing candidate, so a timing side-channel can't leak the token's length.
 */
export function tokenMatches(expected: string, candidate: string | undefined | null): boolean {
  if (typeof candidate !== "string" || candidate.length !== expected.length) {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Is the request's `Host` header one we accept? We only ever serve loopback, so
 * the allowed hosts are `localhost` and `127.0.0.1`, with or without the bound
 * port. Anything else (an attacker's domain rebound to 127.0.0.1, or `0.0.0.0`)
 * is rejected. A missing Host header is rejected too (HTTP/1.1 requires it).
 */
export function hostAllowed(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  // Strip an optional :port suffix for the hostname comparison, but if a port is
  // present it must match the one we bound to (defense against odd proxies).
  const lower = hostHeader.toLowerCase().trim();
  const colon = lower.lastIndexOf(":");
  let host = lower;
  let suppliedPort: string | undefined;
  // Only treat a trailing :digits as a port (avoid mangling IPv6, which we don't serve).
  if (colon !== -1 && /^\d+$/.test(lower.slice(colon + 1))) {
    host = lower.slice(0, colon);
    suppliedPort = lower.slice(colon + 1);
  }
  if (host !== "localhost" && host !== "127.0.0.1") return false;
  if (suppliedPort !== undefined && suppliedPort !== String(port)) return false;
  return true;
}

/**
 * Extract the presented API token from a request: the `x-tome-token` header
 * first, then a `?token=` query parameter (for SSE/EventSource, which cannot set
 * custom headers in the browser). Returns undefined if neither is present.
 */
export function extractToken(
  headerToken: string | string[] | undefined,
  queryToken: string | null | undefined,
): string | undefined {
  if (typeof headerToken === "string" && headerToken) return headerToken;
  if (Array.isArray(headerToken) && headerToken[0]) return headerToken[0];
  if (typeof queryToken === "string" && queryToken) return queryToken;
  return undefined;
}
