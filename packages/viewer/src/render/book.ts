/**
 * book.ts — the cover, the chapter-nav TOC, and the chapter column.
 *
 * Chapters are ordered by `chapter.order`. The TOC shows the business title with
 * the technical title as a subtitle; links are real `<a href="#…">` for
 * keyboard nav. Degrades gracefully if optional sections are absent.
 */
import type { Chapter, TomeBundle } from "@tome/shared";
import { clear, el } from "../dom.js";
import { renderChapter, chapterAnchorId } from "./chapter.js";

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

/** Render the TOC into an existing nav mount. */
export function renderToc(mount: HTMLElement, bundle: TomeBundle): void {
  clear(mount);
  mount.append(el("div", { class: "toc-title" }, ["Contents"]));
  const list = el("ol", { class: "toc-list" });

  const homeLi = el("li", { class: "toc-item toc-home" });
  homeLi.append(
    el("a", { href: "#floorplan", class: "toc-link" }, ["Floor plan (home)"]),
  );
  list.append(homeLi);

  for (const ch of orderedChapters(bundle)) {
    const li = el("li", { class: "toc-item", "data-chapter": ch.id });
    const a = el("a", { href: `#${chapterAnchorId(ch)}`, class: "toc-link" });
    a.append(el("span", { class: "toc-business" }, [ch.businessTitle]));
    if (ch.title && ch.title !== ch.businessTitle) {
      a.append(el("span", { class: "toc-technical" }, [ch.title]));
    }
    if (ch.status !== "complete") {
      a.append(el("span", { class: `toc-badge badge-${ch.status}` }, [ch.status]));
    }
    li.append(a);
    list.append(li);
  }
  mount.append(list);
}

/**
 * Render the side-panel "In this chapter" outline: a lightweight book overview
 * (every chapter's business title, in order) that lives in the sticky side
 * panel. Each row links to its chapter anchor and carries `data-chapter` so the
 * scroll-spy in layout.ts can mark the active row as the reader scrolls. Kept
 * deliberately compact — it's a quick-jump map, not a second TOC.
 */
export function renderChapterOutline(mount: HTMLElement, bundle: TomeBundle): void {
  clear(mount);
  const list = el("ol", { class: "panel-outline-list" });
  const chapters = orderedChapters(bundle);
  if (chapters.length === 0) {
    mount.append(
      el("p", { class: "panel-outline-empty" }, ["No chapters yet."]),
    );
    return;
  }
  chapters.forEach((ch, i) => {
    const li = el("li", { class: "panel-outline-item", "data-chapter": ch.id });
    const a = el("a", { href: `#${chapterAnchorId(ch)}`, class: "panel-outline-link" });
    a.append(el("span", { class: "panel-outline-num" }, [String(i + 1).padStart(2, "0")]));
    a.append(el("span", { class: "panel-outline-label" }, [ch.businessTitle]));
    li.append(a);
    list.append(li);
  });
  mount.append(list);
}

/** Render the chapter column (cover + every chapter) into a mount. */
export function renderBookColumn(mount: HTMLElement, bundle: TomeBundle): void {
  clear(mount);
  mount.append(renderCover(bundle));
  for (const ch of orderedChapters(bundle)) {
    mount.append(renderChapter(ch, bundle));
  }
}
