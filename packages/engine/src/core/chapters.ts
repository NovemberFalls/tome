/**
 * Chapter-stub emission. Deterministic, no LLM, no `node:`.
 *
 * We emit HONEST `pending` chapters: structural facts only, no invented
 * narration and NO invented "why". Each surface gets an opening chapter plus
 * one chapter per major subsystem (grouped by top-level dir under the surface).
 *
 * The opening chapter carries one real `code` citation = the first lines of the
 * surface's entry-point file, so the viewer has something concrete to show even
 * before any model runs. Snippet content comes from the read-once `FileMap`.
 *
 * Empty/trivial subsystems are DROPPED here, at the source. A subsystem chapter
 * has nothing to narrate when it holds no recognised source file or sums to zero
 * lines of code — e.g. a `.wrangler` dir of build-state blobs, or a folder of
 * only gitignored/binary files. We skip those before they are added to the book,
 * so they never reach the surface's `chapterIds`, the business map, or the outline
 * (all of which are derived from the maps this function returns). The opening
 * chapter — the surface's front door / entry point — is NEVER dropped, however
 * small, and `order` is assigned contiguously over the chapters we keep.
 */

import type { Chapter, Block, Citation } from "@tome/shared";
import type { DetectedSurface } from "./entrypoints.js";
import type { FileMap } from "./walk.js";
import { businessTitleForDir, OPENING_TITLE } from "./ontology.js";

/** How many lines of the entry-point file to capture in the opening citation. */
const OPENING_SNIPPET_LINES = 8;

export interface ChapterBuildResult {
  chapters: Chapter[];
  citations: Record<string, Citation>;
  /** surfaceId → its chapter ids, in order. */
  surfaceChapterIds: Map<string, string[]>;
  /** surfaceId → its opening chapter id (for the floor map). */
  openingChapterId: Map<string, string>;
  /** surfaceId → ordered list of { dir, chapterId } subsystem chapters. */
  subsystemChapters: Map<string, { dir: string; chapterId: string }[]>;
  /**
   * chapterId → the surface-relative source files that chapter covers, in order.
   * The narration stage reuses this so each chapter narrates its REAL source.
   * The opening chapter covers its surface's entry-point file(s).
   */
  chapterFiles: Map<string, string[]>;
  /** chapterId → its owning surfaceId (for narration facts/entry points). */
  chapterSurface: Map<string, string>;
}

export interface SurfaceChapterInput {
  surface: DetectedSurface;
  /** relPath → LOC for the surface's files. */
  loc: Map<string, number>;
  /** relPath → language. */
  fileLanguage: Map<string, string>;
}

/**
 * Build all chapters + citations across surfaces. Chapter ids are globally
 * unique and ordered: `ch-NN`. `order` is the global running index. `fileMap`
 * supplies the entry-point snippet content for opening-chapter citations.
 */
export function buildChapters(
  inputs: SurfaceChapterInput[],
  fileMap: FileMap,
): ChapterBuildResult {
  const chapters: Chapter[] = [];
  const citations: Record<string, Citation> = {};
  const surfaceChapterIds = new Map<string, string[]>();
  const openingChapterId = new Map<string, string>();
  const subsystemChapters = new Map<string, { dir: string; chapterId: string }[]>();
  const chapterFiles = new Map<string, string[]>();
  const chapterSurface = new Map<string, string>();

  let order = 0;
  let citationSeq = 0;
  const nextChapterId = () => `ch-${String(order).padStart(2, "0")}`;

  for (const { surface, loc, fileLanguage } of inputs) {
    const ids: string[] = [];
    const subsystems: { dir: string; chapterId: string }[] = [];

    // ── Opening chapter ──────────────────────────────────────────────────
    const openingId = nextChapterId();
    const opening = buildOpeningChapter(
      surface,
      openingId,
      order,
      loc,
      fileLanguage,
      () => `c${++citationSeq}`,
      citations,
      fileMap,
    );
    chapters.push(opening);
    ids.push(openingId);
    openingChapterId.set(surface.id, openingId);
    chapterSurface.set(openingId, surface.id);
    // The opening chapter narrates the surface's entry-point file(s); fall back
    // to the first few surface files when no entry point was detected.
    const entryFiles = surface.entryPoints.map((e) => e.file).filter(Boolean);
    chapterFiles.set(
      openingId,
      entryFiles.length > 0 ? entryFiles : surface.files.slice(0, 1),
    );
    order++;

    // ── One chapter per major subsystem (top-level dir under the surface) ─
    // Drop trivially-empty subsystems (no source / 0 LOC) BEFORE they get an id
    // or an `order`, so the kept chapters renumber contiguously and nothing
    // downstream (surface.chapterIds, the map, the outline) can reference them.
    const groups = groupBySubsystem(surface);
    for (const group of groups) {
      if (isEmptySubsystem(group, loc)) continue;
      const id = nextChapterId();
      chapters.push(
        buildSubsystemChapter(surface, group, id, order, loc, fileLanguage),
      );
      ids.push(id);
      subsystems.push({ dir: group.dir, chapterId: id });
      chapterSurface.set(id, surface.id);
      chapterFiles.set(id, group.files.slice());
      order++;
    }

    surfaceChapterIds.set(surface.id, ids);
    subsystemChapters.set(surface.id, subsystems);
  }

  return {
    chapters,
    citations,
    surfaceChapterIds,
    openingChapterId,
    subsystemChapters,
    chapterFiles,
    chapterSurface,
  };
}

interface Subsystem {
  /** Top-level dir under the surface ("" = files at the surface root). */
  dir: string;
  files: string[];
}

/** Group a surface's files by their first path segment below the surface dir. */
function groupBySubsystem(surface: DetectedSurface): Subsystem[] {
  const groups = new Map<string, string[]>();
  const prefix = surface.dir === "" ? "" : surface.dir + "/";

  for (const rel of surface.files) {
    const sub = rel.startsWith(prefix) ? rel.slice(prefix.length) : rel;
    const slash = sub.indexOf("/");
    const top = slash === -1 ? "" : sub.slice(0, slash);
    const key = top; // "" = files directly in the surface root
    const arr = groups.get(key) ?? [];
    arr.push(rel);
    groups.set(key, arr);
  }

  // Skip the "" (root-level loose files) group as a standalone subsystem unless
  // it's the only thing — the opening chapter already covers the surface root.
  const named = [...groups.entries()].filter(([dir]) => dir !== "");
  const result: Subsystem[] = named.map(([dir, files]) => ({ dir, files }));

  if (result.length === 0) {
    // Flat surface with no subdirs: make one subsystem from the root files.
    const rootFiles = groups.get("") ?? [];
    if (rootFiles.length > 0) result.push({ dir: ".", files: rootFiles });
  }

  // Deterministic order, and cap noise from non-code grouping dirs first by
  // file count desc then name asc.
  result.sort((a, b) => b.files.length - a.files.length || a.dir.localeCompare(b.dir));
  return result;
}

function buildOpeningChapter(
  surface: DetectedSurface,
  chapterId: string,
  order: number,
  loc: Map<string, number>,
  fileLanguage: Map<string, string>,
  nextCitationId: () => string,
  citations: Record<string, Citation>,
  fileMap: FileMap,
): Chapter {
  const fileCount = surface.files.length;
  const totalLoc = sumLoc(surface.files, loc);
  const lang = surface.language ?? "unknown";
  const where = surface.dir === "" ? "the project root" : `\`${surface.dir}/\``;

  const blocks: Block[] = [
    headingBlock(chapterId, 0, OPENING_TITLE),
    proseBlock(
      chapterId,
      1,
      `This branch (**${surface.name}**) opens from ${where} — ` +
        `${fileCount} source file${fileCount === 1 ? "" : "s"}, ~${totalLoc} lines, ` +
        `primary language ${lang}. Structural scan complete; narration pending.`,
    ),
    notePending(chapterId, 2),
  ];

  const citationIds: string[] = [];

  // Opening chapter gets a real code citation from the entry-point file.
  const entry = surface.entryPoints[0]?.file;
  if (entry) {
    const cit = makeCitation(entry, fileLanguage.get(entry), fileMap);
    if (cit) {
      const cid = nextCitationId();
      citations[cid] = cit;
      citationIds.push(cid);
      blocks.push(codeBlock(chapterId, 3, cid, cit));
    }
  }

  return {
    id: chapterId,
    surfaceId: surface.id,
    order,
    title: `${surface.name}: opening & bootstrap`,
    businessTitle: OPENING_TITLE,
    status: "pending",
    blocks,
    citationIds: citationIds.length ? citationIds : undefined,
  };
}

function buildSubsystemChapter(
  surface: DetectedSurface,
  group: Subsystem,
  chapterId: string,
  order: number,
  loc: Map<string, number>,
  fileLanguage: Map<string, string>,
): Chapter {
  const dirName = group.dir === "." ? surface.name : group.dir;
  const businessTitle = businessTitleForDir(dirName);
  const fileCount = group.files.length;
  const totalLoc = sumLoc(group.files, loc);
  const lang = dominant(group.files, fileLanguage) ?? surface.language ?? "unknown";
  const where =
    group.dir === "."
      ? surface.dir === ""
        ? "the project root"
        : `\`${surface.dir}/\``
      : `\`${joinRel(surface.dir, group.dir)}/\``;

  const blocks: Block[] = [
    headingBlock(chapterId, 0, businessTitle),
    proseBlock(
      chapterId,
      1,
      `This department lives in ${where} — ` +
        `${fileCount} file${fileCount === 1 ? "" : "s"}, ~${totalLoc} lines, ` +
        `primary language ${lang}. Structural scan complete; narration pending.`,
    ),
    notePending(chapterId, 2),
  ];

  return {
    id: chapterId,
    surfaceId: surface.id,
    order,
    title: group.dir === "." ? `${surface.name}: ${dirName}` : `${dirName}`,
    businessTitle,
    status: "pending",
    blocks,
  };
}

// ── Block factories ──────────────────────────────────────────────────────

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

// ── Citation builder ───────────────────────────────────────────────────────

/**
 * Build a real citation from the first lines of a file (content from the
 * FileMap). Returns null if the file isn't in the map or is empty.
 * `startLine`/`endLine` and `snippetStartLine` are real.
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

// ── Small helpers ──────────────────────────────────────────────────────────

function sumLoc(files: string[], loc: Map<string, number>): number {
  let total = 0;
  for (const rel of files) total += loc.get(rel) ?? 0;
  return total;
}

/**
 * Is this subsystem trivially empty — nothing a model could honestly narrate?
 *
 * The `loc` map is keyed ONLY by recognised source files (a file gets a LOC
 * entry iff the language pass assigned it a language), so `loc.has(rel)` is the
 * exact "this is a narratable source file" test. We drop a subsystem when it has
 * **fewer than one** such source file OR sums to **zero** lines of code. That
 * catches the `.wrangler`-style noise dirs (build-state blobs, gitignored or
 * binary files, loose non-code) while keeping anything carrying real code, no
 * matter how small. Opening chapters are filtered by the caller, never here.
 */
function isEmptySubsystem(group: Subsystem, loc: Map<string, number>): boolean {
  let sourceFileCount = 0;
  for (const rel of group.files) if (loc.has(rel)) sourceFileCount++;
  if (sourceFileCount < 1) return true;
  return sumLoc(group.files, loc) === 0;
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

function joinRel(dir: string, sub: string): string {
  if (dir === "") return sub;
  return `${dir}/${sub}`;
}
