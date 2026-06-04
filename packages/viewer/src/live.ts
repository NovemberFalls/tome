/**
 * live.ts — incremental render during a live narration run.
 *
 * The structural book is rendered once (from the `scanned` bundle). As each
 * chapter narrates, the server streams `chapter_start` → `chapter_done`; this
 * module updates the existing DOM in place rather than re-rendering the whole
 * book, so the reader can keep reading finished chapters while later ones land:
 *
 *   - the chapter section (`[data-chapter="<id>"]`) gets its blocks swapped in
 *     and its header status pill updated,
 *   - the matching TOC item shows a per-chapter state (queued / narrating /
 *     done / error), and
 *   - the matching home-view node (a flow step card) shows the same state.
 *
 * Status keys are stable chapter ids, shared by chapter.ts (`data-chapter`),
 * book.ts (TOC links carry `data-chapter` too) and flowView.ts (flow-spine step
 * cards carry `data-chapter`). All three are tagged at render time so we can
 * find them here.
 *
 * The home view is the flow-spine (flowView.ts, class `.fv-node`). The selector
 * below queries for `.fv-node[data-chapter]` — the `data-chapter` + `data-state`
 * attribute contract is shared with the TOC so the live state mechanism is uniform.
 */
import type { Block, Citation, TomeBundle } from "@tome/shared";
import { clear, el } from "./dom.js";
import { renderBlock } from "./render/blocks.js";
import { refreshNav } from "./layout.js";

export type ChapterState = "queued" | "narrating" | "done" | "error";

const STATE_LABEL: Record<ChapterState, string> = {
  queued: "queued",
  narrating: "narrating…",
  done: "done",
  error: "error",
};

/** Tag a chapter's TOC item + flow-spine step node so live updates can find them. */
function chapterTargets(chapterId: string): {
  section: HTMLElement | null;
  tocItem: HTMLElement | null;
  flowNode: SVGGElement | null;
} {
  const section = document.querySelector<HTMLElement>(
    `.chapter[data-chapter="${cssEscape(chapterId)}"]`,
  );
  const tocItem = document.querySelector<HTMLElement>(
    `.toc-item[data-chapter="${cssEscape(chapterId)}"]`,
  );
  // The flow-spine step cards carry class `fv-node` and `data-chapter` (flowView.ts).
  const flowNode = document.querySelector<SVGGElement>(
    `.fv-node[data-chapter="${cssEscape(chapterId)}"]`,
  );
  return { section, tocItem, flowNode };
}

/** Minimal CSS.escape shim (chapter ids are `ch-NN` style, but be safe). */
function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\\]]/g, "\\$&");
}

/** Set a chapter's live state across the section header, TOC, and flow-spine node. */
export function setChapterState(chapterId: string, state: ChapterState): void {
  const { section, tocItem, flowNode } = chapterTargets(chapterId);

  if (section) {
    section.dataset.state = state;
    const header = section.querySelector(".chapter-header");
    let pill = header?.querySelector<HTMLElement>(".chapter-livestate");
    if (header && !pill) {
      pill = el("span", { class: "chapter-livestate" });
      header.append(pill);
    }
    if (pill) {
      pill.dataset.state = state;
      pill.textContent = STATE_LABEL[state];
      pill.hidden = state === "done"; // a finished chapter needs no pill
    }
  }

  if (tocItem) {
    tocItem.dataset.state = state;
    let badge = tocItem.querySelector<HTMLElement>(".toc-livestate");
    const link = tocItem.querySelector(".toc-link");
    if (link && !badge) {
      badge = el("span", { class: "toc-livestate", "aria-hidden": "true" });
      link.append(badge);
    }
    if (badge) {
      badge.dataset.state = state;
      badge.textContent = symbolFor(state);
    }
  }

  if (flowNode) {
    flowNode.dataset.state = state;
    flowNode.setAttribute("data-state", state);
  }
}

function symbolFor(state: ChapterState): string {
  switch (state) {
    case "done":
      return "✓";
    case "narrating":
      return "●";
    case "error":
      return "⚠";
    default:
      return "○";
  }
}

/**
 * Replace a chapter's body with freshly-narrated blocks (from `chapter_done`).
 * Mirrors the title-dedupe in chapter.ts: drop a leading heading that merely
 * repeats the chapter title (already shown in the header).
 */
export function applyChapterBlocks(
  chapterId: string,
  blocks: Block[],
  bundle: TomeBundle,
  businessTitle?: string,
  technicalTitle?: string,
): void {
  const { section } = chapterTargets(chapterId);
  if (!section) return;

  const rendered = dropRedundantHeading(blocks, businessTitle, technicalTitle);

  let body = section.querySelector<HTMLElement>(".chapter-body");
  const empty = section.querySelector(".chapter-empty");
  if (empty) empty.remove();
  if (!body) {
    body = el("div", { class: "chapter-body" });
    section.append(body);
  } else {
    clear(body);
  }
  for (const block of rendered) {
    body.append(renderBlock(block, bundle));
  }

  // The structural "Not yet written" status pill is now stale — clear it.
  const status = section.querySelector(".chapter-status");
  if (status) status.remove();

  // Section heights changed as this chapter's body streamed in — keep the
  // bottom pagenav (progress / "n / total") and breadcrumb in sync.
  refreshNav();
}

function normalizeTitle(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

function dropRedundantHeading(
  blocks: Block[],
  businessTitle?: string,
  technicalTitle?: string,
): Block[] {
  const [first, ...rest] = blocks;
  if (!first || first.type !== "heading") return blocks;
  const headingText = normalizeTitle(first.text ?? "");
  const matches =
    (businessTitle != null && headingText === normalizeTitle(businessTitle)) ||
    (technicalTitle != null && headingText === normalizeTitle(technicalTitle));
  return matches ? rest : blocks;
}

/** Merge a freshly-narrated chapter's citations into the live index. */
export function mergeCitations(
  bundle: TomeBundle,
  citations: Record<string, Citation> | undefined,
): void {
  if (!citations) return;
  bundle.citations = { ...(bundle.citations ?? {}), ...citations };
}
