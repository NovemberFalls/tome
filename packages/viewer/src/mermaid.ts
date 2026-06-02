/**
 * mermaid.ts — lazy-loaded Mermaid rendering helper.
 *
 * Mermaid is a large library (~900 KB min). We must NOT bundle it into the
 * initial main.js chunk. Instead we dynamic-import it the first time a diagram
 * needs rendering; esbuild's --splitting flag makes this a genuinely separate
 * chunk that the browser only fetches on demand.
 *
 * Design decisions:
 *   - initMermaid() is called once (guarded), reads the active CSS tokens, and
 *     configures Mermaid with theme variables that match the current Tome theme.
 *   - renderDiagram(id, source, container) renders a single diagram into an
 *     existing DOM container, swapping the SVG in when ready.
 *   - renderDiagram is safe to call from renderMermaid() in blocks.ts. It
 *     returns a Promise so the caller (always async-able) can await it if needed,
 *     but renderMermaid() itself remains synchronous (returns the container
 *     immediately and lets rendering happen asynchronously in the background).
 *   - Error resilience: any mermaid.render() failure falls back to the existing
 *     <pre><code> fallback view already in the container.
 *   - Idempotency: the container carries data-mermaid-state="rendered" after a
 *     successful render so a re-render call is a no-op.
 *   - Theme switch re-render: on theme change, we re-initialise Mermaid with new
 *     token values and re-render all containers on screen.
 */

type MermaidModule = typeof import("mermaid");

let mermaidModule: MermaidModule | null = null;
let initPromise: Promise<MermaidModule> | null = null;
let currentThemeId = "";

/** Read a CSS custom property from :root (returns empty string if missing). */
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
}

/**
 * Build a mermaid themeVariables bag from the active CSS tokens.
 * We map Tome's semantic tokens onto the mermaid themeVariables contract.
 */
function buildThemeVariables(): Record<string, string> {
  const accent = token("accent");
  const ink = token("ink");
  const inkSoft = token("ink-soft");
  const inkFaint = token("ink-faint");
  const surface = token("surface");
  const surface2 = token("surface-2");
  const line = token("line");
  const fontMono = token("font-mono");
  const fontBody = token("font-body") || token("font-ui");

  // Detect light vs dark by checking if surface looks light (paper theme).
  // We use a simple heuristic: if the ink token starts with #1 (dark) it's a
  // light theme. This drives whether we use "base" or a dark variant.
  const isLight = ink.startsWith("#1") || ink.startsWith("#2");

  return {
    // Core background / node colors
    background: surface || "#161d2e",
    mainBkg: surface2 || "#1d2740",
    nodeBorder: line || "#283451",
    // Text
    primaryTextColor: ink || "#e8edf7",
    lineColor: inkSoft || "#9fb0cc",
    textColor: ink || "#e8edf7",
    // Primary nodes (entry nodes, etc.)
    primaryColor: accent || "#6ea8fe",
    primaryBorderColor: accent || "#6ea8fe",
    // Secondary / tertiary
    secondaryColor: surface2 || "#1d2740",
    secondaryTextColor: inkSoft || "#9fb0cc",
    secondaryBorderColor: line || "#283451",
    tertiaryColor: surface2 || "#1d2740",
    tertiaryTextColor: inkFaint || "#5f6f8c",
    tertiaryBorderColor: line || "#283451",
    // Cluster
    clusterBkg: surface || "#161d2e",
    clusterBorder: line || "#283451",
    titleColor: ink || "#e8edf7",
    // Edge labels
    edgeLabelBackground: surface || "#161d2e",
    // Fonts
    fontFamily: fontBody || "system-ui, sans-serif",
    altBackground: surface || "#161d2e",
    // Active element (used in sequence diagrams etc.)
    activationBorderColor: accent || "#6ea8fe",
    activationBkgColor: surface2 || "#1d2740",
    // Sequence note
    noteBkgColor: surface2 || "#1d2740",
    noteBorderColor: line || "#283451",
    noteTextColor: inkSoft || "#9fb0cc",
    // Signal
    signalColor: inkSoft || "#9fb0cc",
    signalTextColor: ink || "#e8edf7",
    // Fill
    fillType0: surface || "#161d2e",
    fillType1: surface2 || "#1d2740",
    // Misc
    labelBackground: surface || "#161d2e",
    labelBoxBkgColor: surface || "#161d2e",
    labelBoxBorderColor: line || "#283451",
    labelTextColor: ink || "#e8edf7",
    loopTextColor: inkSoft || "#9fb0cc",
    // Force text contrast on light themes
    ...(isLight
      ? {
          background: surface || "#fbfaf6",
          mainBkg: surface2 || "#f3f1e8",
          primaryTextColor: ink || "#1a1916",
          textColor: ink || "#1a1916",
          lineColor: inkSoft || "#5a564c",
        }
      : {}),
  };
}

/** (Re-)initialise Mermaid with the current theme. */
function configureMermaid(m: MermaidModule): void {
  m.default.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    themeVariables: buildThemeVariables(),
    fontFamily: token("font-body") || token("font-ui") || "system-ui",
  });
}

/** Load + initialise the mermaid module (lazy, one-time import). */
async function loadMermaid(): Promise<MermaidModule> {
  if (mermaidModule !== null) return mermaidModule;
  if (initPromise !== null) return initPromise;

  initPromise = (async () => {
    // Dynamic import — esbuild code-splitting makes this a separate chunk.
    const m = (await import("mermaid")) as MermaidModule;
    configureMermaid(m);
    currentThemeId = document.documentElement.getAttribute("data-theme") ?? "";
    mermaidModule = m;
    return m;
  })();
  return initPromise;
}

/**
 * Counter for unique mermaid render ids.
 * Mermaid needs a unique DOM id per render call; we namespace by block id.
 */
const renderSeq = new Map<string, number>();

function uniqueRenderId(blockId: string): string {
  const n = (renderSeq.get(blockId) ?? 0) + 1;
  renderSeq.set(blockId, n);
  // Sanitise blockId so it's safe as a DOM id fragment (no slashes/spaces).
  const safe = blockId.replace(/[^a-zA-Z0-9-_]/g, "_");
  return `mermaid-render-${safe}-${n}`;
}

/**
 * Render a Mermaid diagram into `container`.
 *
 * - If already rendered (data-mermaid-state="rendered"), this is a no-op
 *   unless `force` is true (used on theme re-render).
 * - The container should already have a placeholder (set by renderMermaid).
 * - On error the fallback <pre><code> source view is restored.
 */
export async function renderDiagram(
  blockId: string,
  source: string,
  container: HTMLElement,
  force = false,
): Promise<void> {
  // Guard: already rendered and not forced.
  if (container.dataset.mermaidState === "rendered" && !force) return;

  // Mark as pending so concurrent calls don't double-render.
  container.dataset.mermaidState = "pending";

  let m: MermaidModule;
  try {
    m = await loadMermaid();
  } catch (err) {
    // Mermaid itself failed to load — restore fallback.
    showFallback(container, source, "diagram library failed to load");
    container.dataset.mermaidState = "error";
    return;
  }

  // Re-check: might have been forced-rendered by another concurrent call.
  if (container.dataset.mermaidState === "rendered" && !force) return;

  try {
    const id = uniqueRenderId(blockId);
    const { svg } = await m.default.render(id, source);
    // Clear the placeholder content and inject the SVG.
    const svgWrap = container.querySelector<HTMLElement>(".diagram-svg-wrap");
    if (svgWrap) {
      svgWrap.innerHTML = svg;
      // Make the SVG responsive.
      const svgEl = svgWrap.querySelector("svg");
      if (svgEl) {
        svgEl.removeAttribute("height");
        svgEl.style.maxWidth = "100%";
        svgEl.style.height = "auto";
      }
    }
    // Remove the placeholder text if still present.
    const placeholder = container.querySelector(".diagram-placeholder");
    if (placeholder) placeholder.remove();
    container.dataset.mermaidState = "rendered";
  } catch (err) {
    // Invalid Mermaid source — fall back to the source view.
    showFallback(container, source, "couldn't render");
    container.dataset.mermaidState = "error";
  }
}

/** Restore / show the fallback <pre><code> source view. */
function showFallback(container: HTMLElement, source: string, note: string): void {
  // Remove the placeholder and any partial SVG.
  container.querySelector(".diagram-placeholder")?.remove();
  const svgWrap = container.querySelector(".diagram-svg-wrap");
  if (svgWrap) svgWrap.innerHTML = "";

  // Only append the fallback once.
  if (container.querySelector(".diagram-fallback")) return;

  const fallback = document.createElement("div");
  fallback.className = "diagram-fallback";
  const noteEl = document.createElement("p");
  noteEl.className = "diagram-fallback-note";
  noteEl.textContent = `diagram source (${note})`;
  const pre = document.createElement("pre");
  pre.className = "diagram";
  const code = document.createElement("code");
  code.textContent = source;
  pre.append(code);
  fallback.append(noteEl, pre);
  container.append(fallback);
}

/**
 * Re-render all diagrams on screen after a theme change.
 * Reads the new tokens, re-initialises Mermaid, then re-renders each rendered
 * or errored diagram (skips pending ones which will get the new config anyway).
 */
export async function reRenderAllDiagrams(): Promise<void> {
  const newThemeId = document.documentElement.getAttribute("data-theme") ?? "";
  if (newThemeId === currentThemeId && mermaidModule !== null) {
    // Theme didn't actually change.
    return;
  }
  currentThemeId = newThemeId;

  if (mermaidModule === null) {
    // Mermaid hasn't loaded yet — nothing to re-render.
    return;
  }

  // Re-initialise with fresh token values.
  configureMermaid(mermaidModule);

  const containers = document.querySelectorAll<HTMLElement>(
    ".block-diagram[data-mermaid-state]",
  );
  const tasks: Promise<void>[] = [];
  for (const container of containers) {
    const state = container.dataset.mermaidState;
    if (state === "rendered" || state === "error") {
      const blockId = container.id;
      // Recover source from fallback pre if errored, or from data attribute.
      const source = container.dataset.mermaidSource ?? "";
      if (!source) continue;
      tasks.push(renderDiagram(blockId, source, container, true));
    }
  }
  await Promise.allSettled(tasks);
}
