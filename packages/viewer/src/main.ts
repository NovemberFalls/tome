/**
 * main.ts — viewer entry point.
 *
 * Two modes, decided by ONE fact: is a launcher session token present?
 *
 *   LAUNCHER MODE (token in `<meta name="tome-session-token">`):
 *     the full experience — auth once → pick a theme → pick a folder → watch it
 *     scan + narrate live → read the book. Driven by `runLauncher` (launcher.ts)
 *     against the `@tome/server` API. This is the headline path.
 *
 *   STATIC MODE (no token; viewer opened without the launcher):
 *     the original File System Access folder-pick (no narration) + the
 *     "Open file…" / drag-drop fallbacks. The Klikor example is NEVER
 *     auto-loaded; it sits behind an explicit "Try the example" button.
 *
 * The render path (`render`) is shared by both modes and unchanged: cover, TOC,
 * floor plan, every chapter, the altitude slider, citation hover.
 */
import type { TomeBundle } from "@tome/shared";
import { loadBundle, readBundleFromFile } from "./loader.js";
import {
  pickFolderAndScan,
  UnsupportedBrowserError,
  type PickerPhase,
} from "./folderPicker.js";
import { setCitations } from "./citations.js";
import { renderBookColumn, renderToc, renderChapterOutline } from "./render/book.js";
import { renderFloorplan } from "./floorplan.js";
import { mountAltitudeSlider } from "./altitude.js";
import { el } from "./dom.js";
import { readSessionToken } from "./session.js";
import { runLauncher } from "./launcher.js";
import { applyTheme, loadSavedTheme, presetById, DEFAULT_THEME_ID } from "./themes.js";
import { mountThemeSwitcher, reflectActiveTheme } from "./themeSwitcher.js";
import { enhanceOnce, enhanceAfterRender } from "./layout.js";

function $(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing mount #${id} in index.html`);
  return node;
}

function showError(message: string): void {
  const banner = $("error-banner");
  banner.textContent = message;
  banner.hidden = false;
}

function clearError(): void {
  const banner = $("error-banner");
  banner.hidden = true;
  banner.textContent = "";
}

/** Show the landing / empty state (and hide the book + overview side panel). */
function showLanding(): void {
  $("landing").hidden = false;
  $("book").hidden = true;
  // The overview side panel (floor-plan + outline + nodes) only makes sense
  // alongside a book, so it stays hidden on the landing screen.
  const panel = document.getElementById("sidepanel");
  if (panel) panel.hidden = true;
  setNowReading("Open a folder to begin");
}

/** Hide the landing state once a bundle is on screen. */
function hideLanding(): void {
  $("landing").hidden = true;
  $("book").hidden = false;
  const panel = document.getElementById("sidepanel");
  if (panel) panel.hidden = false;
}

/** Update the topbar "now reading" label. */
function setNowReading(html: string): void {
  const node = document.getElementById("now-reading");
  if (node) node.innerHTML = html;
}

/** Update the live scan-status region (empty string clears it). */
function setScanStatus(html: string): void {
  $("scan-status").innerHTML = html;
}

let sliderMounted = false;
let hasBook = false;

function render(bundle: TomeBundle): void {
  clearError();
  setScanStatus("");
  hideLanding();
  setCitations(bundle);

  document.title = `${bundle.book.cover.title} — Tome`;
  setNowReading(`Reading <b>${escapeForStatus(bundle.book.cover.title)}</b>`);

  renderBookColumn($("book"), bundle);
  renderToc($("toc"), bundle);
  renderFloorplan($("floorplan"), bundle);
  renderChapterOutline($("chapter-outline-body"), bundle);

  if (!sliderMounted) {
    mountAltitudeSlider($("altitude-mount"), "contributor");
    sliderMounted = true;
  }
  hasBook = true;
  // Re-bind the layout enhancer's per-render bits (TOC links, floor-plan nodes)
  // and re-run scroll-spy so the pagenav/breadcrumb/active-TOC pick up this
  // (re-)render. Idempotent across book switches and live narration.
  enhanceAfterRender();
  // The reader pane is the scroll container (body has overflow:hidden), so reset
  // its scroll — not the window's.
  scrollReaderTop();
}

/** Reset the reader pane (the actual scroll container) to the top. */
function scrollReaderTop(): void {
  const reader = document.getElementById("reader");
  if (reader) reader.scrollTop = 0;
  else window.scrollTo({ top: 0 });
}

/* ── Folder picker — the STATIC-mode headline path ──────────────────────── */

let scanning = false;

function setFolderButtonsDisabled(disabled: boolean): void {
  for (const id of ["choose-folder", "choose-folder-hero"]) {
    const btn = document.getElementById(id) as HTMLButtonElement | null;
    if (btn) btn.disabled = disabled;
  }
}

function onPickerProgress(phase: PickerPhase, detail?: { name?: string }): void {
  if (phase === "picking") {
    setScanStatus("");
    return;
  }
  showLanding();
  const name = detail?.name ?? "your codebase";
  setScanStatus(
    `Reading ${escapeForStatus(name)}…` +
      `<span class="scan-sub">This runs entirely on your machine. Nothing is uploaded.</span>`,
  );
}

function escapeForStatus(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function runFolderPick(): Promise<void> {
  if (scanning) return;
  scanning = true;
  setFolderButtonsDisabled(true);
  clearError();
  try {
    const result = await pickFolderAndScan(onPickerProgress);
    if (result === null) {
      setScanStatus("");
      if (hasBook) hideLanding();
      else showLanding();
      return;
    }
    render(result.bundle);
  } catch (err) {
    setScanStatus("");
    if (err instanceof UnsupportedBrowserError) {
      showLanding();
      showError(
        "Folder scanning needs Chrome, Edge, Brave, or Arc. " +
          "You can still open a .tome.json file.",
      );
    } else {
      showLanding();
      showError(`Could not read that folder: ${(err as Error).message}`);
    }
  } finally {
    scanning = false;
    setFolderButtonsDisabled(false);
  }
}

function wireFolderPicker(): void {
  for (const id of ["choose-folder", "choose-folder-hero"]) {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener("click", () => void runFolderPick());
  }
}

/* ── File-open + drag-drop fallback (preserved) ─────────────────────────── */

async function loadFromFile(file: File): Promise<void> {
  if (scanning) return;
  scanning = true;
  setFolderButtonsDisabled(true);
  try {
    const bundle = await readBundleFromFile(file);
    render(bundle);
  } catch (err) {
    showError((err as Error).message);
  } finally {
    scanning = false;
    setFolderButtonsDisabled(false);
  }
}

/* ── "Try the example" — explicit, never auto-loaded ────────────────────── */

async function loadExample(): Promise<void> {
  clearError();
  try {
    const bundle = await loadBundle("./bundle.json");
    render(bundle);
  } catch (err) {
    showError(`Could not load the example: ${(err as Error).message}`);
  }
}

function wireExampleButtons(): void {
  for (const id of ["try-example", "try-example-hero"]) {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener("click", () => void loadExample());
  }
}

/* ── File-open + drag-drop fallback ─────────────────────────────────────── */

function wireFileInput(): void {
  const input = el("input", {
    type: "file",
    accept: ".json,application/json",
    style: "display:none",
  }) as HTMLInputElement;
  document.body.append(input);

  const openInput = (): void => input.click();
  for (const id of ["open-file", "open-file-hero"]) {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener("click", openInput);
  }

  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    void loadFromFile(file).finally(() => {
      input.value = "";
    });
  });

  window.addEventListener("dragover", (e) => {
    e.preventDefault();
    document.body.classList.add("dragging");
  });
  window.addEventListener("dragleave", (e) => {
    if (e.target === document.documentElement) {
      document.body.classList.remove("dragging");
    }
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    document.body.classList.remove("dragging");
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    void loadFromFile(file);
  });
}

/* ── Boot: launcher vs static ───────────────────────────────────────────── */

/** Apply the saved theme (or the default) so the very first paint is themed. */
function applyInitialTheme(): void {
  const saved = loadSavedTheme();
  const theme = saved ?? presetById(DEFAULT_THEME_ID) ?? presetById("cli")!;
  applyTheme(theme);
  reflectActiveTheme(theme.id);
}

async function boot(): Promise<void> {
  applyInitialTheme();
  // The theme switcher in the topbar is ALWAYS available (both modes, every step).
  const switchMount = document.getElementById("theme-switch");
  if (switchMount) mountThemeSwitcher(switchMount);
  // Build the single-rail chrome ONCE (toolbar + altitude relocation, pagenav,
  // tools slide-over, collapsible shelf, mobile burger). Must run before the
  // first render so the altitude mount is already relocated into the toolbar.
  enhanceOnce();

  const token = readSessionToken();
  if (token) {
    // LAUNCHER MODE — the full loop. No example auto-load; no FSA picker.
    document.body.classList.add("launcher-mode");
    try {
      await runLauncher(token, { render, showError, clearError });
    } catch (err) {
      showError(`Launcher error: ${(err as Error).message}`);
      showLanding();
    }
    return;
  }

  // STATIC MODE — original folder-pick + file fallbacks. The example is behind
  // an explicit button; we do NOT auto-load Klikor on first paint.
  document.body.classList.add("static-mode");
  wireFolderPicker();
  wireFileInput();
  wireExampleButtons();
  showLanding();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot());
} else {
  void boot();
}
