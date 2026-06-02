/**
 * citations.ts — render `tome:cite/<id>` markers as hoverable chips, and a
 * shared floating card that shows the embedded source slice.
 *
 * Citations embed a real code slice (`citations[id].snippet`), so hover works
 * even when no repo is checked out (the bundle is self-contained / shareable).
 */
import type { Citation, TomeBundle } from "@tome/shared";
import { el, escapeHtml } from "./dom.js";

let citationIndex: Record<string, Citation> = {};
let card: HTMLDivElement | null = null;
let hideTimer: number | undefined;

/** Call once after a bundle loads. */
export function setCitations(bundle: TomeBundle): void {
  citationIndex = bundle.citations ?? {};
}

function ensureCard(): HTMLDivElement {
  if (card) return card;
  card = el("div", { class: "cite-card", role: "tooltip", "aria-hidden": "true" });
  card.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
  card.addEventListener("mouseleave", hideCard);
  document.body.append(card);
  return card;
}

function renderCardContents(c: Citation): HTMLDivElement {
  const startLine = c.snippetStartLine ?? c.startLine;
  const header = el("div", { class: "cite-card-head" }, [
    el("span", { class: "cite-card-file" }, [`${c.file}:${c.startLine}`]),
    ...(c.symbol ? [el("span", { class: "cite-card-symbol" }, [c.symbol])] : []),
  ]);

  // Number each snippet line from snippetStartLine for context.
  const lines = c.snippet.split("\n");
  const numbered = lines
    .map((line, i) => {
      const n = String(startLine + i);
      return `<span class="ln">${n}</span>${escapeHtml(line)}`;
    })
    .join("\n");
  const pre = el("pre", { class: "cite-card-pre" });
  pre.innerHTML = `<code>${numbered}</code>`;

  return el("div", {}, [header, pre]);
}

function positionCard(anchor: HTMLElement): void {
  const c = ensureCard();
  const r = anchor.getBoundingClientRect();
  const margin = 8;
  // The card is `position: fixed` (styles.css), so it tracks the VIEWPORT — no
  // scroll offsets. This is correct even though the scroll container is the
  // `.reader` pane (body has overflow:hidden), where window.scrollX/Y are 0.
  c.style.visibility = "hidden";
  c.style.display = "block";
  const cw = c.offsetWidth;
  const ch = c.offsetHeight;
  let left = r.left;
  let top = r.bottom + margin;
  if (left + cw > window.innerWidth - margin) {
    left = window.innerWidth - cw - margin;
  }
  if (left < margin) left = margin;
  // Flip above if it would run off the bottom.
  if (r.bottom + ch + margin > window.innerHeight) {
    top = r.top - ch - margin;
  }
  c.style.left = `${Math.round(left)}px`;
  c.style.top = `${Math.round(top)}px`;
  c.style.visibility = "visible";
}

function showCardFor(anchor: HTMLElement, id: string): void {
  const cite = citationIndex[id];
  const c = ensureCard();
  window.clearTimeout(hideTimer);
  if (!cite) {
    c.innerHTML = "";
    c.append(el("div", { class: "cite-card-missing" }, [`Unknown citation: ${id}`]));
  } else {
    c.innerHTML = "";
    c.append(renderCardContents(cite));
  }
  c.setAttribute("aria-hidden", "false");
  positionCard(anchor);
}

function hideCard(): void {
  hideTimer = window.setTimeout(() => {
    if (card) {
      card.setAttribute("aria-hidden", "true");
      card.style.display = "none";
    }
  }, 120);
}

/** Wire hover/focus listeners on a chip-like element pointing at citation `id`. */
export function attachCitationInteractions(anchor: HTMLElement, id: string): void {
  anchor.addEventListener("mouseenter", () => showCardFor(anchor, id));
  anchor.addEventListener("mouseleave", hideCard);
  anchor.addEventListener("focus", () => showCardFor(anchor, id));
  anchor.addEventListener("blur", hideCard);
}

/** Build a citation chip element for inline use in prose. */
export function makeCiteChip(id: string, label: string): HTMLElement {
  const cite = citationIndex[id];
  const text = label || (cite ? `${cite.file}:${cite.startLine}` : id);
  const chip = el(
    "span",
    {
      class: "cite",
      "data-cite": id,
      tabindex: "0",
      role: "button",
      "aria-label": `Citation ${text}`,
    },
    [text],
  );
  attachCitationInteractions(chip, id);
  return chip;
}
