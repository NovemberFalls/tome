/**
 * highlight.ts — lazy-loaded syntax highlighting helper.
 *
 * highlight.js is a large library. We must NOT bundle it into the initial
 * main.js chunk. Instead we dynamic-import the full `highlight.js` package
 * (which includes core + all bundled languages) the first time a code element
 * needs highlighting. esbuild's --splitting flag makes this a genuinely
 * separate chunk that the browser only fetches on demand.
 *
 * We import the full build ("highlight.js") so TypeScript can resolve types
 * from the root package declaration (types/index.d.ts). The full build is
 * ~200 KB min and is always a separate async chunk, never part of main.js.
 *
 * Design decisions (mirrors mermaid.ts):
 *   - loadHighlighter() is called once (guarded via initPromise) and returns
 *     the configured HLJSApi instance.
 *   - highlightCodeEl(codeEl, language?) highlights a single <code> element
 *     in place. The plain textContent is the immediate fallback; the token-span
 *     HTML is swapped in asynchronously. On unknown language or any error the
 *     element is left as plain text (never throws).
 *   - Idempotency: highlighted elements are marked with data-hl="done" so
 *     re-calls are no-ops.
 *   - EXPORT HOOK: ensureAllHighlighted(root?) finds all not-yet-highlighted
 *     <code> elements under `root` (default: document) and awaits their
 *     highlighting. Tier 2 must call this before cloning the DOM for HTML
 *     export so the static file captures the colored token spans.
 *
 * Token → CSS custom-property mapping:
 *   Highlight.js emits class names like `.hljs-keyword`, `.hljs-string`, etc.
 *   We do NOT import highlight.js's own theme CSS (it would hard-code colors
 *   and break Tome's theme system). Instead, styles.css maps the hljs classes
 *   to the existing `--code-*` tokens defined in :root (and overridden
 *   per-theme). Switching theme instantly recolors highlighted code with no
 *   re-highlighting needed. The same rules survive unchanged in the static
 *   HTML export because styles.css is inlined and the --code-* values are
 *   baked from the active theme tokens at export time.
 */

import type { HLJSApi } from "highlight.js";

let hljs: HLJSApi | null = null;
let initPromise: Promise<HLJSApi> | null = null;

/**
 * Lazily load the highlight.js full build (core + all languages).
 * Safe to call from multiple code paths concurrently — returns the same
 * Promise so the module is only fetched once.
 *
 * The dynamic import triggers esbuild code-splitting: the highlight.js code
 * lands in its own chunk separate from main.js.
 */
async function loadHighlighter(): Promise<HLJSApi> {
  if (hljs !== null) return hljs;
  if (initPromise !== null) return initPromise;

  initPromise = (async () => {
    // Dynamic import — esbuild code-splitting makes this a separate chunk.
    // The `highlight.js` barrel exports the fully-configured HLJSApi default.
    const mod = await import("highlight.js");
    const instance = (mod as unknown as { default: HLJSApi }).default;
    hljs = instance;
    return instance;
  })();

  return initPromise;
}

/** Canonical data attribute used to mark already-highlighted elements. */
const HL_ATTR = "hl";
const HL_DONE = "done";

/**
 * Common language tag aliases so block.language values from the engine
 * (which may use short names) map to registered highlight.js language names.
 */
const LANG_ALIASES: Record<string, string> = {
  ts: "typescript",
  js: "javascript",
  jsx: "javascript",
  tsx: "typescript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  zsh: "bash",
  htm: "xml",
  html: "xml",
  cs: "csharp",
  "c++": "cpp",
  mdx: "markdown",
  md: "markdown",
  yml: "yaml",
};

/**
 * Highlight a single `<code>` element in place, using the language hint from
 * `data-lang` on the element (set by renderCode in blocks.ts) or the optional
 * `language` parameter.
 *
 * - Keeps plain text as the immediate fallback until highlighting completes.
 * - Swaps in the token-span HTML once ready.
 * - On unknown/unregistered language: falls back to auto-detection.
 * - On any error: leaves plain text untouched. Never throws.
 * - Idempotent: no-op if `data-hl="done"` is already set.
 */
export async function highlightCodeEl(
  codeEl: HTMLElement,
  language?: string,
): Promise<void> {
  // Idempotency guard.
  if (codeEl.dataset[HL_ATTR] === HL_DONE) return;

  // Mark as pending so concurrent calls on the same element skip double work.
  codeEl.dataset[HL_ATTR] = "pending";

  let instance: HLJSApi;
  try {
    instance = await loadHighlighter();
  } catch {
    // highlight.js itself failed to load — leave plain text, reset marker.
    delete codeEl.dataset[HL_ATTR];
    return;
  }

  // Re-check after await (another concurrent call may have finished first).
  if (codeEl.dataset[HL_ATTR] === HL_DONE) return;

  try {
    const code = codeEl.textContent ?? "";
    const rawLang = language ?? codeEl.dataset.lang ?? "";
    const lang = LANG_ALIASES[rawLang] ?? rawLang;

    let highlighted: string;
    if (lang && instance.getLanguage(lang)) {
      // Use explicit language highlighting.
      highlighted = instance.highlight(code, { language: lang }).value;
    } else {
      // Unknown or missing language hint — auto-detect across registered langs.
      highlighted = instance.highlightAuto(code).value;
    }

    // Only swap in if the result is non-trivially different from plain text
    // (i.e. highlight.js actually added span markup). This avoids a pointless
    // DOM mutation on files that are purely plain text.
    if (highlighted.includes("<span")) {
      codeEl.innerHTML = highlighted;
    }
    codeEl.dataset[HL_ATTR] = HL_DONE;
  } catch {
    // Highlight failed — leave plain text, mark done so we don't retry.
    codeEl.dataset[HL_ATTR] = HL_DONE;
  }
}

/**
 * EXPORT HOOK — ensureAllHighlighted(root?)
 *
 * Finds every `<code>` element under `root` (defaults to `document`) that has
 * not yet been highlighted (does NOT carry `data-hl="done"`) and awaits
 * syntax highlighting for each element in parallel.
 *
 * Tier 2 must call this before cloning the DOM for HTML export so the static
 * file captures the colored token-span markup rather than plain text.
 *
 * Usage in export.ts (Tier 2):
 *
 *   import { ensureAllHighlighted } from "./highlight.js";
 *
 *   // In exportHtml(), before `const clone = book.cloneNode(true)`:
 *   const book = document.getElementById("book");
 *   if (book) await ensureAllHighlighted(book);
 *
 *   // Then clone and proceed as normal.
 *   const clone = book.cloneNode(true) as HTMLElement;
 *
 * The function is safe to call even if no code blocks exist (resolves
 * instantly). It never throws — individual element failures are silently
 * swallowed by highlightCodeEl's internal error handling.
 *
 * @param root  The subtree to search. Defaults to `document` if omitted.
 */
export async function ensureAllHighlighted(root: ParentNode = document): Promise<void> {
  const codeEls = Array.from(
    root.querySelectorAll<HTMLElement>(`code:not([data-hl="${HL_DONE}"])`),
  );
  if (codeEls.length === 0) return;

  // Fire all in parallel — highlight.js is synchronous under the hood after
  // the initial dynamic import. loadHighlighter() returns the cached instance
  // after the first call, so concurrent calls are cheap.
  await Promise.allSettled(codeEls.map((el) => highlightCodeEl(el)));
}
