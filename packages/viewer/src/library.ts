/**
 * library.ts — the persistent library shelf (the headline feature).
 *
 * Unlike Obsidian's one-vault-at-a-time model, Tome keeps a persistent shelf of
 * every book you have built and lets you CYCLE between them on demand from the
 * left rail. The shelf is server-backed (launcher mode only):
 *
 *   GET    /api/library          → { books: BookMeta[] }   (the shelf)
 *   GET    /api/library/<slug>   → TomeBundle              (load one, render it)
 *   DELETE /api/library/<slug>   → { deleted }             (remove one)
 *
 * Tier-2C DOM contract: each book is a COLLAPSIBLE TREE NODE in the left rail.
 *
 *   <div class="book" data-slug="<slug>" role="listitem" aria-expanded="false">
 *     <button class="book-head" type="button"
 *             aria-controls="book-toc-<slug>" aria-expanded="false">
 *       <div class="spine" aria-hidden="true"></div>
 *       <div class="book-meta">…title / sub / badges…</div>
 *       <span class="book-caret" aria-hidden="true">▸</span>
 *     </button>
 *     <ol class="book-toc toc" id="book-toc-<slug>" aria-label="Chapters">
 *       …renderChapterList fills this for the active book…
 *     </ol>
 *     <button class="book-delete" type="button" aria-label="Delete …">✕</button>
 *   </div>
 *
 * The active book has class `is-open` + `aria-expanded="true"` on both .book and
 * .book-head, and its .book-toc is populated via renderChapterList.
 * Clicking .book-head on an already-open book collapses it (toggle is-open)
 * without re-fetching. Clicking it on a different book opens that book.
 *
 * Active-chapter highlight (.toc-item.is-active) is managed by the Tier-2D
 * scroll-spy — this module does NOT touch it.
 *
 * STATIC mode (no session token) has no library API, so the shelf is hidden and
 * a "launcher only" note is shown instead.
 */
import type { TomeBundle } from "@tome/shared";
import { apiFetch, ApiError } from "./session.js";
import { clear, el } from "./dom.js";
import { renderChapterList } from "./render/book.js";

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
   * The persistent #narrate-bar element. When a book is active+open, library.ts
   * moves this element into the active card's .book-narrate-slot so it appears
   * inline below the chapter list. When no book is active it remains detached
   * (hidden, owned by the JS reference). Callers that do not supply this (e.g.
   * static mode) simply omit it — the feature degrades gracefully.
   */
  narrateBar?: HTMLElement;
  /**
   * A book just became the one on screen (opened from the shelf). The narrate
   * control (now embedded in the card) binds to this book's `sourcePath` +
   * bundle so "Narrate this book" always targets what the reader is showing.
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
  /** The full bundle for the currently active book (needed to render its TOC). */
  activeBundle: TomeBundle | null;
  /**
   * The persistent #narrate-bar element (optional). renderShelf moves it into
   * the active card's .book-narrate-slot on each render; clear(shelf) detaches
   * it but the JS reference is kept so the next render can re-parent it.
   */
  narrateBar: HTMLElement | null;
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
  state = {
    deps,
    shelf,
    foot,
    books: [],
    activeSlug: null,
    activeBundle: null,
    narrateBar: deps.narrateBar ?? null,
  };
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
    // Store as the active bundle so renderShelf can populate this book's TOC.
    state.activeBundle = bundle;
    state.deps.render(bundle);
    // Re-render now that we have the bundle so the TOC is populated.
    renderShelf();
    // Bind the rail Narrate control to the book now on screen so "Narrate this
    // book" targets its sourcePath (cycle-on-demand → narrate-on-demand).
    const meta = state.books.find((b) => b.slug === slug);
    if (meta) state.deps.onActiveBook?.(meta, bundle);
    window.scrollTo({ top: 0 });
  } catch (err) {
    state.deps.showError(`Could not open that book: ${(err as Error).message}`);
  }
}

/**
 * Open a book by slug (for deep-link restore). Returns false if the slug is not
 * on the shelf. Tier 2D calls this on boot when a book slug is in the URL hash.
 */
export async function openBookBySlug(slug: string): Promise<boolean> {
  if (!state) return false;
  const found = state.books.some((b) => b.slug === slug);
  if (!found) return false;
  await openBook(slug);
  return true;
}

async function removeBook(slug: string): Promise<void> {
  if (!state) return;
  try {
    await apiFetch<{ deleted: boolean }>(`/api/library/${encodeURIComponent(slug)}`, state.deps.token, {
      method: "DELETE",
    });
    // If the book we just deleted was the one on screen, the reader is now showing
    // stale content with nothing backing it. Clear the active slug + bundle and ask
    // the caller to reset the reader to landing — otherwise the user is "locked" on
    // a cover/floor-plan/chapters for a book that no longer exists. Deleting a
    // NON-active book only removes its card (handled by the refresh below).
    const wasActive = state.activeSlug === slug;
    if (wasActive) {
      state.activeSlug = null;
      state.activeBundle = null;
    }
    await refreshLibrary();
    if (wasActive) state.deps.onActiveCleared?.();
  } catch (err) {
    state.deps.showError(`Could not delete that book: ${(err as Error).message}`);
  }
}

/* ── Rendering ──────────────────────────────────────────────────────────────── */

function renderShelf(): void {
  if (!state) return;
  const { shelf, foot, books, activeSlug, narrateBar } = state;
  // NOTE: clear(shelf) detaches any child element — including #narrate-bar if it
  // was inside a card from the previous render. The JS reference (narrateBar) is
  // unaffected, so we can re-parent it below.
  clear(shelf);

  if (books.length === 0) {
    shelf.append(
      el("p", { class: "shelf-empty" }, [
        "No books yet — your shelf will fill up here.",
      ]),
    );
  } else {
    for (const book of books) {
      const isActive = book.slug === activeSlug;
      const isOpen = isActive && state.activeBundle !== null;
      const card = bookCard(book, isActive, isActive ? state.activeBundle : null);
      shelf.append(card);

      // Place the persistent narrate-bar into the active+open card's slot.
      // appendChild MOVES the element (no clone, preserves listeners + content).
      // The slot is inside the collapsible region so CSS hides it when collapsed.
      if (isOpen && narrateBar) {
        const slot = card.querySelector<HTMLElement>(".book-narrate-slot");
        if (slot) slot.appendChild(narrateBar);
      }
    }
  }

  const total = books.reduce((s, b) => s + b.chapters, 0);
  foot.textContent =
    books.length === 0
      ? "— shelf empty —"
      : `${books.length} book${books.length === 1 ? "" : "s"} · ${total} chapter${total === 1 ? "" : "s"}`;
}

/**
 * Build a `.book` tree node per the Tier-1 DOM contract.
 *
 * Active books: `is-open` + `aria-expanded="true"` on `.book` and `.book-head`;
 *   `.book-toc` populated via renderChapterList (requires the full bundle).
 * Collapsed books: no `is-open`; `.book-toc` is empty (CSS hides it anyway).
 *
 * `.book-head` click behaviour:
 *   - Different book → openBook(slug)  (fetch + render + becomes active+open)
 *   - Same active book → toggle is-open (collapse/expand without re-fetching)
 * `.book-delete` click → removeBook(slug) (stopPropagation so it doesn't open)
 */
function bookCard(
  book: BookMeta,
  active: boolean,
  bundle: TomeBundle | null,
): HTMLElement {
  const isOpen = active && bundle !== null;
  const node = el("div", {
    class: `book${isOpen ? " is-open" : ""}`,
    role: "listitem",
    "data-slug": book.slug,
    "aria-expanded": String(isOpen),
  });

  // ── .book-head: the clickable spine/meta/caret row ──────────────────────
  const head = el("button", {
    type: "button",
    class: "book-head",
    "aria-controls": `book-toc-${book.slug}`,
    "aria-expanded": String(isOpen),
  });

  head.append(el("div", { class: "spine", "aria-hidden": "true" }));

  const meta = el("div", { class: "book-meta" });
  meta.append(el("div", { class: "book-title" }, [book.title]));
  meta.append(el("div", { class: "book-sub" }, [book.source]));

  const badges = el("div", { class: "book-badges" });
  badges.append(
    el("span", { class: "book-badge" }, [
      `${book.chapters} chapter${book.chapters === 1 ? "" : "s"}`,
    ]),
  );
  // For the active book we have the full bundle, so we can show honest chapter
  // completion counts rather than a flat "✓ narrated" that hides partial failures.
  if (book.narrated && bundle !== null) {
    const total = bundle.book.chapters.length;
    const complete = bundle.book.chapters.filter((c) => c.status === "complete").length;
    const failed = total - complete;
    if (failed === 0) {
      badges.append(
        el("span", { class: "book-badge badge-narrated" }, [`✓ ${complete}/${total} narrated`]),
      );
    } else {
      badges.append(
        el("span", { class: "book-badge badge-partial" }, [`${complete}/${total} — ${failed} failed`]),
      );
    }
  } else {
    badges.append(
      book.narrated
        ? el("span", { class: "book-badge badge-narrated" }, ["✓ narrated"])
        : el("span", { class: "book-badge badge-structural" }, ["structural"]),
    );
  }
  meta.append(badges);
  head.append(meta);

  head.append(el("span", { class: "book-caret", "aria-hidden": "true" }, ["▸"]));

  // ── .book-toc: the chapter list (only populated for the active book) ────
  const tocOl = el("ol", {
    class: "book-toc toc",
    id: `book-toc-${book.slug}`,
    "aria-label": "Chapters",
  });
  if (active && bundle !== null) {
    renderChapterList(bundle, tocOl);
  }

  // ── .book-narrate-slot: placeholder for the persistent #narrate-bar element.
  //    Only created for the active+open card. renderShelf moves #narrate-bar
  //    into this slot after building the card. The slot sits inside the
  //    collapsible region (hidden by CSS when .is-open is absent, same as
  //    .book-toc). The narrate-bar element itself carries [hidden] when no book
  //    is active (launcher's clearActiveBook sets it), so it stays invisible
  //    even if it's inside this slot during a transition.
  const narrateSlot = isOpen
    ? el("div", { class: "book-narrate-slot", "aria-live": "polite" })
    : null;

  // ── .book-delete: removes the book from the shelf ───────────────────────
  const del = el("button", {
    type: "button",
    class: "book-delete",
    "aria-label": `Delete ${book.title}`,
    title: "Delete this book",
  }, ["✕"]);

  del.addEventListener("click", (e) => {
    e.stopPropagation();
    void removeBook(book.slug);
  });

  if (narrateSlot) {
    node.append(head, tocOl, narrateSlot, del);
  } else {
    node.append(head, tocOl, del);
  }

  // ── Click / keyboard on .book-head ─────────────────────────────────────
  const onHeadActivate = (): void => {
    if (!state) return;
    if (state.activeSlug === book.slug) {
      // Toggle collapse/expand without re-fetching.
      const nowOpen = node.classList.toggle("is-open");
      node.setAttribute("aria-expanded", String(nowOpen));
      head.setAttribute("aria-expanded", String(nowOpen));
    } else {
      void openBook(book.slug);
    }
  };

  head.addEventListener("click", onHeadActivate);
  head.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Enter" || ke.key === " ") {
      ke.preventDefault();
      onHeadActivate();
    }
  });

  return node;
}
