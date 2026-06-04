/**
 * export.ts — static HTML export and print-to-PDF for the Tome viewer.
 *
 * Two actions exposed via `mountExportMenu(toolbar)`:
 *
 *   "HTML file"   — clones the already-rendered book DOM, inlines the viewer
 *                   stylesheet + active theme tokens, strips interactive chrome,
 *                   prunes blocks above the chosen tier (so an "exec" export
 *                   contains ONLY exec-level content — no contributor/deep
 *                   elements survive in the serialized HTML), omits pending
 *                   chapters, embeds fonts as base64 data URIs, and triggers a
 *                   download as a self-contained .html file (no external
 *                   resources). The exported document carries the chosen
 *                   altitude tier as body[data-tier].
 *
 *   "PDF / Print" — temporarily sets document.body's data-tier to the chosen
 *                   tier, calls window.print(), then restores the original tier.
 *                   The @media print block in styles.css hides all chrome and
 *                   sets paper-friendly typography; altitude gating is handled
 *                   by the normal data-tier CSS rules (no force-all override).
 *
 * No new heavy dependencies: Blob + URL.createObjectURL for HTML; window.print()
 * for PDF. Bundle size impact: this file only.
 */

import type { Level } from "@tome/shared";
import { ensureAllHighlighted } from "./highlight.js";

/* ── Altitude tiers (order must match body[data-tier] values) ────────────────── */

const EXPORT_TIERS: ReadonlyArray<{ value: Level; label: string; title: string }> = [
  { value: "exec",        label: "Exec summary",  title: "Executive through-line only" },
  { value: "contributor", label: "Contributor",   title: "Through-line + mechanics" },
  { value: "deep",        label: "Deep (full)",   title: "All levels — the complete document" },
];

/**
 * Read the current altitude tier from the live document. Falls back to "deep"
 * (the complete document) if no valid tier is set, so nothing is ever silently
 * dropped by default.
 */
function currentTier(): Level {
  const t = document.body.dataset.tier as Level | undefined;
  return t && EXPORT_TIERS.some((e) => e.value === t) ? t : "deep";
}

/* ── Public mount point ──────────────────────────────────────────────────────── */

/**
 * Build and append an "Export ▾" drop-down menu button to the given toolbar
 * element. The control is a real <button> (the trigger) + a <div> containing:
 *   - a tier selector (radio group: Exec summary / Contributor / Deep (full))
 *     pre-selected to the reader's current altitude slider tier
 *   - two action items (HTML file, PDF / Print) that export at the selected tier
 * Fully keyboard accessible.
 *
 * Call once from layout.ts enhanceOnce() after the read-toolbar is built.
 */
export function mountExportMenu(toolbar: HTMLElement): void {
  const wrap = document.createElement("div");
  wrap.className = "export-wrap";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "Export");

  // ── Trigger button ──────────────────────────────────────────────────────────
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "export-trigger";
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "export-menu");
  trigger.innerHTML = 'Export <span class="export-caret" aria-hidden="true">▾</span>';

  // ── Drop-down panel ─────────────────────────────────────────────────────────
  const menu = document.createElement("div");
  menu.id = "export-menu";
  menu.className = "export-menu";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", "Export options");
  menu.hidden = true;

  // ── Tier selector (radio group) ─────────────────────────────────────────────
  const selectorWrap = document.createElement("div");
  selectorWrap.className = "export-tier-selector";
  selectorWrap.setAttribute("role", "group");
  selectorWrap.setAttribute("aria-label", "Export altitude");

  const selectorLabel = document.createElement("div");
  selectorLabel.className = "export-tier-label";
  selectorLabel.textContent = "Altitude";
  selectorWrap.appendChild(selectorLabel);

  EXPORT_TIERS.forEach(({ value, label, title }) => {
    const radioLabel = document.createElement("label");
    radioLabel.className = "export-tier-option";
    radioLabel.title = title;

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "export-tier";
    radio.value = value;
    radio.className = "export-tier-radio";

    radioLabel.appendChild(radio);
    radioLabel.appendChild(document.createTextNode(label));
    selectorWrap.appendChild(radioLabel);
  });

  menu.appendChild(selectorWrap);

  // ── Divider ─────────────────────────────────────────────────────────────────
  const divider = document.createElement("div");
  divider.className = "export-menu-divider";
  divider.setAttribute("role", "separator");
  menu.appendChild(divider);

  // ── Action items ─────────────────────────────────────────────────────────────
  const actions = document.createElement("ul");
  actions.className = "export-menu-actions";
  actions.setAttribute("role", "menu");
  actions.setAttribute("aria-label", "Export actions");

  const htmlItem = menuItem("HTML file", "Download the book as a self-contained .html file", () => {
    closeMenu();
    exportHtml(getSelectedTier());
  });
  const pdfItem = menuItem("PDF / Print", "Print the book or save as PDF via your browser's print dialog", () => {
    closeMenu();
    exportPdf(getSelectedTier());
  });

  actions.append(htmlItem, pdfItem);
  menu.appendChild(actions);

  wrap.append(trigger, menu);
  toolbar.appendChild(wrap);

  // ── Read selected tier from the radio group ─────────────────────────────────
  function getSelectedTier(): Level {
    const checked = selectorWrap.querySelector<HTMLInputElement>(
      'input[name="export-tier"]:checked',
    );
    return (checked?.value as Level | undefined) ?? "deep";
  }

  // ── Sync radio selection to the current live tier when the menu opens ────────
  function syncTierSelection(): void {
    const tier = currentTier();
    const radio = selectorWrap.querySelector<HTMLInputElement>(
      `input[name="export-tier"][value="${tier}"]`,
    );
    if (radio) radio.checked = true;
  }

  // ── Open / close ────────────────────────────────────────────────────────────
  function openMenu(): void {
    syncTierSelection();
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    // Focus first action item for keyboard users.
    const first = actions.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
  }

  function closeMenu(): void {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  }

  function toggleMenu(): void {
    if (menu.hidden) openMenu();
    else closeMenu();
  }

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });

  // Close on outside click.
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !wrap.contains(e.target as Node)) closeMenu();
  });

  // Keyboard nav: arrow keys move between action menu items; Escape closes.
  // The radio group uses native arrow-key handling within the group.
  actions.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    const items = Array.from(actions.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const idx = items.indexOf(document.activeElement as HTMLElement);
    if (ke.key === "ArrowDown") {
      ke.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (ke.key === "ArrowUp") {
      ke.preventDefault();
      // ArrowUp from first item moves focus into the tier selector.
      if (idx === 0) {
        const checked = selectorWrap.querySelector<HTMLInputElement>(
          'input[name="export-tier"]:checked',
        );
        checked?.focus();
      } else {
        items[(idx - 1 + items.length) % items.length]?.focus();
      }
    } else if (ke.key === "Escape") {
      closeMenu();
    }
  });

  // ArrowDown from last radio option moves into the action list.
  selectorWrap.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "ArrowDown") {
      const radios = Array.from(
        selectorWrap.querySelectorAll<HTMLInputElement>('input[name="export-tier"]'),
      );
      if (document.activeElement === radios[radios.length - 1]) {
        ke.preventDefault();
        const first = actions.querySelector<HTMLElement>('[role="menuitem"]');
        first?.focus();
      }
    } else if (ke.key === "Escape") {
      closeMenu();
    }
  });

  // Escape on the trigger itself.
  trigger.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Escape") closeMenu();
    if (ke.key === "ArrowDown") {
      ke.preventDefault();
      openMenu();
    }
  });
}

/* ── Helper: build a menu item ──────────────────────────────────────────────── */

function menuItem(label: string, title: string, action: () => void): HTMLLIElement {
  const li = document.createElement("li");
  li.setAttribute("role", "menuitem");
  li.setAttribute("tabindex", "-1");
  li.className = "export-menu-item";
  li.title = title;
  li.textContent = label;
  li.addEventListener("click", action);
  li.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Enter" || ke.key === " ") {
      ke.preventDefault();
      action();
    }
  });
  return li;
}

/* ── HTML export ─────────────────────────────────────────────────────────────── */

/**
 * Export the currently-rendered book as a self-contained .html file at the
 * specified altitude tier.
 *
 * Strategy:
 *   0. Await ensureAllHighlighted on the LIVE #book element so that colored
 *      token-span HTML is baked into the DOM before cloning. The clone then
 *      captures the highlighted state directly.
 *   1. Clone the #book subtree (cover + flow + chapters — already rendered,
 *      Mermaid SVGs and all).
 *   2. PRUNE by tier: remove elements above the chosen tier from the clone
 *      (exec → remove contributor + deep; contributor → remove deep; deep → all).
 *      This is done on the CLONE only — the live DOM is never mutated.
 *   3. Remove pending/unnarrated chapters (status-pending) from the clone so
 *      the export reads as a finished document.
 *   4. Strip interactive-only chrome from the clone (toolbar, pagenav, etc.).
 *   5. Strip interactive ARIA from .code-cited figures; relabel citation footers.
 *   6. Fetch the viewer stylesheet (the <link rel="stylesheet"> href) to inline.
 *   7. Dedupe Mermaid-injected <style> blocks (dedup @keyframes, merge styles).
 *   8. Prune dead app-shell CSS rules from the inlined stylesheet string.
 *   9. Collect active theme tokens from :root inline styles so the colours match.
 *  10. Attempt to embed fonts as base64 data URIs (graceful fallback if offline).
 *  11. Set data-tier on the exported <body> to the chosen tier.
 *  12. Wrap in a full HTML document and trigger a download.
 *
 * The output references NO external resources — fully self-contained.
 */
async function exportHtml(tier: Level): Promise<void> {
  const book = document.getElementById("book");
  if (!book || book.hidden) {
    alert("No book is currently open. Open a book first, then export.");
    return;
  }

  // ── 0. Highlight before cloning ──────────────────────────────────────────────
  // Syntax highlighting mutates the LIVE DOM (replaces plain textContent with
  // token-span HTML). We await it here so the clone captures colored code.
  // ensureAllHighlighted is a no-op if all elements are already highlighted.
  await ensureAllHighlighted(book);

  // ── 1. Clone the rendered book ───────────────────────────────────────────────
  // We clone the reading column's content wrapper (#book), which contains the
  // cover, flow section, and all chapter sections exactly as rendered.
  const clone = book.cloneNode(true) as HTMLElement;

  // ── 2. Prune blocks above the chosen tier ────────────────────────────────────
  // Remove higher-tier block elements from the CLONE only. This prevents content
  // leaking into the exported file via view-source (CSS alone only hides, not
  // removes). block.level is stored as data-level on each block element.
  //   exec        → remove contributor + deep elements
  //   contributor → remove deep elements
  //   deep        → keep everything
  if (tier === "exec") {
    clone.querySelectorAll('[data-level="contributor"]').forEach((el) => el.remove());
    clone.querySelectorAll('[data-level="deep"]').forEach((el) => el.remove());
  } else if (tier === "contributor") {
    clone.querySelectorAll('[data-level="deep"]').forEach((el) => el.remove());
  }
  // tier === "deep" → keep all levels.

  // ── 3. Remove pending/unnarrated chapters ────────────────────────────────────
  // Pending chapters render a "Not yet written" status pill with class
  // `status-pending` (from chapter.ts: `chapter-status status-${chapter.status}`).
  // Remove the entire .chapter section so the export reads as a finished document.
  clone.querySelectorAll(".status-pending").forEach((el) => {
    el.closest(".chapter")?.remove();
  });
  // Also strip TOC links to now-removed chapters. Both the fallback #toc and the
  // inline .book-toc use .toc-item/.toc-link; remove any that point to a chapter
  // anchor that no longer exists in the clone.
  const remainingChapterIds = new Set(
    Array.from(clone.querySelectorAll<HTMLElement>(".chapter[id]")).map((el) => el.id),
  );
  clone.querySelectorAll<HTMLAnchorElement>(".toc-link[href]").forEach((a) => {
    const hash = a.getAttribute("href") ?? "";
    const targetId = hash.startsWith("#") ? hash.slice(1) : hash;
    if (targetId && !remainingChapterIds.has(targetId)) {
      a.closest(".toc-item")?.remove();
    }
  });

  // ── 4. Strip interactive-only chrome from the clone ──────────────────────────
  // These selectors match elements that have no meaning in a static file.
  const interactiveSelectors = [
    ".read-toolbar",     // altitude slider + breadcrumb
    ".pagenav",          // prev/next nav
    ".tools-panel",      // settings slide-over
    ".export-wrap",      // the Export button itself
    ".fv-dep-btn",       // flow drill-in "<>" buttons
    ".fv-dep-panel",     // dependency drill-in panel (if open)
    ".chapter-livestate", // live narration state pills
    ".toc-livestate",    // TOC live state symbols
    ".diagram-zoom-bar", // per-diagram zoom controls (export renders at fit)
  ];
  for (const sel of interactiveSelectors) {
    clone.querySelectorAll(sel).forEach((el) => el.remove());
  }

  // ── 4a. Reset diagram zoom to fit in the clone ────────────────────────────────
  // Strip any zoom transform and dataset.zoomStep set by the live reader so
  // exported diagrams always render at their natural / fit size (never zoomed in).
  clone.querySelectorAll<HTMLElement>(".block-diagram").forEach((fig) => {
    delete fig.dataset.zoomStep;
    const svgEl = fig.querySelector<SVGSVGElement>(".diagram-svg-wrap svg");
    if (svgEl) {
      svgEl.style.removeProperty("transform");
      svgEl.style.removeProperty("transform-origin");
      svgEl.style.removeProperty("width");
    }
  });

  // ── 5. Strip interactive ARIA + relabel citations ─────────────────────────────
  // .code-cited figures carry role="button"/tabindex/aria-label (meaningful live,
  // dead noise in static HTML — screen readers announce phantom buttons).
  // Strip those attrs from the clone; relabel the citation footer to a clear
  // static form: "Source: <file>:<line>" instead of the interactive "📎 ..." form.
  clone.querySelectorAll<HTMLElement>(".code-cited").forEach((fig) => {
    fig.removeAttribute("role");
    fig.removeAttribute("tabindex");
    fig.removeAttribute("aria-label");
    // Relabel the footer. .code-cite-ref currently contains "📎 file:line".
    const ref = fig.querySelector(".code-cite-ref");
    if (ref) {
      // Strip the paperclip emoji and interactive framing; prefix with "Source: ".
      const raw = ref.textContent ?? "";
      // The emoji is U+1F4CE (📎); strip it + surrounding whitespace.
      const cleaned = raw.replace(/[\u{1F4CE}]/u, "").trim();
      ref.textContent = `Source: ${cleaned}`;
    }
  });

  // ── 6. Fetch the viewer stylesheet ───────────────────────────────────────────
  let cssText = "";
  try {
    const link = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]');
    if (link?.href) {
      const resp = await fetch(link.href);
      if (resp.ok) cssText = await resp.text();
    }
  } catch {
    // Non-fatal: the export will still work but without viewer styles.
  }

  // ── 7. Dedupe Mermaid-injected <style> blocks ─────────────────────────────────
  // Mermaid injects a full <style> per diagram (~6 KB each, duplicated @keyframes).
  // After pruning, collect all injected styles from the clone, deduplicate the
  // @keyframes declarations (keeping one copy each), and collapse into one <style>.
  // Mermaid injects styles at the SVG level (inside <svg>) or as top-level <style>
  // tags inside the diagram container — collect both.
  const mermaidStyleEls = Array.from(
    clone.querySelectorAll<HTMLStyleElement>(".block-diagram style, .diagram-svg-wrap style"),
  );
  if (mermaidStyleEls.length > 1) {
    // Collect all raw CSS text from each Mermaid style element.
    const allMermaidCss = mermaidStyleEls.map((s) => s.textContent ?? "").join("\n");
    // Remove all but the first injected style element; we will replace with merged.
    mermaidStyleEls.slice(1).forEach((s) => s.remove());
    // Deduplicate @keyframes: keep the first occurrence of each named @keyframes rule.
    const deduped = dedupeKeyframes(allMermaidCss);
    if (mermaidStyleEls[0]) {
      mermaidStyleEls[0].textContent = deduped;
    }
  }

  // ── 8. Prune dead app-shell CSS from the inlined stylesheet ──────────────────
  // The app stylesheet was written for the interactive grid shell. The static
  // export needs only book/reader/chapter/block/code/diagram/callout/cover/theme
  // rules. Strip known dead selectors to trim the exported file size.
  // We are conservative: only strip selectors we KNOW target elements that are
  // absent from the export (removed in steps 3/4 above or never included).
  if (cssText) {
    cssText = pruneDeadCssRules(cssText);
  }

  // ── 9. Capture active theme tokens ───────────────────────────────────────────
  // applyTheme() writes tokens as inline style properties on <html>. We read
  // them back and emit a :root { … } block so the theme colours are baked in.
  const themeTokens = captureThemeTokens();
  // Also carry over the data-theme attribute for theme-scoped CSS selectors.
  const dataTheme = document.documentElement.getAttribute("data-theme") ?? "";
  const dataThemeLayout = document.documentElement.getAttribute("data-theme-layout") ?? "book";

  // ── 10. Embed fonts as base64 data URIs ──────────────────────────────────────
  // Fetch the vendored woff2 files from same-origin /fonts/ and inline them as
  // @font-face data URIs. No external (Google Fonts / gstatic) requests are made.
  // Any individual file fetch failure is skipped gracefully; the export falls
  // through to system font stacks for that family. Never breaks the export.
  const fontFaceCss = await fetchAndInlineFonts();

  // ── 11. Build extra reset styles for the static page ─────────────────────────
  // The viewer stylesheet assumes a grid .app layout. For the static export we
  // want a simple vertical reading column. Also harden the overflow reset with
  // !important so future base-CSS changes can't re-break scrolling.
  const exportReset = `
/* Export: simple reading column, no grid shell */
html, body { height: auto !important; overflow: auto !important; background: var(--bg); }
body { padding: 0; margin: 0; }
#book { display: block; }
.layout, .reader-content, .reading { display: block; width: 100%; }
/* Ensure the cover and chapters stack vertically */
.cover, .flow-view, .chapter { animation: none; }`;

  // ── 12. Derive the project title from the cover heading ───────────────────────
  const coverTitle =
    clone.querySelector<HTMLElement>(".cover-title")?.textContent?.trim() ??
    "Tome export";
  // Slugify: lowercase, replace spaces and non-alphanum with hyphens.
  const slug = coverTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

  // ── 13. Assemble the HTML document ────────────────────────────────────────────
  // The exported <body> carries the chosen altitude tier as data-tier. The tier
  // is baked in — no slider is present, no force-all override is needed.
  // Blocks above the tier have already been physically removed from the clone
  // (step 2), so the CSS gating rules are a belt-and-suspenders safety net only.
  const html = `<!doctype html>
<html lang="en" data-theme="${escapeAttr(dataTheme)}" data-theme-layout="${escapeAttr(dataThemeLayout)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(coverTitle)} — Tome</title>
<style>
/* Active theme tokens (baked in from :root at export time) */
:root {
${themeTokens}
}
/* Embedded fonts (base64 data URIs — fully offline) */
${fontFaceCss}
/* Viewer stylesheet */
${cssText}
${exportReset}
</style>
</head>
<body data-tier="${escapeAttr(tier)}">
<div class="reader-content">
<div class="reading">
${clone.outerHTML}
</div>
</div>
</body>
</html>`;

  // ── 14. Trigger download ────────────────────────────────────────────────────────
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slug || "tome-export"}.html`;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoke after a tick so the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ── Font embedding helpers ──────────────────────────────────────────────────── */

/**
 * Vendored font files served from same-origin /fonts/.
 * These are the woff2 files in packages/viewer/public/fonts/ (OFL-1.1).
 *
 * Each entry provides enough info to reconstruct a minimal @font-face rule for
 * the self-contained HTML export. The actual @font-face declarations (with
 * unicode-range) live in styles.css; what the export needs is to inline the
 * binary data so the file works fully offline without any external resource.
 *
 * We embed every file so the export is self-contained regardless of which theme
 * the user has active (they may switch themes after saving).
 */
const LOCAL_FONT_FILES: ReadonlyArray<{
  file: string;        // path relative to the served root, e.g. "/fonts/foo.woff2"
  family: string;      // CSS font-family name
  style: string;       // "normal" | "italic"
  weight: string;      // e.g. "400 800" (range) or "600" (single)
  unicodeRange: string; // copy of the unicode-range from @font-face in styles.css
}> = [
  // Fraunces — normal 400–800 (variable), latin-ext + latin
  {
    file: "/fonts/fraunces-latin-ext.woff2",
    family: "Fraunces",
    style: "normal",
    weight: "400 800",
    unicodeRange:
      "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
  },
  {
    file: "/fonts/fraunces-latin.woff2",
    family: "Fraunces",
    style: "normal",
    weight: "400 800",
    unicodeRange:
      "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  },
  // Fraunces — italic 600, latin-ext + latin
  {
    file: "/fonts/fraunces-italic-latin-ext.woff2",
    family: "Fraunces",
    style: "italic",
    weight: "600",
    unicodeRange:
      "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
  },
  {
    file: "/fonts/fraunces-italic-latin.woff2",
    family: "Fraunces",
    style: "italic",
    weight: "600",
    unicodeRange:
      "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  },
  // Newsreader — normal 400–600 (variable), latin-ext + latin
  {
    file: "/fonts/newsreader-latin-ext.woff2",
    family: "Newsreader",
    style: "normal",
    weight: "400 600",
    unicodeRange:
      "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
  },
  {
    file: "/fonts/newsreader-latin.woff2",
    family: "Newsreader",
    style: "normal",
    weight: "400 600",
    unicodeRange:
      "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  },
  // Newsreader — italic 400, latin-ext + latin
  {
    file: "/fonts/newsreader-italic-latin-ext.woff2",
    family: "Newsreader",
    style: "italic",
    weight: "400",
    unicodeRange:
      "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
  },
  {
    file: "/fonts/newsreader-italic-latin.woff2",
    family: "Newsreader",
    style: "italic",
    weight: "400",
    unicodeRange:
      "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  },
  // Sora — normal 400–600 (variable), latin-ext + latin
  {
    file: "/fonts/sora-latin-ext.woff2",
    family: "Sora",
    style: "normal",
    weight: "400 600",
    unicodeRange:
      "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
  },
  {
    file: "/fonts/sora-latin.woff2",
    family: "Sora",
    style: "normal",
    weight: "400 600",
    unicodeRange:
      "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  },
  // JetBrains Mono — normal 400–600 (variable), latin-ext + latin
  {
    file: "/fonts/jetbrains-mono-latin-ext.woff2",
    family: "JetBrains Mono",
    style: "normal",
    weight: "400 600",
    unicodeRange:
      "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
  },
  {
    file: "/fonts/jetbrains-mono-latin.woff2",
    family: "JetBrains Mono",
    style: "normal",
    weight: "400 600",
    unicodeRange:
      "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  },
];

/**
 * Fetch the vendored local woff2 files (same-origin /fonts/*.woff2), base64-
 * encode each, and return a CSS string of @font-face rules with data: URIs —
 * ready to inline in the exported HTML so the file is fully self-contained.
 *
 * Uses the LOCAL_FONT_FILES list (same paths served by the viewer); no Google
 * Fonts or any other external network request. Any individual file fetch failure
 * is caught and skipped (graceful degradation to system font stacks for that
 * family) without breaking the rest. Never throws.
 */
async function fetchAndInlineFonts(): Promise<string> {
  const blocks = await Promise.all(
    LOCAL_FONT_FILES.map(async ({ file, family, style, weight, unicodeRange }) => {
      try {
        const resp = await fetch(file);
        if (!resp.ok) {
          console.warn(
            `[Tome export] Font embed: could not fetch ${file} (${resp.status}). ` +
              "Skipping — system fallback will apply for this subset.",
          );
          return null;
        }
        const buf = await resp.arrayBuffer();
        const b64 = arrayBufferToBase64(buf);
        const dataUri = `data:font/woff2;base64,${b64}`;
        return (
          `@font-face {\n` +
          `  font-family: '${family}';\n` +
          `  font-style: ${style};\n` +
          `  font-weight: ${weight};\n` +
          `  font-display: swap;\n` +
          `  src: url(${dataUri}) format('woff2');\n` +
          `  unicode-range: ${unicodeRange};\n` +
          `}`
        );
      } catch (err) {
        console.warn(`[Tome export] Font embed: error fetching ${file}:`, err);
        return null;
      }
    }),
  );

  return blocks.filter((b): b is string => b !== null).join("\n");
}

/**
 * Convert an ArrayBuffer to a base64 string without hitting the call-stack
 * limits that affect btoa(String.fromCharCode(...)) on large buffers.
 * Uses a chunked approach that works for woff2 files (typically 20–200 KB).
 */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/* ── Mermaid @keyframes deduplication ───────────────────────────────────────── */

/**
 * Given a CSS string containing potentially-duplicated @keyframes rules
 * (as Mermaid injects one full <style> per diagram), return a string with
 * each named @keyframes appearing only once (first occurrence wins).
 *
 * Non-keyframes rules (selectors, variables, etc.) are passed through unchanged.
 * This is intentionally a simple text-level pass; it is not a full CSS parser.
 * It handles the Mermaid case correctly (named @keyframes at the top level,
 * no nesting of @keyframes inside @media).
 */
function dedupeKeyframes(css: string): string {
  const seen = new Set<string>();
  // Match @keyframes <name> { ... } blocks. Mermaid uses simple @keyframes with
  // a single level of braces inside; we match to the closing "}" of the block by
  // counting brace depth so multi-rule keyframes are captured correctly.
  const result: string[] = [];
  let i = 0;

  while (i < css.length) {
    // Look for the start of an @keyframes rule.
    const kwIdx = css.indexOf("@keyframes", i);
    if (kwIdx === -1) {
      // No more @keyframes — emit the rest as-is.
      result.push(css.slice(i));
      break;
    }
    // Emit everything before this @keyframes.
    result.push(css.slice(i, kwIdx));

    // Extract the name (everything between "@keyframes" and the opening "{").
    const braceIdx = css.indexOf("{", kwIdx);
    if (braceIdx === -1) {
      // Malformed — emit the rest and stop.
      result.push(css.slice(kwIdx));
      break;
    }
    const name = css.slice(kwIdx + "@keyframes".length, braceIdx).trim();

    // Find the matching closing brace by counting depth.
    let depth = 0;
    let j = braceIdx;
    while (j < css.length) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") {
        depth--;
        if (depth === 0) { j++; break; }
      }
      j++;
    }

    const fullBlock = css.slice(kwIdx, j);

    if (!seen.has(name)) {
      seen.add(name);
      result.push(fullBlock);
    }
    // If already seen: skip the block (deduplicate).

    i = j;
  }

  return result.join("");
}

/* ── Dead CSS pruning ────────────────────────────────────────────────────────── */

/**
 * Remove CSS rules whose selectors target interactive app-shell elements that
 * are absent from the static HTML export. We are conservative: only strip rules
 * we are certain target stripped or never-included elements. All book/reader/
 * chapter/block/code/diagram/callout/cover/theme token rules are preserved.
 *
 * Implementation: character-level brace-depth scanner. We extract each top-level
 * rule (selector + block), test the selector against a dead-list, and either keep
 * or discard the whole rule. @-rules (@media, @keyframes, @font-face) are preserved
 * wholesale without descending into them.
 *
 * Selectors we strip (app-shell chrome absent from the export):
 *   .read-toolbar, .read-crumb, .altitude, .altitude-*
 *   .launcher, .launcher-overlay, onboarding steps (.step-*, .scan-step, .browse-step)
 *   .narrate-bar, .nb-*
 *   .tools-panel, .tools-head, .tools-sec, .scrim, .tok
 *   .pagenav
 *   .export-wrap, .export-trigger, .export-menu, .export-tier-*, .export-caret
 *   .topbar, .brand, .brand-*, .now, .theme-switch, .theme-pill, .topbar-*
 *   .side, .side-*, .shelf, .shelf-*, .open-btn, .openrow, .book-head, .book-caret,
 *   .book-toc, .book-badges, .book-badge, .book-delete, .book-meta, .book-sub, .side-foot
 *   .auth-*, .browse-*, .scan-bar*, .scan-line, .scan-file, .crumb-*
 *   .error-banner, .skip-link, .drop-hint, .backdrop, .scan (scanline overlay)
 *   .btn, .btn-*, .icon-btn (generic interactive controls not in the book)
 *   body.shelf-collapsed, body.side-open, body.launcher-mode, body:not(.launcher-mode)
 *   .landing, .landing-*, .theme-grid, .theme-card, .theme-swatch, .theme-tools
 *   .nb-progress-warn
 *
 * We keep: :root, [data-theme=*], reset (*), html/body base, button/a base,
 *   .cover, .cover-*, .flow-view, .fv-*, .chapter, .chapter-*, .block-*,
 *   .code-*, .hljs*, .cite*, .callout*, .md*, .diagram*, .toc*, .book
 *   (the `.book` selector used by .shelf .book is a compound; the bare `.book`
 *   selector kept for the #book article element itself),
 *   @keyframes rise, @media print, @media (max-width:*).
 */
function pruneDeadCssRules(css: string): string {
  // Pattern fragments: a rule is pruned if its selector contains any of these.
  const DEAD_PATTERNS: RegExp[] = [
    /\.read-toolbar/,
    /\.read-crumb/,
    /\.altitude\b/,
    /\.altitude-/,
    /\.launcher\b/,
    /\.launcher-overlay/,
    /\.narrate-bar/,
    /\.nb-/,
    /\.tools-panel/,
    /\.tools-head/,
    /\.tools-sec/,
    /\.scrim\b/,
    /\.tok\b/,
    /\.pagenav/,
    /\.export-wrap/,
    /\.export-trigger/,
    /\.export-menu/,
    /\.export-tier/,
    /\.export-caret/,
    /\.topbar/,
    /\.brand\b/,
    /\.brand-/,
    /\.now\b/,
    /\.theme-switch/,
    /\.theme-pill/,
    /\.topbar-/,
    /\.side\b/,
    /\.side-/,
    /\.shelf\b/,
    /\.shelf-/,
    /\.open-btn/,
    /\.openrow/,
    /\.book-head/,
    /\.book-caret/,
    /\.book-toc/,
    /\.book-badges/,
    /\.book-badge/,
    /\.book-delete/,
    /\.book-meta/,
    /\.book-sub\b/,
    /\.book-title\b/,    // shelf book title (not the .cover-title / .chapter-title)
    /\.side-foot/,
    /\.auth-/,
    /\.byok-/,
    /\.browse-/,
    /\.crumb-/,
    /\.scan-bar/,
    /\.scan-line/,
    /\.scan-file/,
    /\.error-banner/,
    /\.skip-link/,
    /\.drop-hint/,
    /\.backdrop/,
    /\.scan\b/,
    /\.btn\b/,
    /\.btn-/,
    /\.icon-btn/,
    /body\.shelf-collapsed/,
    /body\.side-open/,
    /body\.launcher-mode/,
    /body:not\(\.launcher-mode\)/,
    /\.landing\b/,
    /\.landing-/,
    /\.step-/,
    /\.scan-step/,
    /\.browse-step/,
    /\.theme-step/,
    /\.theme-grid/,
    /\.theme-card/,
    /\.theme-swatch/,
    /\.theme-tools/,
    /\.theme-import/,
    /\.auth-gate/,
    /\.nb-progress-warn/,
    /\.btn-ghost/,
    /\.btn-hero/,
    /\.soon\b/,
    /\.open-ic/,
  ];

  function isDead(selector: string): boolean {
    return DEAD_PATTERNS.some((re) => re.test(selector));
  }

  const result: string[] = [];
  let i = 0;
  const len = css.length;

  while (i < len) {
    // Skip whitespace and comments between top-level rules.
    // Collect any leading whitespace/comments to potentially re-emit.
    const wsStart = i;
    // Skip C-style block comments (/* ... */) and whitespace.
    let advanced = true;
    while (advanced) {
      advanced = false;
      while (i < len && (css[i] === " " || css[i] === "\n" || css[i] === "\r" || css[i] === "\t")) {
        i++;
        advanced = true;
      }
      if (css.startsWith("/*", i)) {
        const end = css.indexOf("*/", i + 2);
        if (end === -1) { i = len; } else { i = end + 2; }
        advanced = true;
      }
    }
    if (i >= len) break;

    const preWs = css.slice(wsStart, i);

    // Detect @-rule — preserve it wholesale (no descending).
    if (css[i] === "@") {
      // Find the opening brace (if any — some @-rules like @import have no block).
      const semiIdx = css.indexOf(";", i);
      const braceIdx = css.indexOf("{", i);

      if (braceIdx === -1 || (semiIdx !== -1 && semiIdx < braceIdx)) {
        // @-rule with semicolon and no block (e.g. @import, @charset, @namespace).
        const end = semiIdx === -1 ? len : semiIdx + 1;
        result.push(preWs + css.slice(i, end));
        i = end;
      } else {
        // @-rule with a block — find the matching closing brace by depth.
        let depth = 0;
        let j = braceIdx;
        while (j < len) {
          if (css[j] === "{") depth++;
          else if (css[j] === "}") { depth--; if (depth === 0) { j++; break; } }
          j++;
        }
        result.push(preWs + css.slice(i, j));
        i = j;
      }
      continue;
    }

    // Plain selector-block: find the opening brace.
    const braceIdx = css.indexOf("{", i);
    if (braceIdx === -1) {
      // No more rules — emit remainder (comments, whitespace).
      result.push(preWs + css.slice(i));
      break;
    }

    const selector = css.slice(i, braceIdx).trim();

    // Find the matching closing brace.
    let depth = 0;
    let j = braceIdx;
    while (j < len) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") { depth--; if (depth === 0) { j++; break; } }
      j++;
    }

    const fullRule = preWs + css.slice(i, j);

    if (!isDead(selector)) {
      result.push(fullRule);
    }
    // Otherwise: silently drop the rule.

    i = j;
  }

  return result.join("");
}

/* ── Theme token capture ─────────────────────────────────────────────────────── */

/**
 * Read back the inline style properties that applyTheme() wrote onto
 * <html> (e.g. `--bg`, `--accent`) and format them as CSS custom property
 * declarations for embedding in a :root { } block.
 */
function captureThemeTokens(): string {
  const style = document.documentElement.style;
  const lines: string[] = [];
  // style.cssText gives us exactly what applyTheme wrote (the inline styles).
  // Parse it into individual declarations.
  const raw = style.cssText;
  if (!raw) return "";
  // Split on ";" boundaries, keeping only "--" custom properties.
  for (const decl of raw.split(";")) {
    const trimmed = decl.trim();
    if (trimmed.startsWith("--")) {
      lines.push(`  ${trimmed};`);
    }
  }
  return lines.join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/* ── PDF / Print export ──────────────────────────────────────────────────────── */

/**
 * Trigger the browser's print dialog (print-to-PDF path) at the specified
 * altitude tier.
 *
 * Strategy: temporarily set document.body's data-tier to the chosen tier so
 * the @media print block's normal altitude CSS gating applies at that tier.
 * The original tier is restored after window.print() returns (and as a
 * backstop after 5 s for hosts where print() is async).
 *
 * The @media print block in styles.css hides all interactive chrome; altitude
 * filtering is handled by the existing body[data-tier] [data-level] rules with
 * no force-all override needed.
 */
function exportPdf(tier: Level): void {
  // Save the current live tier so we can restore it after printing.
  const savedTier = document.body.dataset.tier ?? "";
  document.body.dataset.tier = tier;

  // Small rAF delay so the data-tier change is painted before the print dialog
  // opens (Chromium processes style recalcs synchronously before rAF, so two
  // frames are enough to ensure the print snapshot reflects the new tier).
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.print();
      // Synchronous cleanup (works in Chromium/Firefox where print() is sync).
      document.body.dataset.tier = savedTier;
    });
  });
  // Backstop: restore the tier 5 s later in case print() is async on this host.
  setTimeout(() => { document.body.dataset.tier = savedTier; }, 5000);
}
