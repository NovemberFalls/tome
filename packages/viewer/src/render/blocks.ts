/**
 * blocks.ts — render one Block of a chapter to a DOM element.
 *
 * Every element carries `data-level={block.level}` (the altitude CSS filters on
 * this) and a stable `id={block.id}` (for future annotations). Pure CSS hides
 * blocks above the current tier — we always render every block once.
 */
import type { Block, Citation, TomeBundle } from "@tome/shared";
import { el, escapeHtml } from "../dom.js";
import { renderMarkdown } from "../markdown.js";
import { attachCitationInteractions } from "../citations.js";
import { renderDiagram, buildZoomBar } from "../mermaid.js";
import { highlightCodeEl } from "../highlight.js";

function tag(block: Block, node: HTMLElement): HTMLElement {
  node.id = block.id;
  node.dataset.level = block.level;
  node.dataset.blockType = block.type;
  return node;
}

function renderHeading(block: Block): HTMLElement {
  // Chapter titles are now <h2> (see chapter.ts). Block-level headings nest
  // under the chapter <h2>, so they start at h3 and go deeper. We clamp to
  // h3–h6 so no block ever emits an h1 or h2, preserving the heading hierarchy:
  //   h1  → cover title only (renderCover in book.ts)
  //   h2  → chapter titles (renderChapter in chapter.ts)
  //   h3+ → block headings (here), depth-aware up to h6
  const rawDepth = block.depth ?? 3;
  // Map raw depth (1-based from the engine, often 1 or 2 for "section" headings)
  // so that depth=1 → h3, depth=2 → h4, etc., clamped to h6 max.
  const depth = Math.min(Math.max(rawDepth + 2, 3), 6);
  const h = document.createElement(`h${depth}` as keyof HTMLElementTagNameMap);
  h.className = "block-heading";
  h.textContent = block.text ?? "";
  return tag(block, h);
}

function renderProse(block: Block): HTMLElement {
  const wrap = el("div", { class: "block-prose" });
  wrap.append(renderMarkdown(block.markdown ?? ""));
  return tag(block, wrap);
}

function renderTable(block: Block): HTMLElement {
  const wrap = el("div", { class: "block-table" });
  wrap.append(renderMarkdown(block.markdown ?? ""));
  return tag(block, wrap);
}

function renderMermaid(block: Block): HTMLElement {
  const source = block.diagram ?? "";
  const wrap = el("figure", { class: "block-diagram" });
  // Stash the raw source on the element so the theme-switch re-renderer can
  // recover it without needing to re-parse the bundle.
  wrap.dataset.mermaidSource = source;

  wrap.append(el("figcaption", { class: "diagram-label" }, ["diagram"]));

  // Wrapper that will hold the rendered SVG.
  const svgWrap = el("div", { class: "diagram-svg-wrap" });
  wrap.append(svgWrap);

  if (!source.trim()) {
    // Empty source — fall straight to the fallback pre view; no async needed.
    const fallback = el("div", { class: "diagram-fallback" });
    fallback.append(el("p", { class: "diagram-fallback-note" }, ["diagram source (empty)"]));
    const pre = el("pre", { class: "diagram" });
    pre.append(el("code", {}, [""]));
    fallback.append(pre);
    wrap.append(fallback);
    wrap.dataset.mermaidState = "error";
    return tag(block, wrap);
  }

  // Show a lightweight placeholder while Mermaid loads asynchronously.
  const placeholder = el("p", { class: "diagram-placeholder" }, ["Rendering diagram…"]);
  wrap.append(placeholder);

  // Kick off async render — renderMermaid itself remains synchronous (returns
  // the container immediately). The idempotency guard inside renderDiagram
  // ensures a block is never double-rendered if applyChapterBlocks calls us
  // again on the same DOM node.
  // After the render resolves we build the zoom bar so it wires onto the real
  // SVG element. If the render fails (error path) the zoom bar is still built
  // but applyZoom finds no SVG and is a no-op, so no harm done.
  void renderDiagram(block.id, source, wrap).then(() => {
    buildZoomBar(wrap);
  });

  return tag(block, wrap);
}

function renderCallout(block: Block): HTMLElement {
  const kind = block.kind ?? "note";
  const box = el("div", { class: `callout callout-${kind}`, role: "note" });
  const head = el("div", { class: "callout-head" }, [
    el("span", { class: "callout-icon", "aria-hidden": "true" }, [iconFor(kind)]),
    el("span", { class: "callout-kind" }, [kind]),
  ]);
  box.append(head);
  if (block.title) {
    box.append(el("div", { class: "callout-title" }, [block.title]));
  }
  box.append(renderMarkdown(block.markdown ?? ""));
  if (block.provenance && block.provenance.ref) {
    box.append(
      el("div", { class: "callout-provenance" }, [
        `source (${block.provenance.type}): ${block.provenance.ref}`,
      ]),
    );
  } else if (block.provenance) {
    box.append(
      el("div", { class: "callout-provenance" }, [`source: ${block.provenance.type}`]),
    );
  }
  return tag(block, box);
}

function iconFor(kind: string): string {
  switch (kind) {
    case "why":
      return "?";
    case "warning":
      return "!";
    case "tip":
      return "*";
    case "cite":
      return "“"; // left double quote
    default:
      return "i";
  }
}

function renderCode(block: Block, citations: Record<string, Citation>): HTMLElement {
  const fig = el("figure", { class: "block-code" });
  if (block.caption) {
    fig.append(el("figcaption", { class: "code-caption" }, [block.caption]));
  }
  const pre = el("pre", { class: "code-exhibit" });
  const code = el("code", {});
  if (block.language) code.dataset.lang = block.language;
  code.textContent = block.code ?? "";
  pre.append(code);
  fig.append(pre);

  // Kick off syntax highlighting asynchronously (fire-and-forget, like mermaid's
  // renderDiagram call). Plain text is the immediate fallback while the highlighter
  // chunk loads. The `data-hl` marker on the <code> element ensures idempotency
  // and allows ensureAllHighlighted() in highlight.ts to find unhighlighted elements
  // before the static export clones the DOM (Tier 2 export hook).
  void highlightCodeEl(code, block.language);

  if (block.citationId) {
    const id = block.citationId;
    const cite = citations[id];
    fig.classList.add("code-cited");
    fig.dataset.cite = id;
    fig.tabIndex = 0;
    fig.setAttribute("role", "button");
    const refLabel = cite ? `${cite.file}:${cite.startLine}` : id;
    fig.setAttribute("aria-label", `Code exhibit — citation ${refLabel}`);
    fig.append(
      el("div", { class: "code-cite-ref" }, [`\u{1F4CE} ${refLabel}`]),
    );
    // Hover/focus shows the citation slice card (same card as inline chips).
    attachCitationInteractions(fig, id);
  }
  return tag(block, fig);
}

/** Render a single block element. */
export function renderBlock(block: Block, bundle: TomeBundle): HTMLElement {
  const citations = bundle.citations ?? {};
  switch (block.type) {
    case "heading":
      return renderHeading(block);
    case "prose":
      return renderProse(block);
    case "table":
      return renderTable(block);
    case "mermaid":
      return renderMermaid(block);
    case "callout":
      return renderCallout(block);
    case "code":
      return renderCode(block, citations);
    default: {
      // Unknown block type — degrade gracefully, never throw.
      const wrap = el("div", { class: "block-unknown" });
      wrap.append(
        el("pre", {}, [escapeHtml(JSON.stringify(block, null, 2))]),
      );
      return tag(block, wrap);
    }
  }
}
