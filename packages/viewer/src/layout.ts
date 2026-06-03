/**
 * layout.ts — progressive-enhancement layout enhancer (port of tome-layout.js).
 *
 * Reorganizes the index.html DOM into the single-rail reading layout the user
 * redesigned (docs/design/tome-redesigned.html):
 *
 *   .app  → grid [rail | reader], topbar spans both
 *   .side → ONE rail: Library shelf (top) → Narrate control (under the active
 *     book card) → Contents/TOC (relocated below them)
 *   .reader → a single centered reading column (cover → floor-plan → chapters)
 *   .read-toolbar (sticky top of reader) → breadcrumb + the altitude slider
 *   .pagenav (sticky bottom) → ← Prev / progress / "n / total" / Next →, driven
 *     by scroll-spy over cover/flow/chapters
 *   .tools-panel (slide-over, ⚙) → Connection (auth) · Open · live theme tokens
 *     (the primary Narrate control lives in the rail, not here)
 *
 * IDEMPOTENCY CONTRACT (critical):
 *   The viewer RE-RENDERS on book switch and streams chapters in during live
 *   narration. So this module splits into two entry points:
 *
 *     enhanceOnce()        — builds the toolbar / pagenav / tools-panel / burger
 *                            and wires theme + tools + shelf-collapse exactly ONCE.
 *                            Guarded by a module flag; safe to call repeatedly.
 *     enhanceAfterRender() — re-binds the per-render bits (TOC links, floor-plan
 *                            nodes) and re-runs scroll-spy so the pagenav/TOC pick
 *                            up newly-rendered chapters. Safe to call after every
 *                            render() and as chapters stream in. Never duplicates
 *                            chrome.
 *
 * Vanilla DOM, no framework. Every step is guarded so it degrades if a node is
 * missing.
 */

import {
  getShelfCollapsed,
  setShelfCollapsed,
} from "./store.js";
import { writeRoute, chapterSlug, saveScroll } from "./router.js";
import { getActiveSlug } from "./library.js";
import { mountExportMenu } from "./export.js";

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T | null =>
  root.querySelector<T>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T[] =>
  Array.from(root.querySelectorAll<T>(sel));

/* ── module state (built once) ─────────────────────────────────────────────── */

let built = false;
let reader: HTMLElement | null = null;
let crumbEl: HTMLElement | null = null;
let nav: HTMLElement | null = null;
let progBar: HTMLElement | null = null;
let pct: HTMLElement | null = null;
let prevBtn: HTMLButtonElement | null = null;
let nextBtn: HTMLButtonElement | null = null;
let panel: HTMLElement | null = null;
let scrim: HTMLElement | null = null;
let mq: MediaQueryList | null = null;
let curIdx = 0;
let rafHandle = 0;
/** Last chapter index seen during scroll-spy — used to throttle writeRoute calls. */
let lastRouteIdx = -1;
/** Debounce handle for saveScroll (scroll position) writes. */
let scrollSaveHandle = 0;

/* ── section helpers ───────────────────────────────────────────────────────── */

function sections(): HTMLElement[] {
  if (!reader) return [];
  // The flow section (#flow) INSIDE #book has neither #cover's id nor .chapter
  // class, so it is not a scroll-spy target. Front matter is just the cover; chapters follow.
  return $$<HTMLElement>("#cover, .chapter", reader).filter(
    (s) => !s.hidden && s.offsetParent !== null,
  );
}

function titleOf(sec: HTMLElement): string {
  if (sec.id === "cover") return "Cover";
  return $(".chapter-title", sec)?.textContent?.trim() || "Chapter";
}

function scrollToSection(i: number): void {
  if (!reader) return;
  const secs = sections();
  if (!secs.length) return;
  const s = secs[Math.max(0, Math.min(secs.length - 1, i))];
  if (s) reader.scrollTo({ top: s.offsetTop - 70, behavior: "smooth" });
}

function goChapter(chapterId: string): void {
  if (!reader) return;
  const sec =
    $<HTMLElement>(`.chapter[data-chapter="${cssEscape(chapterId)}"]`, reader) ??
    document.getElementById(`ch-anchor-${chapterId}`);
  if (sec) reader.scrollTo({ top: (sec as HTMLElement).offsetTop - 70, behavior: "smooth" });
  closeMobile();
}

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\\]]/g, "\\$&");
}

/* ── scroll-spy ────────────────────────────────────────────────────────────── */

function spy(): void {
  if (!reader) return;
  const secs = sections();
  if (!secs.length) {
    // Empty reader (e.g. the active book was deleted → reset to landing). Reset
    // the pagenav/breadcrumb so no stale "n / total" or chapter title lingers.
    if (progBar) progBar.style.width = "0%";
    if (pct) pct.textContent = "cover";
    if (crumbEl) {
      const b = crumbEl.querySelector("b");
      if (b) b.textContent = "Cover";
    }
    if (prevBtn) prevBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    curIdx = 0;
    lastRouteIdx = -1;
    return;
  }
  const y = reader.scrollTop + 90;
  let idx = 0;
  for (let i = 0; i < secs.length; i++) {
    if (secs[i].offsetTop <= y) idx = i;
  }
  curIdx = idx;

  // Progress bar tracks progress WITHIN the current section (not whole-document).
  const cur = secs[idx];
  const next = secs[idx + 1];
  const secTop = cur.offsetTop;
  const secHeight = next ? next.offsetTop - secTop : reader.scrollHeight - secTop;
  const secProgress = secHeight > 0
    ? Math.max(0, Math.min(100, Math.round(((reader.scrollTop - secTop + 90) / secHeight) * 100)))
    : 0;
  if (progBar) progBar.style.width = `${secProgress}%`;

  const chapterCount = reader ? $$(".chapter", reader).filter((c) => !(c as HTMLElement).hidden).length : 0;
  if (pct) {
    // Chapters are 1-indexed for the reader; cover/flow are front-matter.
    const chapterNum = idx - chapterStartOffset(secs) + 1;
    pct.textContent =
      cur.id === "cover" ? "cover" : `${chapterNum} / ${chapterCount}`;
  }
  if (crumbEl) {
    const b = crumbEl.querySelector("b");
    if (b) b.textContent = titleOf(cur);
  }
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx >= secs.length - 1;

  // Sync the active TOC item (`.book-toc` rows — `.panel-outline-item` is gone).
  const ch = cur.getAttribute("data-chapter");
  $$(".toc-item").forEach((li) =>
    li.classList.toggle("is-active", Boolean(ch) && li.getAttribute("data-chapter") === ch),
  );

  // Routing hooks: only fire when the chapter index changes to avoid flooding
  // replaceState on every scroll tick.
  if (idx !== lastRouteIdx) {
    lastRouteIdx = idx;
    const activeSlug = getActiveSlug();
    if (activeSlug) {
      const chSlug = ch
        ? chapterSlug(titleOf(cur))
        : null;
      writeRoute(activeSlug, chSlug, { replace: true });
    }
  }

  // Debounced scroll position save (fires ~400ms after last scroll tick).
  clearTimeout(scrollSaveHandle);
  scrollSaveHandle = window.setTimeout(() => {
    const activeSlug = getActiveSlug();
    if (activeSlug && reader) {
      const chSlug = ch ? chapterSlug(titleOf(cur)) : null;
      saveScroll(activeSlug, chSlug, reader.scrollTop);
    }
  }, 400);
}

/** How many leading non-chapter sections (cover/flow) precede chapters. */
function chapterStartOffset(secs: HTMLElement[]): number {
  let n = 0;
  for (const s of secs) {
    if (s.classList.contains("chapter")) break;
    n++;
  }
  return n;
}

function scheduleSpy(): void {
  cancelAnimationFrame(rafHandle);
  rafHandle = requestAnimationFrame(spy);
}

/* ── mobile rail ───────────────────────────────────────────────────────────── */

function closeMobile(): void {
  if (mq?.matches) document.body.classList.remove("side-open");
}

/* ── one-time build ────────────────────────────────────────────────────────── */

/**
 * Build the toolbar / pagenav / tools-panel / mobile burger and wire theme,
 * tools and shelf-collapse. Idempotent: a module flag ensures this only ever
 * runs once even though main.ts / launcher.ts may call it on every render.
 */
export function enhanceOnce(): void {
  if (built) return;
  built = true;

  reader = document.getElementById("reader");

  /* 1. Remove the vestigial #toc nav (the TOC now lives inside `.book-toc` tree
        nodes rendered by library.ts — the old standalone #toc nav is gone).
        Relocate the Narrate control (#narrate-bar) into the rail, between the
        shelf and the side foot. The Narrate control is the PRIMARY home for
        "Narrate this book": it sits directly under the shelf (the active book
        card) so the action is contextual to what the reader is showing. */
  document.getElementById("toc")?.remove();

  const side = $(".side");
  const foot = document.getElementById("side-foot");
  if (side) {
    const nb = document.getElementById("narrate-bar");
    if (nb) {
      nb.classList.add("narrate-bar-rail");
      // Place the Narrate control between the shelf and the side foot.
      if (foot) side.insertBefore(nb, foot);
      else side.appendChild(nb);
    }

    /* Event delegation for ALL .toc-link clicks on the rail.
       Bound ONCE here (order-proof: fires regardless of when library.ts
       renders .book-toc nodes into the rail).
       THE INVARIANT: e.preventDefault() stops any raw #ch-anchor-... hash
       from ever reaching the address bar — only router.writeRoute writes the
       URL hash, always in #/<book>/<chapter> format. */
    side.addEventListener("click", (e) => {
      const link = (e.target as HTMLElement).closest<HTMLElement>(".toc-link");
      if (!link) return;
      e.preventDefault();

      const li = link.closest<HTMLElement>(".toc-item");
      if (!li) return;

      if (li.classList.contains("toc-home")) {
        // Home link: scroll the reader to the flow section (the journey spine,
        // which sits between the cover and the chapters). If for some reason the
        // #flow anchor isn't present yet, fall back to scrolling to the top.
        const flowSection = document.getElementById("flow");
        if (flowSection && reader) {
          reader.scrollTo({ top: flowSection.offsetTop - 70, behavior: "smooth" });
        } else {
          reader?.scrollTo({ top: 0, behavior: "smooth" });
        }
        const slug = getActiveSlug();
        if (slug) writeRoute(slug, null, { replace: true });
      } else {
        const ch = li.getAttribute("data-chapter");
        if (ch) {
          goChapter(ch);
          // Write a clean route immediately so a click that doesn't trigger
          // the scroll-spy still yields #/<book>/<chapter> in the address bar.
          const slug = getActiveSlug();
          if (slug) {
            const businessTitle =
              li.querySelector<HTMLElement>(".toc-business")?.textContent?.trim() ?? "";
            if (businessTitle) writeRoute(slug, chapterSlug(businessTitle), { replace: true });
          }
        }
      }

      closeMobile();
    });
  }

  /* 2. Slim reading toolbar (breadcrumb + the relocated altitude mount). The
        Narrate control now lives in the rail (step 1), not here. */
  if (reader) {
    const bar = document.createElement("div");
    bar.className = "read-toolbar";
    crumbEl = document.createElement("div");
    crumbEl.className = "read-crumb";
    crumbEl.innerHTML = '<span class="dot"></span><b>Cover</b>';
    bar.appendChild(crumbEl);
    const alt = document.getElementById("altitude-mount");
    if (alt) bar.appendChild(alt);
    // Mount the Export ▾ drop-down at the right end of the toolbar.
    mountExportMenu(bar);
    reader.insertBefore(bar, reader.firstChild);
  }

  /* 3. Tools slide-over + scrim. */
  buildToolsPanel();

  /* 4. Bottom pagenav. */
  buildPageNav();

  /* 5. Collapsible Library shelf. */
  buildShelfCollapse();

  /* 6. Mobile rail toggle (burger). */
  buildMobileBurger();

  /* boot: spy + re-spy after fonts settle. */
  if (reader) {
    reader.addEventListener("scroll", scheduleSpy);
    window.addEventListener("resize", spy);
  }
  spy();
  window.setTimeout(spy, 300);
}

/* ── Tools slide-over ──────────────────────────────────────────────────────── */

function buildToolsPanel(): void {
  scrim = document.createElement("div");
  scrim.className = "scrim";
  panel = document.createElement("aside");
  panel.className = "tools-panel";
  panel.setAttribute("aria-label", "Tools");
  panel.innerHTML = `<div class="tools-head"><h3>Tools</h3><button class="icon-btn" data-close aria-label="Close tools">✕</button></div>
    <div class="tools-sec" data-slot="auth"><h4>Connection</h4></div>
    <div class="tools-sec" data-slot="open"><h4>Open</h4></div>
    <div class="tools-sec" data-slot="tokens"><h4>Theme tokens · live</h4><div id="tok-body"></div></div>`;
  document.body.append(scrim, panel);

  // Open buttons: move both the static-mode buttons and the launcher-mode
  // sidebar open buttons in so they all live in one place.
  const openSlot = $('[data-slot="open"]', panel);
  if (openSlot) {
    ["choose-folder", "open-file", "open-folder-side", "open-url-side"].forEach((id) => {
      const b = document.getElementById(id);
      if (b) openSlot.appendChild(b);
    });
    if (!openSlot.querySelector(".btn, .open-btn")) {
      const note = document.createElement("p");
      note.style.cssText = "font-size:12px;color:var(--ink-faint)";
      note.textContent = "Folder & file intake live in the desktop app.";
      openSlot.appendChild(note);
    }
  }

  // The Narrate control now lives in the LEFT RAIL, under the active book card
  // (enhanceOnce step 1) — not here. The Tools panel keeps Connection + the live
  // theme-token inspector; the rail Narrate control is the primary home.

  // ⚙ topbar button.
  const toolsBtn = document.createElement("button");
  toolsBtn.className = "icon-btn";
  toolsBtn.title = "Tools & tokens";
  toolsBtn.setAttribute("aria-label", "Open tools");
  toolsBtn.textContent = "⚙";
  ($(".topbar-actions") ?? $(".topbar"))?.appendChild(toolsBtn);

  const openTools = (force?: boolean): void => {
    if (!panel || !scrim) return;
    const on = force === undefined ? !panel.classList.contains("open") : force;
    panel.classList.toggle("open", on);
    scrim.classList.toggle("on", on);
    if (on) {
      syncAuthClone();
      renderTokens();
    }
  };
  toolsBtn.addEventListener("click", () => openTools());
  scrim.addEventListener("click", () => openTools(false));
  panel.querySelector("[data-close]")?.addEventListener("click", () => openTools(false));

  // Re-render tokens whenever the theme switcher (or any pill) is clicked.
  $$(".theme-pill").forEach((b) => b.addEventListener("click", () => window.setTimeout(renderTokens, 0)));
}

/**
 * Mirror the live topbar auth banner into the Tools panel's Connection section.
 * Re-cloned every time the panel opens so it reflects the current auth state
 * (launcher fills #topbar-auth AFTER this module builds, so a build-time clone
 * would be stale).
 */
function syncAuthClone(): void {
  if (!panel) return;
  const slot = $('[data-slot="auth"]', panel);
  const src = document.getElementById("topbar-auth");
  if (!slot) return;
  // Keep the <h4> heading, replace any prior clone.
  slot.querySelector(".auth-card")?.remove();
  if (src && !src.hidden && src.firstElementChild) {
    slot.appendChild(src.firstElementChild.cloneNode(true));
  } else {
    const note = document.createElement("div");
    note.className = "auth-card";
    note.style.cssText = "font-size:12px;color:var(--ink-faint)";
    note.textContent = "Not connected.";
    slot.appendChild(note);
  }
}

/* ── Live token inspector ──────────────────────────────────────────────────── */

const TOKEN_GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["Surface", ["--bg", "--surface", "--surface-2", "--surface-3"]],
  ["Text", ["--ink", "--ink-soft", "--ink-faint"]],
  ["Accent", ["--accent", "--accent-2", "--ok", "--warn"]],
  ["Type", ["--font-display", "--font-body", "--font-mono", "--measure"]],
  ["Shape & FX", ["--radius", "--border-w", "--glow", "--scanline"]],
];

function renderTokens(): void {
  if (!panel) return;
  const body = $("#tok-body", panel);
  if (!body) return;
  const cs = getComputedStyle(document.documentElement);
  body.innerHTML = TOKEN_GROUPS.map(([group, keys]) => {
    const rows = keys
      .map((k) => {
        const v = cs.getPropertyValue(k).trim();
        const sw = /^#|rgb|hsl/.test(v)
          ? `<span class="sw" style="background:${v}"></span>`
          : `<span class="sw" style="opacity:.25"></span>`;
        return `<div class="tok">${sw}<span class="nm">${k}</span><span class="vl" title="${v}">${v}</span></div>`;
      })
      .join("");
    return `<div style="margin-bottom:12px"><div style="font-size:9px;letter-spacing:.16em;text-transform:uppercase;color:var(--ink-faint);margin:6px 0 4px">${group}</div>${rows}</div>`;
  }).join("");
}

/* ── Bottom pagenav ────────────────────────────────────────────────────────── */

function buildPageNav(): void {
  if (!reader) return;
  nav = document.createElement("div");
  nav.className = "pagenav";
  nav.innerHTML = `<button data-prev>← Prev</button>
    <div class="prog"><i></i></div>
    <span class="pct">cover</span>
    <button data-next>Next →</button>`;
  reader.appendChild(nav);
  progBar = $(".prog i", nav);
  pct = $(".pct", nav);
  prevBtn = $<HTMLButtonElement>("[data-prev]", nav);
  nextBtn = $<HTMLButtonElement>("[data-next]", nav);
  prevBtn?.addEventListener("click", () => scrollToSection(curIdx - 1));
  nextBtn?.addEventListener("click", () => scrollToSection(curIdx + 1));
}

/* ── Collapsible Library shelf ─────────────────────────────────────────────── */

function buildShelfCollapse(): void {
  const side = $(".side");
  const shelf = document.getElementById("shelf");
  const foot = document.getElementById("side-foot");
  if (!side || !shelf) return;

  // Build a header row above the shelf: a toggle (caret + "Books" + count).
  const head = document.createElement("div");
  head.className = "shelf-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "shelf-toggle";
  toggle.setAttribute("aria-controls", "shelf");
  toggle.innerHTML = `<span class="shelf-caret" aria-hidden="true">▾</span><span class="shelf-label">Books</span><span class="shelf-count" id="shelf-count"></span>`;
  head.appendChild(toggle);
  side.insertBefore(head, shelf);

  const applyState = (collapsed: boolean): void => {
    document.body.classList.toggle("shelf-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    updateShelfCount();
  };

  // Restore persisted state.
  applyState(getShelfCollapsed());

  toggle.addEventListener("click", () => {
    const collapsed = !document.body.classList.contains("shelf-collapsed");
    setShelfCollapsed(collapsed);
    applyState(collapsed);
  });

  // Keep the count in sync when the shelf re-renders (book switch / saved event).
  const observer = new MutationObserver(() => updateShelfCount());
  observer.observe(shelf, { childList: true });
  if (foot) observer.observe(foot, { childList: true, characterData: true, subtree: true });
}

function updateShelfCount(): void {
  const countEl = document.getElementById("shelf-count");
  const shelf = document.getElementById("shelf");
  if (!countEl || !shelf) return;
  const n = shelf.querySelectorAll(".book").length;
  countEl.textContent = n > 0 ? `· ${n}` : "";
}

/* ── Mobile burger ─────────────────────────────────────────────────────────── */

function buildMobileBurger(): void {
  const burger = document.createElement("button");
  burger.className = "icon-btn";
  burger.textContent = "☰";
  burger.title = "Contents";
  burger.setAttribute("aria-label", "Toggle library & contents");
  burger.style.cssText = "margin-right:4px";
  mq = window.matchMedia("(max-width:860px)");
  const syncBurger = (): void => {
    burger.style.display = mq?.matches ? "grid" : "none";
  };
  mq.addEventListener("change", syncBurger);
  syncBurger();
  const topbar = $(".topbar");
  const brand = $(".brand");
  if (topbar && brand) topbar.insertBefore(burger, brand);
  burger.addEventListener("click", () => document.body.classList.toggle("side-open"));
}

/* ── per-render re-binding ─────────────────────────────────────────────────── */

const BOUND = "__tomeBound";
type Bindable = Element & { [BOUND]?: boolean };

/**
 * Re-bind the per-render interactive bits (TOC links + floor-plan nodes) and
 * re-run scroll-spy so the pagenav / breadcrumb / active-TOC pick up the freshly
 * rendered (or freshly streamed) chapters.
 *
 * Safe to call after EVERY render() and as chapters stream in during narration.
 * Click handlers are de-duped per element via a marker so re-running never
 * double-binds. Never touches the one-time chrome.
 */
export function enhanceAfterRender(): void {
  if (!built) enhanceOnce();
  if (!reader) reader = document.getElementById("reader");
  // Reset the route-throttle index so the first spy() after a book switch
  // immediately fires a writeRoute for the new book's starting position.
  lastRouteIdx = -1;

  // TOC links are handled by event delegation bound once in enhanceOnce() on
  // the .side rail — no per-element binding here. This avoids double-binding
  // and makes the handler order-proof against library.ts rendering .book-toc
  // nodes after enhanceAfterRender() runs in the same render cycle.

  // Home-view chapter navigation → delegated on #reader (stable ancestor).
  //
  // Matches flow-spine step cards:
  //   .fv-clickable[data-chapter] — flow-spine step cards (the home view)
  //
  // Nodes with data-dep-step (flow-view dependency drill-in) are excluded — those
  // are handled exclusively by flowView.ts's own delegated listener on the mount.
  //
  // This delegation survives re-renders: #flow re-renders its SVG content in-place,
  // but #reader is the stable ancestor and never moves.
  if (reader) {
    const readerEl = reader as Bindable;
    if (!readerEl[BOUND]) {
      readerEl[BOUND] = true;
      reader.addEventListener("click", (e) => {
        const target = e.target as Element;
        const node = target.closest<Element>(".fv-clickable[data-chapter]");
        if (!node) return;
        // Exclude flow dep-drill-in button clicks — those carry data-dep-step and
        // are handled by flowView.ts; they stop propagation, so this is a backstop.
        if ((target as Element).closest("[data-dep-step]")) return;
        const ch = node.getAttribute("data-chapter");
        if (ch) goChapter(ch);
      });
      reader.addEventListener("keydown", (e) => {
        const ke = e as KeyboardEvent;
        if (ke.key !== "Enter" && ke.key !== " ") return;
        const target = ke.target as Element;
        const node = target.closest<Element>(".fv-clickable[data-chapter]");
        if (!node) return;
        if ((target as Element).closest("[data-dep-step]")) return;
        const ch = node.getAttribute("data-chapter");
        if (ch) {
          ke.preventDefault();
          goChapter(ch);
        }
      });
    }
  }

  updateShelfCount();
  // Re-run scroll-spy so newly-rendered chapters are reflected immediately.
  spy();
  window.setTimeout(spy, 60);
}

/**
 * Lightweight nudge for live narration: the structural book is already rendered
 * (all chapter stubs present), but as bodies stream in the section heights change,
 * so re-run scroll-spy to keep the progress bar / "n / total" / breadcrumb honest.
 * Cheaper than enhanceAfterRender(); does not re-bind handlers.
 */
export function refreshNav(): void {
  if (!built) return;
  scheduleSpy();
}
