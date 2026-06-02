/**
 * library.ts — the persistent library shelf (the headline feature).
 *
 * Unlike Obsidian's one-vault-at-a-time model, Tome keeps a persistent shelf of
 * every book you have built and lets you CYCLE between them on demand from the
 * left sidebar. The shelf is server-backed (launcher mode only):
 *
 *   GET    /api/library          → { books: BookMeta[] }   (the shelf)
 *   GET    /api/library/<slug>   → TomeBundle              (load one, render it)
 *   DELETE /api/library/<slug>   → { deleted }             (remove one)
 *
 * Clicking a spine fetches that book's bundle and renders it through the
 * existing viewer path (cover · TOC · floor plan · chapters · altitude · cites)
 * — that's the cycle-on-demand goal. The active book is highlighted. A `saved`
 * SSE event (scan/narrate) refreshes the shelf and highlights the new/updated
 * book. Each card carries a Delete affordance.
 *
 * STATIC mode (no session token) has no library API, so the shelf is hidden and
 * a "launcher only" note is shown instead.
 */
import type { TomeBundle } from "@tome/shared";
import { apiFetch, ApiError } from "./session.js";
import { clear, el } from "./dom.js";

/** The lightweight shelf card the server lists (mirrors server `BookMeta`). */
export interface BookMeta {
  slug: string;
  title: string;
  source: string;
  sourcePath: string;
  primaryLanguage: string;
  chapters: number;
  narrated: boolean;
  model: string;
  provider: string;
  qualityTier: string;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryDeps {
  /** Session token (launcher mode). */
  token: string;
  /** Render a loaded bundle through the existing viewer path. */
  render: (bundle: TomeBundle) => void;
  showError: (msg: string) => void;
  clearError: () => void;
  /**
   * A book just became the one on screen (opened from the shelf). The rail's
   * Narrate control binds to this book's `sourcePath` + bundle so "Narrate this
   * book" always targets what the reader is showing.
   */
  onActiveBook?: (meta: BookMeta, bundle: TomeBundle) => void;
  /**
   * The active book was deleted. The reader is now showing stale content with no
   * book backing it — the caller must clear it back to the landing/empty state.
   * Only fired when the deleted slug was the active one (deleting a non-active
   * book just removes its card).
   */
  onActiveCleared?: () => void;
}

interface LibraryState {
  deps: LibraryDeps;
  shelf: HTMLElement;
  foot: HTMLElement;
  books: BookMeta[];
  activeSlug: string | null;
}

let state: LibraryState | null = null;

/**
 * Initialise the shelf against the given mounts. Fetches `/api/library` and
 * renders it. Returns once the first fetch resolves (errors are surfaced, not
 * thrown). Safe to call once per launcher session.
 */
export async function initLibrary(
  shelf: HTMLElement,
  foot: HTMLElement,
  deps: LibraryDeps,
): Promise<void> {
  state = { deps, shelf, foot, books: [], activeSlug: null };
  await refreshLibrary();
}

/** The slug of the book currently on screen (so callers can highlight it). */
export function getActiveSlug(): string | null {
  return state?.activeSlug ?? null;
}

/** How many books are currently on the shelf (drives first-run behaviour). */
export function bookCount(): number {
  return state?.books.length ?? 0;
}

/** Set the active slug + re-highlight (e.g. after a `saved` event names it). */
export function setActiveSlug(slug: string | null): void {
  if (!state) return;
  state.activeSlug = slug;
  renderShelf();
}

/** Re-fetch the shelf from the server and re-render it. */
export async function refreshLibrary(): Promise<void> {
  if (!state) return;
  try {
    const { books } = await apiFetch<{ books: BookMeta[] }>("/api/library", state.deps.token);
    state.books = books;
    renderShelf();
  } catch (err) {
    // A missing library API (older server) shouldn't kill the page — show a hint.
    state.books = [];
    renderShelf();
    if (!(err instanceof ApiError) || err.status !== 404) {
      // Non-404 errors are worth a console note; the empty shelf is visible.
      // eslint-disable-next-line no-console
      console.warn("Could not load the library:", (err as Error).message);
    }
  }
}

/**
 * React to a `saved` SSE event: merge/replace the meta into the shelf, mark it
 * active, and re-render. We refresh from the server too (to pick up the canonical
 * ordering) but apply the meta immediately so the highlight is instant.
 */
export function onBookSaved(meta: BookMeta): void {
  if (!state) return;
  const i = state.books.findIndex((b) => b.slug === meta.slug);
  if (i >= 0) state.books[i] = meta;
  else state.books.unshift(meta);
  state.activeSlug = meta.slug;
  renderShelf();
  // Reconcile ordering/identity with the server in the background.
  void refreshLibrary();
}

/* ── Loading a book on click (cycle-on-demand) ──────────────────────────────── */

async function openBook(slug: string): Promise<void> {
  if (!state) return;
  state.deps.clearError();
  // Optimistic highlight so the click feels instant.
  state.activeSlug = slug;
  renderShelf();
  try {
    const bundle = await apiFetch<TomeBundle>(
      `/api/library/${encodeURIComponent(slug)}`,
      state.deps.token,
    );
    state.deps.render(bundle);
    // Bind the rail Narrate control to the book now on screen so "Narrate this
    // book" targets its sourcePath (cycle-on-demand → narrate-on-demand).
    const meta = state.books.find((b) => b.slug === slug);
    if (meta) state.deps.onActiveBook?.(meta, bundle);
    window.scrollTo({ top: 0 });
  } catch (err) {
    state.deps.showError(`Could not open that book: ${(err as Error).message}`);
  }
}

async function removeBook(slug: string): Promise<void> {
  if (!state) return;
  try {
    await apiFetch<{ deleted: boolean }>(`/api/library/${encodeURIComponent(slug)}`, state.deps.token, {
      method: "DELETE",
    });
    // If the book we just deleted was the one on screen, the reader is now showing
    // stale content with nothing backing it. Clear the active slug and ask the
    // caller to reset the reader to landing — otherwise the user is "locked" on a
    // cover/floor-plan/chapters for a book that no longer exists. Deleting a
    // NON-active book only removes its card (handled by the refresh below).
    const wasActive = state.activeSlug === slug;
    if (wasActive) state.activeSlug = null;
    await refreshLibrary();
    if (wasActive) state.deps.onActiveCleared?.();
  } catch (err) {
    state.deps.showError(`Could not delete that book: ${(err as Error).message}`);
  }
}

/* ── Rendering ──────────────────────────────────────────────────────────────── */

function renderShelf(): void {
  if (!state) return;
  const { shelf, foot, books, activeSlug } = state;
  clear(shelf);

  if (books.length === 0) {
    shelf.append(
      el("p", { class: "shelf-empty" }, [
        "No books yet. Open a folder to build your first one — it joins the shelf automatically.",
      ]),
    );
  } else {
    for (const book of books) {
      shelf.append(bookCard(book, book.slug === activeSlug));
    }
  }

  const total = books.reduce((s, b) => s + b.chapters, 0);
  foot.textContent =
    books.length === 0
      ? "— shelf empty —"
      : `${books.length} book${books.length === 1 ? "" : "s"} · ${total} chapter${total === 1 ? "" : "s"}`;
}

function bookCard(book: BookMeta, active: boolean): HTMLElement {
  const card = el("div", {
    class: `book${active ? " active" : ""}`,
    role: "button",
    tabindex: "0",
    "data-slug": book.slug,
    "aria-pressed": String(active),
    "aria-label": `Open ${book.title}${active ? " (current)" : ""}`,
  });

  // Spine: a gradient bar (codex). The accent gradient comes from tokens.
  card.append(el("div", { class: "spine", "aria-hidden": "true" }));

  const meta = el("div", { class: "book-meta" });
  meta.append(el("div", { class: "book-title" }, [book.title]));
  meta.append(el("div", { class: "book-sub" }, [book.source]));

  const badges = el("div", { class: "book-badges" });
  badges.append(
    el("span", { class: "book-badge" }, [
      `${book.chapters} chapter${book.chapters === 1 ? "" : "s"}`,
    ]),
  );
  badges.append(
    book.narrated
      ? el("span", { class: "book-badge badge-narrated" }, ["✓ narrated"])
      : el("span", { class: "book-badge badge-structural" }, ["structural"]),
  );
  meta.append(badges);
  card.append(meta);

  // Delete affordance — a small trash button that doesn't trigger open.
  const del = el(
    "button",
    {
      type: "button",
      class: "book-delete",
      "aria-label": `Delete ${book.title}`,
      title: "Delete this book",
    },
    ["✕"],
  );
  del.addEventListener("click", (e) => {
    e.stopPropagation();
    void removeBook(book.slug);
  });
  card.append(del);

  // Click / keyboard to open (cycle-on-demand).
  card.addEventListener("click", () => void openBook(book.slug));
  card.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Enter" || ke.key === " ") {
      ke.preventDefault();
      void openBook(book.slug);
    }
  });

  return card;
}
