/**
 * Markdown vault emitter. Deterministic, no `node:` imports (browser-safe).
 *
 * Projects a `.tome` bundle into an Obsidian-compatible folder of `.md` files.
 * No model calls — this is a pure, deterministic transform of data already in
 * the bundle. Identical input → byte-identical output.
 *
 * Exports:
 *   `VaultFile`         — { path: string (relative, posix); content: string }
 *   `bundleToMarkdown`  — TomeBundle → VaultFile[]
 *
 * Files produced:
 *   index.md                     — home/MOC, one per book
 *   chapters/<NN>-<slug>.md      — one per chapter, ordered by chapter.order
 *   Glossary.md                  — only when bundle.glossary?.length > 0
 */

import type {
  TomeBundle,
  Chapter,
  Block,
  CalloutKind,
  Citation,
} from "@tome/shared";

// ── Public surface ─────────────────────────────────────────────────────────────

/** A file to write into the vault. `path` is relative, posix-style. */
export interface VaultFile {
  path: string;
  content: string;
}

/**
 * Project a `TomeBundle` into an array of `VaultFile`s representing an
 * Obsidian-compatible Markdown vault.
 *
 * - Deterministic: identical input → byte-identical output.
 * - No `node:*` dependencies — safe to call in a browser context.
 * - ALL blocks are emitted regardless of `level` — altitude filtering is a
 *   viewer-only feature. The vault is the complete read.
 */
export function bundleToMarkdown(bundle: TomeBundle): VaultFile[] {
  const files: VaultFile[] = [];

  // Sort chapters by order once; reuse throughout.
  const chapters = bundle.book.chapters.slice().sort((a, b) => a.order - b.order);

  // Build a map from chapterId → output filename basename (without extension).
  // Used for [[wikilinks]] in index.md.
  const chapterFilenameMap = buildChapterFilenameMap(chapters);

  // Build a map from surfaceId → surface name for frontmatter.
  const surfaceNameMap = new Map(bundle.surfaces.map((s) => [s.id, s.name]));

  files.push(renderIndex(bundle, chapters, chapterFilenameMap));

  for (const chapter of chapters) {
    files.push(renderChapter(chapter, bundle.citations, surfaceNameMap));
  }

  if (bundle.glossary && bundle.glossary.length > 0) {
    files.push(renderGlossary(bundle.glossary));
  }

  return files;
}

// ── Slug helpers ──────────────────────────────────────────────────────────────

/**
 * Convert a chapter businessTitle to a stable URL/filename slug.
 * Mirrors the viewer's `chapterSlug` in router.ts (intentionally duplicated —
 * do NOT import from the viewer).
 *
 * Rules:
 *   - Lowercase
 *   - Replace runs of non-[a-z0-9] with a single hyphen
 *   - Strip leading/trailing hyphens
 */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Build the chapter output filename (without extension) for a chapter.
 * Format: `<NN>-<slug>` where NN is zero-padded to at least 2 digits.
 */
function chapterFilename(chapter: Chapter): string {
  const nn = String(chapter.order).padStart(2, "0");
  const slug = slugify(chapter.businessTitle);
  return `${nn}-${slug}`;
}

/** Build a map from chapterId → filename basename (no extension, no dir). */
function buildChapterFilenameMap(chapters: Chapter[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const ch of chapters) {
    map.set(ch.id, chapterFilename(ch));
  }
  return map;
}

// ── Citation marker rewriting ─────────────────────────────────────────────────

/**
 * Rewrite `[label](tome:cite/<id>)` markers in prose/table markdown to
 * Markdown footnote references: `label[^<id>]`.
 *
 * Returns the rewritten text and the ordered list of citation ids encountered
 * (first-seen order, deduplicated).
 */
function rewriteCiteMarkers(
  markdown: string,
): { text: string; citationIds: string[] } {
  const seen: string[] = [];
  const seenSet = new Set<string>();

  const text = markdown.replace(
    /\[([^\]]*)\]\(tome:cite\/([^)]+)\)/g,
    (_match, label: string, id: string) => {
      if (!seenSet.has(id)) {
        seenSet.add(id);
        seen.push(id);
      }
      return `${label}[^${id}]`;
    },
  );

  return { text, citationIds: seen };
}

/** Render the footnote block for a set of citation ids. */
function renderFootnotes(
  citationIds: string[],
  citations: Record<string, Citation>,
): string {
  if (citationIds.length === 0) return "";
  const lines: string[] = ["\n---\n"];
  for (const id of citationIds) {
    const cit = citations[id];
    if (cit) {
      lines.push(`[^${id}]: \`${cit.file}:${cit.startLine}-${cit.endLine}\``);
    } else {
      lines.push(`[^${id}]: (citation unavailable)`);
    }
  }
  return lines.join("\n");
}

// ── Block rendering ───────────────────────────────────────────────────────────

/** Map CalloutKind → Obsidian callout type string. */
const CALLOUT_TYPE: Record<CalloutKind, string> = {
  note: "note",
  why: "question",
  warning: "warning",
  tip: "tip",
  cite: "quote",
};

/**
 * Render a single block to Markdown text.
 * Returns the rendered string and any citation ids encountered in prose/table.
 */
function renderBlock(
  block: Block,
  citations: Record<string, Citation>,
): { rendered: string; citationIds: string[] } {
  const foundCitationIds: string[] = [];

  switch (block.type) {
    case "heading": {
      const depth = block.depth ?? 2;
      const hashes = "#".repeat(Math.max(1, depth));
      return {
        rendered: `${hashes} ${block.text ?? ""}`,
        citationIds: [],
      };
    }

    case "prose":
    case "table": {
      const raw = block.markdown ?? "";
      const { text, citationIds } = rewriteCiteMarkers(raw);
      return { rendered: text, citationIds };
    }

    case "mermaid": {
      const diagram = block.diagram ?? "";
      return {
        rendered: "```mermaid\n" + diagram + "\n```",
        citationIds: [],
      };
    }

    case "callout": {
      const kind = block.kind ?? "note";
      const type = CALLOUT_TYPE[kind] ?? "note";
      const titleText = block.title ?? kind.charAt(0).toUpperCase() + kind.slice(1);
      const firstLine = `> [!${type}] ${titleText}`;

      const rawMarkdown = block.markdown ?? "";
      const { text: markdownText, citationIds } = rewriteCiteMarkers(rawMarkdown);
      foundCitationIds.push(...citationIds);

      const bodyLines = markdownText.split("\n").map((l) => `> ${l}`);
      const parts = [firstLine, ...bodyLines];

      if (block.provenance?.ref) {
        parts.push(`> — ${block.provenance.type}: ${block.provenance.ref}`);
      }

      return { rendered: parts.join("\n"), citationIds: foundCitationIds };
    }

    case "code": {
      const lang = block.language ?? "";
      const lines: string[] = [];

      if (block.caption) {
        lines.push(`*${block.caption}*`);
        lines.push("");
      }

      // Resolve code body: prefer block.code, then citation snippet.
      let body: string | undefined;
      let resolvedCit: Citation | undefined;

      if (block.code) {
        body = block.code;
      } else if (block.citationId) {
        const cit = citations[block.citationId];
        if (cit) {
          body = cit.snippet;
          resolvedCit = cit;
        }
      }

      if (body === undefined) {
        // No body to render — skip the block entirely.
        return { rendered: "", citationIds: [] };
      }

      lines.push("```" + lang);
      lines.push(body);
      lines.push("```");

      if (resolvedCit) {
        lines.push("");
        lines.push(
          `*${resolvedCit.file}:${resolvedCit.startLine}-${resolvedCit.endLine}*`,
        );
      }

      return { rendered: lines.join("\n"), citationIds: [] };
    }

    default:
      return { rendered: "", citationIds: [] };
  }
}

// ── File renderers ────────────────────────────────────────────────────────────

/** Render `index.md` — the home/MOC file. */
function renderIndex(
  bundle: TomeBundle,
  chapters: Chapter[],
  chapterFilenameMap: Map<string, string>,
): VaultFile {
  const lines: string[] = [];

  lines.push(`# ${bundle.book.cover.title}`);
  lines.push("");

  if (bundle.book.cover.blurb) {
    lines.push(bundle.book.cover.blurb);
    lines.push("");
  }

  if (bundle.project.summary) {
    lines.push(bundle.project.summary);
    lines.push("");
  }

  // Journey section
  lines.push("## The journey");
  lines.push("");

  if (bundle.flow && bundle.flow.length > 0) {
    // Sort flow steps by order.
    const sortedFlow = bundle.flow.slice().sort((a, b) => a.order - b.order);
    for (const step of sortedFlow) {
      const filename = chapterFilenameMap.get(step.chapterId) ?? step.chapterId;
      const linkText = step.title;
      const summaryPart = step.summary ? ` — ${step.summary}` : "";
      lines.push(`1. [[${filename}|${linkText}]]${summaryPart}`);
    }
  } else {
    // Fallback: list chapters by order
    for (const ch of chapters) {
      const filename = chapterFilenameMap.get(ch.id) ?? ch.id;
      lines.push(`1. [[${filename}|${ch.businessTitle}]]`);
    }
  }

  lines.push("");

  // Footer
  const { model, source } = bundle;
  const modelStr =
    model.provider && model.name
      ? `${model.provider}/${model.name} (${model.qualityTier})`
      : null;
  const sourceStr = source.ref ? source.ref : null;

  const footerParts: string[] = [];
  if (modelStr) footerParts.push(`model ${modelStr}`);
  if (sourceStr) footerParts.push(`source ${sourceStr}`);

  if (footerParts.length > 0) {
    lines.push(`> Generated by Tome — ${footerParts.join(", ")}`);
  } else {
    lines.push(`> Generated by Tome`);
  }

  return { path: "index.md", content: lines.join("\n") + "\n" };
}

/** Render a single chapter file. */
function renderChapter(
  chapter: Chapter,
  citations: Record<string, Citation>,
  surfaceNameMap: Map<string, string>,
): VaultFile {
  const filename = chapterFilename(chapter);
  const path = `chapters/${filename}.md`;

  const lines: string[] = [];

  // YAML frontmatter
  lines.push("---");
  lines.push(`title: "${chapter.businessTitle.replace(/"/g, '\\"')}"`);
  lines.push(`chapter: ${chapter.order}`);
  if (chapter.surfaceId) {
    const surfaceName = surfaceNameMap.get(chapter.surfaceId);
    if (surfaceName) {
      lines.push(`surface: "${surfaceName.replace(/"/g, '\\"')}"`);
    }
  }
  lines.push("---");
  lines.push("");

  // Collect all citation ids used by prose/table/callout across this chapter.
  // We track in first-seen order across all blocks.
  const chapterCitationIds: string[] = [];
  const chapterCitationIdSet = new Set<string>();

  const blockParts: string[] = [];

  for (const block of chapter.blocks) {
    const { rendered, citationIds } = renderBlock(block, citations);
    if (rendered === "") continue;
    blockParts.push(rendered);
    for (const id of citationIds) {
      if (!chapterCitationIdSet.has(id)) {
        chapterCitationIdSet.add(id);
        chapterCitationIds.push(id);
      }
    }
  }

  lines.push(blockParts.join("\n\n"));

  // Footnotes
  if (chapterCitationIds.length > 0) {
    lines.push(renderFootnotes(chapterCitationIds, citations));
  }

  return { path, content: lines.join("\n") + "\n" };
}

/** Render `Glossary.md` (only called when glossary is non-empty). */
function renderGlossary(
  glossary: NonNullable<TomeBundle["glossary"]>,
): VaultFile {
  const lines: string[] = [];
  lines.push("# Glossary");
  lines.push("");

  for (const entry of glossary) {
    const header = entry.businessTerm
      ? `**${entry.term}** (${entry.businessTerm})`
      : `**${entry.term}**`;
    lines.push(header);
    lines.push(`: ${entry.definition}`);
    lines.push("");
  }

  return { path: "Glossary.md", content: lines.join("\n") + "\n" };
}
