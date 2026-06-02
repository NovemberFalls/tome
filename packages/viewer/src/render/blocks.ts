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

function tag(block: Block, node: HTMLElement): HTMLElement {
  node.id = block.id;
  node.dataset.level = block.level;
  node.dataset.blockType = block.type;
  return node;
}

function renderHeading(block: Block): HTMLElement {
  const depth = Math.min(Math.max(block.depth ?? 2, 1), 6);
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
  // Live mermaid render is DEFERRED.
  // <!-- TODO(E4): live mermaid -->
  const wrap = el("figure", { class: "block-diagram" });
  wrap.append(el("figcaption", { class: "diagram-label" }, ["diagram"]));
  const pre = el("pre", { class: "diagram" });
  pre.append(el("code", {}, [block.diagram ?? ""]));
  wrap.append(pre);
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
