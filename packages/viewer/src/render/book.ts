/**
 * book.ts — cover, per-book chapter-list helper, and the full reading column.
 *
 * Tier-2C contract:
 *  - renderCover(bundle)                     → HTMLElement  (unchanged)
 *  - renderChapterList(bundle, ol)           → void  (fills a <ol class="book-toc toc">)
 *  - renderBookColumn(mount, bundle)         → void  (cover → #flow → chapters)
 *
 * renderToc and renderChapterOutline are intentionally removed — the old separate
 * #toc nav and the right-panel outline are gone in Tier 1. Tier 2D must drop
 * their imports/calls from main.ts.
 *
 * Chapters are ordered by `chapter.order`. Each chapter row shows the business
 * title; the technical title appears as a secondary span only when it differs.
 * Pending/generating chapters carry a status badge. Degrades gracefully if
 * optional sections are absent.
 */
import type { Chapter, TomeBundle } from "@tome/shared";
import { clear, el } from "../dom.js";
import { renderChapter, chapterAnchorId } from "./chapter.js";
import { renderFlowSpine } from "../flowView.js";

function orderedChapters(bundle: TomeBundle): Chapter[] {
  return [...bundle.book.chapters].sort((a, b) => a.order - b.order);
}

/** Render the cover panel (title / blurb / honesty stamps). */
export function renderCover(bundle: TomeBundle): HTMLElement {
  const cover = el("section", { class: "cover", id: "cover" });
  cover.append(el("div", { class: "cover-kicker" }, [bundle.project.name]));
  const h = el("h1", { class: "cover-title" });
  h.textContent = bundle.book.cover.title;
  cover.append(h);
  if (bundle.book.cover.blurb) {
    cover.append(el("p", { class: "cover-blurb" }, [bundle.book.cover.blurb]));
  }
  if (bundle.project.summary) {
    cover.append(el("p", { class: "cover-summary" }, [bundle.project.summary]));
  }

  // Honesty stamps: model + quality tier + source.
  const stamps = el("div", { class: "cover-stamps" });
  stamps.append(
    el("span", { class: `stamp tier-${bundle.model.qualityTier}` }, [
      `${bundle.model.name} · ${bundle.model.qualityTier}`,
    ]),
  );
  const srcRef = bundle.source.ref;
  stamps.append(
    el("span", { class: "stamp" }, [
      `${bundle.source.type}: ${srcRef}${bundle.source.dirty ? " (dirty)" : ""}`,
    ]),
  );
  if (bundle.project.languages && bundle.project.languages.length > 0) {
    stamps.append(
      el("span", { class: "stamp" }, [bundle.project.languages.join(" · ")]),
    );
  }
  cover.append(stamps);
  return cover;
}

/**
 * Fill a given `<ol class="book-toc toc">` with the chapter list for a book.
 *
 * First row: the flow home link (the customer-journey spine).
 * Subsequent rows: one `<li class="toc-item" data-chapter="<id>">` per chapter,
 * ordered by `chapter.order`. Business title is primary; technical title appears
 * as a secondary `.toc-technical` span only when it differs. Pending/generating
 * chapters get a `.toc-badge badge-<status>` span.
 *
 * Called by library.ts when building the active book's tree node TOC.
 */
export function renderChapterList(bundle: TomeBundle, ol: HTMLElement): void {
  clear(ol);

  const homeLi = el("li", { class: "toc-item toc-home" });
  homeLi.append(
    el("a", { href: "#flow", class: "toc-link" }, ["The journey (home)"]),
  );
  ol.append(homeLi);

  for (const ch of orderedChapters(bundle)) {
    const li = el("li", { class: "toc-item", "data-chapter": ch.id });
    const a = el("a", { href: `#${chapterAnchorId(ch)}`, class: "toc-link" });
    a.append(el("span", { class: "toc-business" }, [ch.businessTitle]));
    if (ch.title && ch.title !== ch.businessTitle) {
      a.append(el("span", { class: "toc-technical" }, [ch.title]));
    }
    if (ch.status !== "complete") {
      // Show a visually distinct badge so pending/failed chapters are impossible
      // to miss. The badge class carries the status for CSS colour-coding; the
      // label text is uppercase for scan-ability. "pending" (not yet narrated) and
      // "generating" (mid-run) each have their own class and label.
      const label = ch.status === "pending" ? "PENDING" : ch.status.toUpperCase();
      a.append(
        el("span", { class: `toc-badge badge-${ch.status}` }, [label]),
      );
    }
    li.append(a);
    ol.append(li);
  }
}

/**
 * Render the full reading flow into `mount` (#book):
 *   1. Cover section
 *   2. `<section id="flow" class="flow-view">` — customer journey spine rendered inside it
 *   3. Every chapter in order
 *
 * This is the SOLE entry point main.ts calls for reading content. The flow spine
 * is wired here (not called separately by main.ts) so the `#flow` anchor used by
 * `.toc-home` is always present in the reading flow.
 */
export function renderBookColumn(mount: HTMLElement, bundle: TomeBundle): void {
  clear(mount);

  // 1. Cover.
  mount.append(renderCover(bundle));

  // 2. Flow spine as an in-flow home page (the `#flow` anchor is the target of
  //    `.toc-home` links and the deep-link hash).
  const flowSection = el("section", { id: "flow", class: "flow-view" });
  mount.append(flowSection);
  renderFlowSpine(flowSection, bundle);

  // 3. Chapters in order.
  for (const ch of orderedChapters(bundle)) {
    mount.append(renderChapter(ch, bundle));
  }
}
