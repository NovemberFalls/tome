/**
 * Chapter-stub emission — flow-step-driven. Deterministic, no LLM, no `node:`.
 *
 * We emit HONEST `pending` chapters: structural facts only, no invented
 * narration and NO invented "why". The SPINE of the book is now the user
 * journey (`FlowStep[]` from `flow.ts`): ONE chapter per flow step, ordered by
 * `step.order`, with `businessTitle` = `step.title`.
 *
 * The opening chapter of the first surface carries one real `code` citation =
 * the first lines of its step's primary graphNodeId file, so the viewer has
 * something concrete to show even before any model runs. Snippet content comes
 * from the read-once `FileMap`.
 *
 * The `groupBySubsystem` / per-directory logic has been removed. Chapter
 * identity is now derived entirely from the flow step, which is LLM-derived
 * (or deterministically one-per-surface as fallback). This is the pivot:
 * the book is ordered by the user journey, not the file tree.
 */

import type { Chapter, Block, Citation } from "@tome/shared";
import type { FileMap } from "./walk.js";
import { OPENING_TITLE } from "./ontology.js";

// ── Types imported from flow.ts (via scan.ts pass-through) ───────────────────

/** The minimal shape of a flow step that chapter building needs. */
export interface FlowStepInput {
  id: string;
  order: number;
  title: string;
  summary?: string;
  surfaceId?: string;
  /** Graph node ids (file relPaths) this step exercises. */
  graphNodeIds?: string[];
}

/** How many lines of the entry-point file to capture in the opening citation. */
const OPENING_SNIPPET_LINES = 8;

export interface ChapterBuildResult {
  chapters: Chapter[];
  citations: Record<string, Citation>;
  /** surfaceId → its chapter ids, in order. */
  surfaceChapterIds: Map<string, string[]>;
  /**
   * chapterId → the source files that chapter covers, in order.
   * The narration stage reuses this so each chapter narrates its REAL source.
   */
  chapterFiles: Map<string, string[]>;
  /** chapterId → its owning surfaceId (for narration facts/entry points). */
  chapterSurface: Map<string, string>;
  /**
   * A map from step order (0-based) → chapterId, used by `assignFlowChapterIds`
   * to wire the flow spine back to the real chapter ids after chapters are built.
   */
  chaptersByOrder: Map<number, string>;
}

export interface ChapterBuildInput {
  steps: FlowStepInput[];
  /** relPath → LOC. */
  loc: Map<string, number>;
  /** relPath → language. */
  fileLanguage: Map<string, string>;
}

/**
 * Build all chapters + citations from the flow steps. Chapter ids are globally
 * unique and ordered: `ch-NN`. `order` is the step's order (0-based). `fileMap`
 * supplies the entry-point snippet content for the first chapter's opening citation.
 */
export function buildChapters(
  input: ChapterBuildInput,
  fileMap: FileMap,
): ChapterBuildResult {
  const chapters: Chapter[] = [];
  const citations: Record<string, Citation> = {};
  const surfaceChapterIds = new Map<string, string[]>();
  const chapterFiles = new Map<string, string[]>();
  const chapterSurface = new Map<string, string>();
  const chaptersByOrder = new Map<number, string>();

  let citationSeq = 0;

  for (const step of input.steps) {
    const chapterId = `ch-${String(step.order).padStart(2, "0")}`;
    const files = step.graphNodeIds ?? [];

    // Wire surface → chapter id list.
    if (step.surfaceId) {
      const arr = surfaceChapterIds.get(step.surfaceId) ?? [];
      arr.push(chapterId);
      surfaceChapterIds.set(step.surfaceId, arr);
      chapterSurface.set(chapterId, step.surfaceId);
    }

    chapterFiles.set(chapterId, files.slice());
    chaptersByOrder.set(step.order, chapterId);

    // Build the chapter stub.
    const chapter = buildStepChapter(
      step,
      chapterId,
      files,
      input.fileLanguage,
      input.loc,
      () => `c${++citationSeq}`,
      citations,
      fileMap,
      // Only the first chapter (order 0) gets the opening code citation.
      step.order === 0,
    );

    chapters.push(chapter);
  }

  return {
    chapters,
    citations,
    surfaceChapterIds,
    chapterFiles,
    chapterSurface,
    chaptersByOrder,
  };
}

// ── Chapter factory ───────────────────────────────────────────────────────────

function buildStepChapter(
  step: FlowStepInput,
  chapterId: string,
  files: string[],
  fileLanguage: Map<string, string>,
  loc: Map<string, number>,
  nextCitationId: () => string,
  citations: Record<string, Citation>,
  fileMap: FileMap,
  includeOpeningCitation: boolean,
): Chapter {
  // The business title is the step's user-facing title. For order=0 we
  // additionally set `businessTitle` to the canonical "Opening for Business"
  // so existing tests and the viewer's landmark lookup still work.
  const businessTitle = step.order === 0 ? OPENING_TITLE : step.title;

  const fileCount = files.length;
  const totalLoc = sumLoc(files, loc);
  const lang = dominant(files, fileLanguage) ?? "unknown";

  const locationDesc = fileCount > 0 ? `${fileCount} file${fileCount === 1 ? "" : "s"}, ~${totalLoc} lines, ${lang}` : "no files assigned yet";

  const summaryLine = step.summary
    ? step.summary
    : `Step ${step.order + 1}: ${step.title}.`;

  const blocks: Block[] = [
    headingBlock(chapterId, 0, businessTitle),
    proseBlock(
      chapterId,
      1,
      `**${step.title}** — ${summaryLine} ${locationDesc}. Structural scan complete; narration pending.`,
    ),
    notePending(chapterId, 2),
  ];

  const citationIds: string[] = [];

  // Opening code citation: first file in the step's graphNodeIds (or the first
  // entry-point file). Only for the first step (order=0) and only if we have
  // a readable file. This gives the viewer something concrete before narration.
  if (includeOpeningCitation && files.length > 0) {
    const firstFile = files[0]!;
    const cit = makeCitation(firstFile, fileLanguage.get(firstFile), fileMap);
    if (cit) {
      const cid = nextCitationId();
      citations[cid] = cit;
      citationIds.push(cid);
      blocks.push(codeBlock(chapterId, 3, cid, cit));
    }
  }

  return {
    id: chapterId,
    surfaceId: step.surfaceId,
    order: step.order,
    title: step.title,
    businessTitle,
    status: "pending",
    blocks,
    citationIds: citationIds.length ? citationIds : undefined,
  };
}

// ── Block factories ──────────────────────────────────────────────────────────

function headingBlock(chapterId: string, n: number, text: string): Block {
  return { id: blockId(chapterId, n), type: "heading", level: "exec", text, depth: 1 };
}

function proseBlock(chapterId: string, n: number, markdown: string): Block {
  return { id: blockId(chapterId, n), type: "prose", level: "exec", markdown };
}

function notePending(chapterId: string, n: number): Block {
  return {
    id: blockId(chapterId, n),
    type: "callout",
    level: "exec",
    kind: "note",
    title: "Narration pending",
    markdown: "Run Tome with a model to write this chapter.",
  };
}

function codeBlock(
  chapterId: string,
  n: number,
  citationId: string,
  cit: Citation,
): Block {
  return {
    id: blockId(chapterId, n),
    type: "code",
    level: "deep",
    citationId,
    language: cit.language,
    code: cit.snippet,
    caption: `First ${OPENING_SNIPPET_LINES} lines of the entry point (${cit.file}).`,
  };
}

function blockId(chapterId: string, n: number): string {
  return `${chapterId}/b${String(n).padStart(2, "0")}`;
}

// ── Citation builder ───────────────────────────────────────────────────────────

/**
 * Build a real citation from the first lines of a file (content from the
 * FileMap). Returns null if the file isn't in the map or is empty.
 */
function makeCitation(
  relPath: string,
  language: string | undefined,
  fileMap: FileMap,
): Citation | null {
  const entry = fileMap.get(relPath);
  if (!entry) return null;
  const text = entry.content;
  const lines = text.split(/\r?\n/);
  const slice = lines.slice(0, OPENING_SNIPPET_LINES);
  // Trim a trailing empty line introduced by a final newline.
  if (slice.length && slice[slice.length - 1] === "") slice.pop();
  if (slice.length === 0) return null;

  return {
    file: relPath,
    startLine: 1,
    endLine: slice.length,
    symbol: null,
    language: language ?? "text",
    snippetStartLine: 1,
    snippet: slice.join("\n"),
    commit: null,
  };
}

// ── Small helpers ──────────────────────────────────────────────────────────────

function sumLoc(files: string[], loc: Map<string, number>): number {
  let total = 0;
  for (const rel of files) total += loc.get(rel) ?? 0;
  return total;
}

function dominant(
  files: string[],
  fileLanguage: Map<string, string>,
): string | undefined {
  const counts = new Map<string, number>();
  for (const rel of files) {
    const lang = fileLanguage.get(rel);
    if (!lang) continue;
    counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestN = 0;
  for (const [lang, n] of counts) {
    if (n > bestN) {
      best = lang;
      bestN = n;
    }
  }
  return best;
}
