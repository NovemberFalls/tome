/**
 * launcher.ts — the full launcher loop (the deliverable).
 *
 * When the page is served by `@tome/server` (a session token is present) the
 * user gets the complete experience:
 *
 *   1. read token → GET /api/auth
 *   2. AUTH GATE (one-time, persisted, Logout) — subscription or BYOK
 *   3. THEME PICKER (after auth; CLI default) — themes as data + export/import
 *   4. FOLDER PICK — server-side directory browser
 *   5. SCAN — /api/scan SSE → live progress → render structural book
 *   6. NARRATE — /api/narrate SSE → per-chapter live render + heartbeat + cost
 *   7. READ — the existing viewer (altitude slider, citation hover, floor plan)
 *
 * This module owns the onboarding overlay (steps 2-4) and the narrate control
 * bar (step 6). The actual book render (steps 5/7) reuses the existing render
 * path passed in via `deps.render`.
 */
import type { Block, Citation, TomeBundle } from "@tome/shared";
import { el, clear } from "./dom.js";
import {
  loadSavedTheme,
  applyTheme,
  PRESET_THEMES,
  DEFAULT_THEME_ID,
  type Theme,
} from "./themes.js";
import { mountAuthGate, type AuthContext } from "./authGate.js";
import { mountThemePicker } from "./themePicker.js";
import { mountFolderBrowser } from "./folderBrowser.js";
import { pickFolderNative } from "./nativePicker.js";
import { startScan, startNarrate, type NarrateParams } from "./narrateController.js";
import { setChapterState } from "./live.js";
import { setLastFolder, getModel, setModel, getAuthMode, getByokKey } from "./store.js";
import { initLibrary, onBookSaved, bookCount, openBookBySlug, type BookMeta } from "./library.js";
import { enhanceAfterRender } from "./layout.js";
import { readRoute, writeRoute, onRouteChange, chapterSlug, loadScroll } from "./router.js";

export interface LauncherDeps {
  /** Render a full bundle through the existing viewer path. */
  render: (bundle: TomeBundle) => void;
  /** Show/clear the top error banner. */
  showError: (msg: string) => void;
  clearError: () => void;
}

interface Mounts {
  overlay: HTMLElement;
  topbarAuth: HTMLElement;
  narrateBar: HTMLElement;
  shelf: HTMLElement;
  shelfFoot: HTMLElement;
}

const MODELS = [
  { id: "opus", label: "Opus", hint: "deepest" },
  { id: "sonnet", label: "Sonnet", hint: "balanced" },
  { id: "haiku", label: "Haiku", hint: "fastest" },
] as const;

/** Boot the launcher loop. Assumes a valid session token. */
export async function runLauncher(token: string, deps: LauncherDeps): Promise<void> {
  // Apply the saved/default theme immediately so every step is themed.
  const initialTheme = loadSavedTheme() ?? presetOrDefault(DEFAULT_THEME_ID);
  applyTheme(initialTheme);

  const mounts = ensureMounts();
  let activeBundle: TomeBundle | null = null;
  let scanEs: EventSource | null = null;
  let narrateEs: EventSource | null = null;

  // The book the reader is currently showing. The rail Narrate control binds to
  // this so "Narrate this book" always targets the on-screen book's sourcePath.
  // Null ⇒ landing/empty state ⇒ the Narrate control is hidden.
  interface ActiveBook {
    path: string;
    bundle: TomeBundle;
    narrated: boolean;
    /** model + quality tier stamp to show when already narrated. */
    stamp?: string;
  }
  let activeBook: ActiveBook | null = null;

  // ── Step 2: auth gate ──────────────────────────────────────────────────
  //
  // Resume-aware fast-path: if auth is already persisted (BYOK key stored), we
  // skip the overlay entirely and return immediately. For subscription mode we
  // still need to call mountAuthGate because it must check /api/auth live — but
  // the gate resolves quickly and only shows blocking UI when the user isn't authed.
  async function authStep(): Promise<AuthContext> {
    // BYOK fast-path: key already in storage → skip the overlay completely.
    const savedMode = getAuthMode();
    if (savedMode === "byok") {
      const key = getByokKey();
      if (key) {
        const ctx: AuthContext = { mode: "byok", byokKey: key };
        renderTopbarAuth(mounts.topbarAuth, ctx, () => {
          scanEs?.close();
          narrateEs?.close();
        });
        return ctx;
      }
    }
    // Subscription (or no persisted mode): show the auth gate.
    // For a returning subscription user `mountAuthGate` calls /api/auth and
    // resolves immediately with no blocking UI (just renders a "Connected" banner
    // inside the overlay, then the caller hides it in hideOverlay).
    showOverlay(mounts.overlay);
    const { ctx, onLogout } = await mountAuthGate(mounts.overlay, token);
    // Persist a compact connected banner + Logout in the topbar.
    renderTopbarAuth(mounts.topbarAuth, ctx, () => {
      // Logout: tear down any live work, clear state, restart the whole flow.
      scanEs?.close();
      narrateEs?.close();
    });
    onLogout(() => {
      // The gate cleared storage; restart from auth.
      void boot();
    });
    return ctx;
  }

  // ── Step 3: theme picker ────────────────────────────────────────────────
  function themeStep(): Promise<Theme> {
    return new Promise<Theme>((resolve) => {
      showOverlay(mounts.overlay);
      mountThemePicker(mounts.overlay, {
        activeId: (loadSavedTheme() ?? initialTheme).id,
        onApply: (t) => applyTheme(t),
        onContinue: (t) => resolve(t),
      });
    });
  }

  // ── Step 4: folder pick ────────────────────────────────────────────────
  //
  // The native OS "Select Folder" dialog (POST /api/pick-folder) is the PRIMARY
  // picker. The custom in-page tree browser (mountFolderBrowser) is the fallback
  // only — used when the host reports the native dialog is unsupported (or the
  // request errors).
  //
  //   { path }            → resolve(path) → straight to scan (skip the tree)
  //   { cancelled: true } → resolve(null) → caller returns to where they were
  //   { unsupported }/err → mount the tree browser (resolves on "Scan")
  function folderStep(): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      showOverlay(mounts.overlay);
      let settled = false;
      const settle = (v: string | null): void => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      // The in-page tree browser is always available as a manual fallback so the
      // user is NEVER stuck on "Opening your system's folder picker…" — e.g. if
      // the native dialog can't appear on this host, or opens behind the window.
      const browseManually = (): void => {
        if (settled) return;
        mountFolderBrowser(mounts.overlay, token, {
          onScan: (path) => settle(path),
          onCancel: () => settle(null),
        });
      };
      renderNativePickWait(mounts.overlay, browseManually);
      void pickFolderNative(token).then((res) => {
        if (settled) return; // user already picked via the manual fallback
        if (res.kind === "path") {
          settle(res.path);
          return;
        }
        if (res.kind === "cancelled") {
          settle(null);
          return;
        }
        // unsupported (or error) → fall back to the in-page tree browser.
        browseManually();
      });
    });
  }

  // ── Step 5: scan ────────────────────────────────────────────────────────
  function scanStep(path: string): Promise<TomeBundle> {
    return new Promise<TomeBundle>((resolve, reject) => {
      renderScanProgress(mounts.overlay, path);
      deps.clearError();
      scanEs = startScan(path, token, {
        onProgress: (phase, filesSeen, currentPath) => {
          updateScanProgress(phase, filesSeen, currentPath);
        },
        onScanned: (bundle) => {
          activeBundle = bundle;
          setLastFolder(path);
          hideOverlay(mounts.overlay);
          deps.render(bundle);
          markAllChaptersPending(bundle);
          resolve(bundle);
        },
        onSaved: (book) => {
          // The structural book just joined the shelf — refresh + highlight it.
          onBookSaved(book as BookMeta);
        },
        onError: (message) => {
          deps.showError(`Scan failed: ${message}`);
          reject(new Error(message));
        },
      });
    });
  }

  // ── Step 6: narrate — the control lives in the LEFT RAIL, under the active
  //            book card (mounts.narrateBar === #narrate-bar, relocated into
  //            `.side` by layout.ts). It is contextual to the on-screen book:
  //            whenever a book becomes active (scanned OR opened from the shelf)
  //            we (re-)mount it bound to that book's path + bundle. It is hidden
  //            whenever no book is active (landing/empty state).
  function setActiveBook(book: ActiveBook, ctx: AuthContext): void {
    activeBook = book;
    activeBundle = book.bundle;
    mountNarrateBar(mounts.narrateBar, {
      path: book.path,
      ctx,
      bundle: book.bundle,
      token,
      narrated: book.narrated,
      stamp: book.stamp,
      onNarrated: (b) => {
        activeBundle = b;
        if (activeBook) activeBook.bundle = b;
        deps.render(b);
      },
      onAuthError: () => {
        // Re-surface the auth gate inline so the user can Connect Claude.
        deps.showError("Connect Claude to narrate — opening the connect step.");
        showOverlay(mounts.overlay);
        void mountAuthGate(mounts.overlay, token).then(({ ctx: fresh }) => {
          hideOverlay(mounts.overlay);
          authCtx = fresh;
          // Re-mount the rail control with the refreshed auth context.
          setActiveBook(book, fresh);
        });
      },
      setEs: (es) => {
        narrateEs = es;
      },
    });
  }

  // No book on screen → hide the rail Narrate control. Used by the landing/empty
  // state and after the active book is deleted.
  function clearActiveBook(): void {
    activeBook = null;
    activeBundle = null;
    mounts.narrateBar.hidden = true;
    clear(mounts.narrateBar);
  }

  let authCtx: AuthContext = { mode: "subscription" };

  async function boot(): Promise<void> {
    authCtx = await authStep();

    // Resume-aware: skip the theme picker if a theme is already persisted.
    // A returning user with a saved theme lands straight on their library.
    // A first-run user (no saved theme) still gets the full picker flow.
    if (!loadSavedTheme()) {
      await themeStep();
    }

    hideOverlay(mounts.overlay);
    // The shelf is the headline feature: bring it up the moment we're authed +
    // themed, so it's present the WHOLE time and the user can cycle between books.
    await initLibrary(mounts.shelf, mounts.shelfFoot, {
      token,
      render: (b) => {
        activeBundle = b;
        deps.render(b);
      },
      showError: deps.showError,
      clearError: deps.clearError,
      // The persistent #narrate-bar element. library.ts moves it into the active
      // book card's .book-narrate-slot on each renderShelf call.
      narrateBar: mounts.narrateBar,
      // A book was opened from the shelf (cycle-on-demand). Bind the in-card
      // Narrate control to it using its sourcePath so "Narrate this book" always
      // targets the on-screen book. If it's already narrated, the control offers
      // "Re-narrate" + the model/quality stamp.
      onActiveBook: (meta, b) => {
        setActiveBook(
          {
            path: meta.sourcePath,
            bundle: b,
            narrated: meta.narrated,
            stamp: meta.narrated ? formatStamp(meta.model, meta.qualityTier) : undefined,
          },
          authCtx,
        );
        // Update the URL so the browser's address bar reflects the open book.
        if (meta.slug) writeRoute(meta.slug, null);
      },
      // The active book was deleted → the reader is showing stale content with
      // nothing backing it. Reset to the landing/empty state so the user always
      // has an obvious next step (never a locked stale view).
      onActiveCleared: () => {
        resetReaderToLanding();
        writeRoute(null, null);
      },
    });

    // ── Deep-link restore ────────────────────────────────────────────────────
    // Check if the URL hash encodes a book (and optional chapter) from a prior
    // session. Try to open it before falling through to the normal shelf logic.
    const initialRoute = readRoute();
    if (initialRoute.book) {
      const opened = await openBookBySlug(initialRoute.book);
      if (opened) {
        // The book is now rendered. If the route also names a chapter, scroll to it.
        if (initialRoute.chapter && activeBundle) {
          scrollToRouteChapter(initialRoute.chapter, initialRoute.book);
        } else if (activeBundle && initialRoute.book) {
          // No chapter — restore the last scroll position for the book's cover.
          const savedScroll = loadScroll(initialRoute.book, null);
          if (savedScroll !== null) {
            const reader = document.getElementById("reader");
            if (reader) reader.scrollTop = savedScroll;
          }
        }
        // Register Back/Forward handler and exit boot.
        registerRouteChange();
        return;
      }
      // Slug not found on shelf → fall through to normal empty/shelf logic.
    }

    // Register Back/Forward listener regardless of how we land.
    registerRouteChange();

    // Land on the shelf. If books already exist, show the landing prompt and let
    // the user click a spine (cycle-on-demand) or "Open folder" — the shelf stays
    // present the whole time. On a truly empty shelf (first run), jump straight
    // into the folder picker so there's an obvious next step.
    if (bookCount() === 0) {
      await runOnce(authCtx);
    } else {
      // Books exist but none is open yet → land on the shelf. No book is on
      // screen, so keep the rail Narrate control hidden until one is opened.
      clearActiveBook();
      deps.clearError();
      showLandingPrompt();
    }
  }

  /**
   * Register the popstate/hashchange listener so browser Back/Forward correctly
   * re-opens the book and chapter the user navigated away from.
   * Only acts on genuine popState events (not our own writeRoute calls).
   */
  function registerRouteChange(): void {
    onRouteChange(async (route, { popState }) => {
      if (!popState) return; // ignore our own writeRoute calls
      if (!route.book) {
        showLandingPrompt();
        clearActiveBook();
        return;
      }
      const opened = await openBookBySlug(route.book);
      if (!opened) return; // stale slug — do nothing
      if (route.chapter && activeBundle) {
        scrollToRouteChapter(route.chapter, route.book);
      }
    });
  }

  /**
   * Scroll the reader to the chapter identified by `chapterSlugStr`.
   * Matches by chapterSlug(ch.businessTitle) first, then falls back to ch.id.
   * Also restores the persisted scroll position for that chapter if available.
   */
  function scrollToRouteChapter(chapterSlugStr: string, bookSlug: string): void {
    if (!activeBundle) return;
    const reader = document.getElementById("reader");
    if (!reader) return;

    const chapter = activeBundle.book.chapters.find(
      (ch) => chapterSlug(ch.businessTitle) === chapterSlugStr || ch.id === chapterSlugStr,
    );
    if (!chapter) return;

    // Try to restore persisted scroll position first.
    const saved = loadScroll(bookSlug, chapterSlugStr);
    if (saved !== null) {
      reader.scrollTop = saved;
      return;
    }

    // Fall back to scrolling to the chapter anchor.
    const anchor = document.getElementById(`ch-anchor-${chapter.id}`);
    if (anchor) {
      reader.scrollTo({ top: (anchor as HTMLElement).offsetTop - 70, behavior: "smooth" });
    }
  }

  /**
   * Reset the reader back to the empty/landing state: clear the rendered book,
   * TOC and floor-plan, hide them, surface the landing hero, reset the topbar
   * "now reading" label, hide the rail Narrate control (no active book), and
   * re-run the layout enhancer so the pagenav / scroll-spy / breadcrumb reset
   * (no stale "n / total").
   */
  function resetReaderToLanding(): void {
    clearActiveBook();
    clearReaderContent();
    showLandingPrompt();
    setNowReadingDefault();
    deps.clearError();
    // Re-run the per-render enhancer so the pagenav/breadcrumb/scroll-spy reset
    // against the now-empty reader (no leftover "3 / 12").
    enhanceAfterRender();
  }

  async function runOnce(ctx: AuthContext): Promise<void> {
    const path = await folderStep();
    if (path === null) {
      // The user cancelled the folder picker (or pressed "Back to library") —
      // return to wherever they were. If the shelf has books, show the landing
      // prompt so they can click one. If the shelf is truly empty, also show
      // the landing hero so there's an obvious "Choose a folder" to retry.
      hideOverlay(mounts.overlay);
      clearActiveBook();
      deps.clearError();
      showLandingPrompt();
      return;
    }
    try {
      const bundle = await scanStep(path);
      // The freshly scanned book is now on screen (structural, not yet narrated)
      // and on the shelf. Bind the rail Narrate control to it.
      setActiveBook({ path, bundle, narrated: false }, ctx);
      // Write the route for the freshly scanned book. The slug is set by the
      // server via the `saved` SSE event (onBookSaved) but we write what we
      // know here; the scroll-spy will refine it once the book renders.
    } catch {
      // scanStep already surfaced the error; reopen the folder picker.
      await runOnce(ctx);
    }
  }

  // The sidebar "Open folder" button (and the landing hero "Choose a folder")
  // both restart a folder pick at any time, so the shelf stays present while the
  // user builds another book.
  const openAnotherFolder = (): void => {
    void (async () => {
      showOverlay(mounts.overlay);
      await runOnce(authCtx);
    })();
  };
  wireSidebarOpen(openAnotherFolder);
  const hero = document.getElementById("choose-folder-hero");
  if (hero) hero.addEventListener("click", openAnotherFolder);

  await boot();

  void activeBundle; // retained for rescans / future annotation persistence
}

/* ── Mounts & overlay ─────────────────────────────────────────────────────── */

function ensureMounts(): Mounts {
  const overlay = byId("launcher-overlay");
  const topbarAuth = byId("topbar-auth");
  const narrateBar = byId("narrate-bar");
  const shelf = byId("shelf");
  const shelfFoot = byId("side-foot");
  return { overlay, topbarAuth, narrateBar, shelf, shelfFoot };
}

function byId(id: string): HTMLElement {
  const n = document.getElementById(id);
  if (!n) throw new Error(`Missing #${id} in index.html`);
  return n;
}

function showOverlay(overlay: HTMLElement): void {
  overlay.hidden = false;
  document.body.classList.add("onboarding");
}
function hideOverlay(overlay: HTMLElement): void {
  overlay.hidden = true;
  overlay.innerHTML = "";
  document.body.classList.remove("onboarding");
}

/**
 * Reveal the landing prompt (book/floor-plan hidden) so a returning user lands on
 * the shelf with an obvious "Open folder" / "click a book" choice rather than the
 * folder picker overlay.
 */
function showLandingPrompt(): void {
  const landing = document.getElementById("landing");
  const book = document.getElementById("book");
  if (landing) landing.hidden = false;
  if (book) book.hidden = true;
}

/**
 * Empty the rendered book. Used when the active book is deleted so the reader
 * doesn't keep showing stale chapters/cover/floor-plan.
 * The floor-plan now lives inside #book (rendered by renderBookColumn), so
 * clearing #book is sufficient.
 */
function clearReaderContent(): void {
  const book = document.getElementById("book");
  if (book) book.innerHTML = "";
}

/** Reset the topbar "now reading" label to its default invitation. */
function setNowReadingDefault(): void {
  const node = document.getElementById("now-reading");
  if (node) node.textContent = "Open a folder to begin";
}

/** A compact "model · tier" stamp shown when a book is already narrated. */
function formatStamp(model: string, qualityTier: string): string {
  const m = model ? model.charAt(0).toUpperCase() + model.slice(1) : "";
  return [m, qualityTier].filter(Boolean).join(" · ");
}

function presetOrDefault(id: string): Theme {
  return PRESET_THEMES.find((t) => t.id === id) ?? PRESET_THEMES[0];
}

/* ── Topbar auth banner ───────────────────────────────────────────────────── */

function renderTopbarAuth(mount: HTMLElement, ctx: AuthContext, _onLogout: () => void): void {
  clear(mount);
  mount.hidden = false;
  const wrap = el("div", { class: "auth-card auth-connected auth-mini" });
  wrap.append(el("span", { class: "auth-dot ok", "aria-hidden": "true" }));
  const text =
    ctx.mode === "byok"
      ? "API key"
      : `Connected${ctx.email ? ` · ${ctx.email}` : ""}`;
  wrap.append(el("span", { class: "auth-status-text" }, [text]));
  mount.append(wrap);
}

/**
 * Wire the sidebar "Open folder" button → start another folder pick. The shelf
 * stays present the whole time, so this is the user's "build another book" path.
 */
function wireSidebarOpen(onOpen: () => void): void {
  const btn = document.getElementById("open-folder-side");
  if (btn) btn.addEventListener("click", onOpen);
}

/* ── Scan progress (in the overlay) ───────────────────────────────────────── */

const PHASE_LABEL: Record<string, string> = {
  walking: "Walking the file tree",
  languages: "Detecting languages",
  entrypoints: "Finding the front doors",
  graph: "Tracing the code structure",
  chapters: "Tracing the customer journey",
  done: "Scan complete",
};

/**
 * Brief placeholder shown while the native OS folder dialog is open. The dialog
 * itself is the modal UI; this just keeps the overlay from flashing empty and is
 * replaced the instant pick-folder resolves (path → scan, cancel → prior view,
 * unsupported → the tree browser renders over it).
 */
function renderNativePickWait(overlay: HTMLElement, onBrowseManually: () => void): void {
  showOverlay(overlay);
  clear(overlay);
  const card = el("div", { class: "browse-step" });
  card.append(el("p", { class: "step-kicker" }, ["Step 3 · Source"]));
  card.append(el("h2", { class: "step-title" }, ["Choose a folder"]));
  card.append(
    el("p", { class: "step-blurb", role: "status", "aria-live": "polite" }, [
      "Opening your system's folder picker — it may appear behind this window.",
    ]),
  );
  // Always-visible escape hatch: never let the user get stuck waiting on a
  // native dialog that didn't appear.
  const manual = el("button", { type: "button", class: "btn" }, [
    "Don't see it? Browse here instead",
  ]);
  manual.addEventListener("click", onBrowseManually);
  card.append(manual);
  overlay.append(card);
}

function renderScanProgress(overlay: HTMLElement, path: string): void {
  showOverlay(overlay);
  clear(overlay);
  const card = el("div", { class: "scan-step" });
  card.append(el("p", { class: "step-kicker" }, ["Scanning"]));
  card.append(el("h2", { class: "step-title" }, [path]));
  const bar = el("div", { class: "scan-bar", role: "progressbar", "aria-label": "Scan progress" });
  const fill = el("div", { class: "scan-bar-fill", id: "scan-bar-fill" });
  bar.append(fill);
  card.append(bar);
  card.append(
    el("p", { class: "scan-line", id: "scan-line", role: "status", "aria-live": "polite" }, [
      "Starting…",
    ]),
  );
  card.append(el("p", { class: "scan-file", id: "scan-file" }));
  overlay.append(card);
}

const PHASE_ORDER = ["walking", "languages", "entrypoints", "graph", "chapters", "done"];

function updateScanProgress(phase: string, filesSeen: number, currentPath?: string): void {
  const line = document.getElementById("scan-line");
  const file = document.getElementById("scan-file");
  const fill = document.getElementById("scan-bar-fill");
  const idx = PHASE_ORDER.indexOf(phase);
  if (fill && idx >= 0) {
    fill.style.width = `${Math.round(((idx + 1) / PHASE_ORDER.length) * 100)}%`;
  }
  if (line) {
    line.textContent = `${PHASE_LABEL[phase] ?? phase} · ${filesSeen} files`;
  }
  if (file) file.textContent = currentPath ?? "";
}

function markAllChaptersPending(bundle: TomeBundle): void {
  for (const ch of bundle.book.chapters) {
    if (ch.status !== "complete") setChapterState(ch.id, "queued");
  }
}

/* ── Narrate control bar (step 6) ─────────────────────────────────────────── */

interface NarrateBarOptions {
  path: string;
  ctx: AuthContext;
  bundle: TomeBundle;
  token: string;
  /** True if the active book is already narrated → show "Re-narrate" + stamp. */
  narrated: boolean;
  /** Compact "model · tier" stamp shown when already narrated. */
  stamp?: string;
  onNarrated: (bundle: TomeBundle) => void;
  onAuthError: () => void;
  setEs: (es: EventSource) => void;
}

function mountNarrateBar(mount: HTMLElement, o: NarrateBarOptions): void {
  clear(mount);
  mount.hidden = false;

  // The rail wrapper: holds the trigger row + expandable body + live readout.
  // data-nb-open is toggled by the trigger to expand/collapse the controls.
  const rail = el("div", { class: "narrate-bar-rail" });

  // ── Collapsed trigger row ──────────────────────────────────────────────────
  // Default state: only this compact button is visible. The user never sees the
  // full panel until they click it — keeps the rail tidy when not narrating.
  const triggerLabel = o.narrated ? "Re-narrate" : "Narrate this book";
  const trigger = el("button", {
    type: "button",
    class: "nb-trigger",
    "aria-expanded": "false",
    "aria-controls": "nb-body",
  }) as HTMLButtonElement;
  trigger.append(
    el("span", { class: "nb-trigger-label" }, [triggerLabel]),
    el("span", { class: "nb-trigger-caret", "aria-hidden": "true" }, ["▸"]),
  );
  rail.append(trigger);

  // ── Expandable body: model selector + chapters cap + Narrate button ───────
  // Hidden by default (CSS: .nb-body { display:none }; [data-nb-open] .nb-body { display:flex })
  const body = el("div", { class: "nb-body", id: "nb-body" });

  // Header label + stamp (visible inside the expanded panel).
  const head = el("div", { class: "nb-head" });
  head.append(el("span", { class: "nb-heading" }, [o.narrated ? "Re-narrate" : "Narrate this book"]));
  if (o.narrated && o.stamp) {
    head.append(el("span", { class: "nb-stamp", title: "Model · quality tier" }, [o.stamp]));
  }
  body.append(head);

  // Compact controls cluster (model + chapters cap).
  const controls = el("div", { class: "nb-controls" });

  // Model selector.
  const modelWrap = el("div", { class: "nb-field" });
  modelWrap.append(el("label", { class: "nb-label", for: "nb-model" }, ["Model"]));
  const modelSel = el("select", { id: "nb-model", class: "nb-select" }) as HTMLSelectElement;
  const savedModel = getModel() ?? "opus";
  for (const m of MODELS) {
    const opt = el("option", { value: m.id }, [`${m.label} — ${m.hint}`]) as HTMLOptionElement;
    if (m.id === savedModel) opt.selected = true;
    modelSel.append(opt);
  }
  modelWrap.append(modelSel);

  // Chapters cap (sample-first).
  const capWrap = el("div", { class: "nb-field" });
  capWrap.append(el("label", { class: "nb-label", for: "nb-cap" }, ["Chapters"]));
  const capInput = el("input", {
    type: "number",
    id: "nb-cap",
    class: "nb-input",
    min: "1",
    placeholder: "all",
    "aria-label": "Limit chapters (leave blank for all)",
  }) as HTMLInputElement;
  capWrap.append(capInput);

  controls.append(modelWrap, capWrap);

  // Narrate button — the prominent action inside the expanded panel.
  const go = el("button", { type: "button", class: "btn btn-primary nb-go" }, [
    o.narrated ? "Re-narrate" : "Narrate this book",
  ]) as HTMLButtonElement;

  body.append(controls, go);
  rail.append(body);

  // ── Live progress + heartbeat — always visible when a run is active ────────
  // Rendered OUTSIDE the body so it shows even when the panel is collapsed.
  const live = el("div", { class: "nb-live" });
  const progress = el("span", { class: "nb-progress", role: "status", "aria-live": "polite" });
  const heartbeat = el("span", { class: "nb-heartbeat", "aria-live": "polite" });
  live.append(progress, heartbeat);
  rail.append(live);

  mount.append(rail);

  // Toggle expand/collapse on trigger click.
  trigger.addEventListener("click", () => {
    const isOpen = rail.hasAttribute("data-nb-open");
    if (isOpen) {
      rail.removeAttribute("data-nb-open");
      trigger.setAttribute("aria-expanded", "false");
    } else {
      rail.setAttribute("data-nb-open", "");
      trigger.setAttribute("aria-expanded", "true");
    }
  });

  let running = false;

  go.addEventListener("click", () => {
    if (running) return;
    running = true;
    go.disabled = true;
    modelSel.disabled = true;
    capInput.disabled = true;
    progress.textContent = "Starting…";
    heartbeat.textContent = "";

    const model = modelSel.value;
    setModel(model);
    const capRaw = capInput.value.trim();
    const chapters = capRaw && /^\d+$/.test(capRaw) ? Number.parseInt(capRaw, 10) : undefined;

    const params: NarrateParams = { path: o.path, model, chapters };
    if (o.ctx.mode === "byok" && o.ctx.byokKey) {
      params.provider = "anthropic";
      params.key = o.ctx.byokKey;
    }

    const es = startNarrate(params, o.token, {
      bundle: o.bundle,
      onScanProgress: () => {
        progress.textContent = "Re-scanning…";
      },
      onChapterStart: (e) => {
        progress.textContent = `Narrating ${e.index + 1}/${e.total} · ${e.businessTitle}`;
      },
      onChapterDone: () => {
        heartbeat.textContent = "";
      },
      onChapterError: (e) => {
        heartbeat.textContent = `Chapter ${e.chapterId} failed: ${e.message}`;
      },
      onProgress: (e) => {
        progress.textContent = formatProgress(e.chaptersDone, e.chaptersTotal, e.costUsd, e.tokensUsed);
      },
      onHeartbeat: (e) => {
        heartbeat.textContent = `still working… ${Math.round(e.elapsedMs / 1000)}s`;
      },
      onNarrated: (b) => {
        o.onNarrated(b);
        // Derive an honest status from the bundle's actual chapter states.
        // "complete" is the only successful terminal status; anything else
        // (pending, generating) is a failure/incomplete after the run ends.
        const total = b.book.chapters.length;
        const complete = b.book.chapters.filter((c) => c.status === "complete").length;
        const failed = total - complete;
        if (failed === 0) {
          progress.classList.remove("nb-progress-warn");
          progress.textContent = `Narrated ${complete}/${total}`;
        } else {
          progress.classList.add("nb-progress-warn");
          progress.textContent = `Narrated ${complete}/${total} — ${failed} chapter${failed === 1 ? "" : "s"} failed — use Re-narrate to retry`;
        }
      },
      onSaved: (book) => {
        // The narrated book updated its shelf entry — refresh + highlight it.
        onBookSaved(book as BookMeta);
      },
      onError: (scope, message) => {
        if (scope === "auth") {
          progress.textContent = "";
          reset();
          o.onAuthError();
          return;
        }
        heartbeat.textContent = `Error: ${message}`;
      },
      onDone: () => {
        heartbeat.textContent = "";
        reset();
      },
    });
    o.setEs(es);

    function reset(): void {
      running = false;
      go.disabled = false;
      modelSel.disabled = false;
      capInput.disabled = false;
      go.textContent = "Re-narrate";
    }
  });
}

function formatProgress(
  done: number,
  total: number,
  costUsd: number,
  tokensUsed: number,
): string {
  // Both cost AND the full token count are shown (the token count is grouped
  // with separators, e.g. "18,240 tokens") per the explicit product ask.
  const cost = `$${costUsd.toFixed(2)}`;
  const tok = `${tokensUsed.toLocaleString("en-US")} tokens`;
  return `Narrating ${done}/${total} · ${cost} · ${tok}`;
}

/* Re-exported for the static-mode caller to know the example bundle path. */
export { type Block, type Citation };
