/**
 * router.ts — URL <-> reading-state contract for the Tome viewer.
 *
 * Owns the hash-based deep-link format and scroll-position persistence.
 * This module is SELF-CONTAINED: no DOM rendering, no imports from other
 * viewer modules. Tier 2 wires it to the rest of the app.
 *
 * Hash format:   #/<book-slug>/<chapter-slug>
 *   - book-slug:    the library BookMeta.slug (already stable, server-assigned)
 *   - chapter-slug: chapterSlug(chapter.businessTitle) — see below
 *   - chapter is optional: #/<book-slug> opens the book at the cover/home
 *
 * Examples:
 *   #/klikor                       → open "klikor" at cover
 *   #/klikor/the-front-desk        → open "klikor" scrolled to chapter
 *   (anything else)                → ignored; treated as { book: null, chapter: null }
 *
 * Scroll persistence:
 *   keyed by "tome.scroll.<book>/<chapter|''>", value = scrollTop as string.
 *   try/catch mirrors the pattern in store.ts.
 */

/* ── Types ─────────────────────────────────────────────────────────────────── */

/** The reading state decoded from the current URL hash. */
export interface Route {
  /** Library slug of the open book, or null if no book is selected. */
  book: string | null;
  /** Slugified chapter businessTitle, or null if at the book cover/home. */
  chapter: string | null;
}

/* ── Internal helpers ──────────────────────────────────────────────────────── */

/** Parse a raw hash string (with or without the leading '#') into a Route. */
function parseHash(raw: string): Route {
  // Strip leading '#'
  const hash = raw.startsWith("#") ? raw.slice(1) : raw;
  // Must start with '/'
  if (!hash.startsWith("/")) return { book: null, chapter: null };
  // Split on '/' — first segment is book, second is chapter (optional)
  const parts = hash.slice(1).split("/");
  const book = parts[0] ? decodeURIComponent(parts[0]) : null;
  if (!book) return { book: null, chapter: null };
  const chapter = parts[1] ? decodeURIComponent(parts[1]) : null;
  return { book, chapter };
}

function buildHash(book: string | null, chapter: string | null): string {
  if (!book) return "";
  const base = `/${encodeURIComponent(book)}`;
  return chapter ? `${base}/${encodeURIComponent(chapter)}` : base;
}

function scrollKey(book: string, chapter: string | null): string {
  return `tome.scroll.${book}/${chapter ?? ""}`;
}

/* ── Public API ────────────────────────────────────────────────────────────── */

/**
 * Read the current route from `window.location.hash`.
 * Returns `{ book: null, chapter: null }` for any malformed or absent hash.
 */
export function readRoute(): Route {
  return parseHash(window.location.hash);
}

/**
 * Write a new route to the URL hash.
 *
 * @param book     Library slug (BookMeta.slug). Pass null to clear the route.
 * @param chapter  Slugified chapter businessTitle (from chapterSlug). Pass null
 *                 to link to the book's cover/home without a chapter selection.
 * @param opts     replace:true uses history.replaceState (no new history entry).
 */
export function writeRoute(
  book: string | null,
  chapter: string | null,
  opts?: { replace?: boolean },
): void {
  const hash = buildHash(book, chapter);
  const newUrl = hash ? `#${hash}` : window.location.pathname + window.location.search;
  if (opts?.replace) {
    history.replaceState(null, "", newUrl);
  } else {
    history.pushState(null, "", newUrl);
  }
}

/**
 * Register a callback for route changes (hashchange + popstate).
 * The callback receives the new Route and a meta object indicating whether
 * the change was triggered by the browser Back/Forward buttons (popState:true)
 * or by a writeRoute / direct hash edit (popState:false).
 *
 * Returns a cleanup function that removes the listeners.
 */
export function onRouteChange(
  cb: (route: Route, meta: { popState: boolean }) => void,
): () => void {
  const onHashChange = (): void => {
    cb(readRoute(), { popState: false });
  };
  const onPopState = (): void => {
    cb(readRoute(), { popState: true });
  };
  window.addEventListener("hashchange", onHashChange);
  window.addEventListener("popstate", onPopState);
  return (): void => {
    window.removeEventListener("hashchange", onHashChange);
    window.removeEventListener("popstate", onPopState);
  };
}

/**
 * Convert a chapter's `businessTitle` to a stable URL slug.
 *
 * Rules:
 *   - Lowercase
 *   - Unicode letters and digits are kept; everything else becomes a hyphen
 *   - Run of hyphens collapsed to one
 *   - Leading/trailing hyphens stripped
 *
 * Examples:
 *   "The Docs Department"  → "the-docs-department"
 *   "Front Door (Entry)"   → "front-door-entry"
 *   "API v2 — Gateway"     → "api-v2-gateway"
 *   "   spaces   "         → "spaces"
 *
 * Collision-resistance: the slug is derived solely from the title text and is
 * deterministic. Two chapters with identical businessTitles would produce the
 * same slug; Tier 2 resolves ambiguity by falling back to chapter.id matching
 * when multiple chapters share the same slug.
 */
export function chapterSlug(businessTitle: string): string {
  return businessTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Persist the scroll position for the given book + chapter to localStorage.
 * Keyed by book slug and chapter slug (or empty string for cover/home).
 * Silently ignores storage errors (mirrors store.ts pattern).
 *
 * @param book      BookMeta.slug
 * @param chapter   chapterSlug(businessTitle), or null for the book cover/home
 * @param scrollTop Element.scrollTop value to persist
 */
export function saveScroll(
  book: string,
  chapter: string | null,
  scrollTop: number,
): void {
  try {
    localStorage.setItem(scrollKey(book, chapter), String(scrollTop));
  } catch {
    /* storage unavailable — scroll position just won't persist this session */
  }
}

/**
 * Restore the previously persisted scroll position for the given book + chapter.
 * Returns null if nothing was stored or storage is unavailable.
 *
 * @param book    BookMeta.slug
 * @param chapter chapterSlug(businessTitle), or null for the book cover/home
 */
export function loadScroll(book: string, chapter: string | null): number | null {
  try {
    const raw = localStorage.getItem(scrollKey(book, chapter));
    if (raw === null) return null;
    const n = Number(raw);
    return isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
