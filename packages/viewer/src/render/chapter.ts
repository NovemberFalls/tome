/**
 * chapter.ts — render one Chapter: a header (business title + technical
 * subtitle + status) followed by every block in order. All blocks are rendered
 * once; the altitude CSS hides the ones above the current tier.
 */
import type { Block, Chapter, TomeBundle } from "@tome/shared";
import { el } from "../dom.js";
import { renderBlock } from "./blocks.js";

export function chapterAnchorId(chapter: Chapter): string {
  return `ch-anchor-${chapter.id}`;
}

/** Normalize a title for comparison (trim + collapse internal whitespace). */
function normalizeTitle(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The engine emits each chapter's first block as a `heading` whose text equals
 * the chapter's business (or technical) title — which the rendered
 * `.chapter-title` already shows. Drop that leading heading so the title isn't
 * printed twice. We only ever skip the *first* block, and only when it's a
 * heading that matches; everything else renders untouched.
 */
function blocksAfterRedundantHeading(chapter: Chapter): Block[] {
  const [first, ...rest] = chapter.blocks;
  if (!first || first.type !== "heading") return chapter.blocks;
  const headingText = normalizeTitle(first.text ?? "");
  const matchesTitle =
    headingText === normalizeTitle(chapter.businessTitle) ||
    (chapter.title != null && headingText === normalizeTitle(chapter.title));
  return matchesTitle ? rest : chapter.blocks;
}

export function renderChapter(chapter: Chapter, bundle: TomeBundle): HTMLElement {
  const section = el("section", {
    class: "chapter",
    id: chapterAnchorId(chapter),
    "data-chapter": chapter.id,
    "aria-labelledby": `${chapterAnchorId(chapter)}-title`,
  });

  const header = el("header", { class: "chapter-header" });
  header.append(
    el("div", { class: "chapter-order" }, [`Chapter ${chapter.order}`]),
  );
  // Chapter titles use h2. The only h1 in a book is the cover title (renderCover
  // in book.ts). This preserves a correct heading hierarchy:
  //   h1 → cover title (once per book)
  //   h2 → chapter title (one per chapter)
  //   h3+ → block headings inside chapters (renderHeading in blocks.ts)
  const title = el("h2", {
    class: "chapter-title",
    id: `${chapterAnchorId(chapter)}-title`,
  });
  title.textContent = chapter.businessTitle;
  header.append(title);
  if (chapter.title && chapter.title !== chapter.businessTitle) {
    header.append(el("p", { class: "chapter-subtitle" }, [chapter.title]));
  }
  if (chapter.status !== "complete") {
    header.append(
      el("div", { class: `chapter-status status-${chapter.status}` }, [
        chapter.status === "pending" ? "Not yet written" : "Writing…",
      ]),
    );
  }
  section.append(header);

  const blocks = blocksAfterRedundantHeading(chapter);
  if (blocks.length === 0) {
    section.append(
      el("p", { class: "chapter-empty" }, [
        chapter.status === "pending"
          ? "This chapter has not been narrated yet."
          : "No content.",
      ]),
    );
  } else {
    const body = el("div", { class: "chapter-body" });
    for (const block of blocks) {
      body.append(renderBlock(block, bundle));
    }
    section.append(body);
  }

  return section;
}
