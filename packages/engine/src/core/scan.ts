/**
 * Tome engine core — the deterministic structural scan, platform-agnostic.
 *
 * `scanWithPlatform(platform, opts)` runs every structural pass (NO LLM — unless
 * a narrator is supplied) over a `Platform` adapter (Node or browser) and returns
 * a schema-valid `TomeBundle`: a book of HONEST `pending` chapter stubs plus the
 * flow spine, dependency graph, and manifests. NO `node:` imports — file access
 * is via `platform.fs`, and every analysis pass consumes the read-once `FileMap`
 * rather than the fs.
 *
 * Pipeline:
 *   walk(→ fileMap) → languages → loc → imports(classify) → surfaces →
 *   manifests → graph → flow(fallback or LLM) → chapters(from flow) →
 *   [narrate] → assemble(+validate)
 *
 * The home view is `bundle.flow` (the user-journey spine).
 */

import type {
  TomeBundle,
  Manifest,
  Surface,
  SourceStamp,
  ProjectInfo,
  Chapter,
  Block,
  Citation,
  ModelStamp,
  FlowStep,
} from "@tome/shared";

import type { Platform } from "../platform/types.js";
import { walk, type FileMap, type WalkedFile } from "./walk.js";
import { summarizeLanguages, countLines } from "./languages.js";
import {
  HeuristicParser,
  classifyImport,
  type ClassifiedImport,
  type ImportParser,
} from "./imports.js";
import {
  detectSurfaces,
  toSurface,
  type DetectedSurface,
} from "./entrypoints.js";
import {
  parsePackageJson,
  reconstructManifest,
  bareOccurrences,
  packageJsonRel,
  type BareImportOccurrence,
} from "./manifest.js";
import { buildGraph, type FileImports } from "./graph.js";
import { discoverFlow, assignFlowChapterIds } from "./flow.js";
import { buildChapters, type ChapterBuildResult } from "./chapters.js";
import { assembleBundle } from "./bundle.js";
import {
  narrateChapter,
  qualityTierFor,
  NarrationError,
  type ModelClient,
  type ChapterContext,
  type ChapterFile,
  type ModelUsage,
} from "./narrate.js";

/**
 * Optional narration stage. When present, each `pending` chapter is narrated by
 * the injected `ModelClient` (the Node `ClaudeCliClient`, the Anthropic/OpenAI
 * clients, or a mock) and replaced with real `complete` blocks. Core only ever
 * touches the `ModelClient` interface — the concrete client is injected by the
 * CLI, never imported here, so `core/scan.ts` stays browser-safe.
 */
export interface NarratorOptions {
  client: ModelClient;
  /** Model id, e.g. "opus" | "sonnet" | "claude-opus-4-8" | a local model. */
  model: string;
  /** Provider label stamped into `bundle.model.provider` (defaults "claude-cli"). */
  provider?: string;
  /** Limit how many chapters are narrated (sample-first cost control). */
  maxChapters?: number;
  /** Per-chapter error sink — called when a chapter stays `pending`. */
  onError?: (chapterId: string, message: string) => void;
  /** Per-chapter success sink — usage/citation accounting for a summary. */
  onChapter?: (report: ChapterNarrationReport) => void;
  /**
   * Fine-grained progress sink for a streaming host (the launcher server). Fires
   * as each chapter is attempted — `chapter_start` BEFORE the model call,
   * `chapter_done` / `chapter_error` after — so a UI can show per-chapter state
   * live instead of waiting for the whole bundle. Injected → core stays node-free.
   */
  onProgress?: (ev: NarrateProgress) => void;
}

/**
 * A single narration progress event. `chapter_start` carries the business title
 * + its 0-based position among the chapters that will actually be narrated this
 * run, so a UI can render "Chapter {index + 1} of {total} — Opening for the day"
 * before the (slow) model call returns. `total` is the CAPPED count
 * (`min(maxChapters, narratable chapters)`), so with `maxChapters = 1` a run
 * emits exactly one `chapter_start{ index: 0, total: 1 }` and one
 * `chapter_done`. `chapter_done` mirrors the per-chapter report; `chapter_error`
 * reports an honestly-skipped chapter.
 */
export type NarrateProgress =
  | {
      type: "chapter_start";
      chapterId: string;
      businessTitle: string;
      /** 0-based position among the chapters being narrated this run (0..total-1). */
      index: number;
      /** Total chapters being narrated this run (after maxChapters/skips). */
      total: number;
    }
  | {
      type: "chapter_done";
      chapterId: string;
      /** The narrated blocks for this chapter — the viewer uses these for live DOM updates. */
      blocks: Block[];
      /** The verified citations keyed by global id — the viewer merges these into the bundle. */
      citations: Record<string, Citation>;
      droppedCitations: number;
      downgradedWhys: number;
      usage?: ModelUsage;
    }
  | { type: "chapter_error"; chapterId: string; message: string };

/**
 * A single structural-scan progress event. Emitted by `scanWithPlatform` through
 * `ScanOptions.onProgress` at each phase boundary and (throttled) during the
 * file walk, so a streaming host can show live progress on a large repo instead
 * of a silent multi-second pause.
 */
export interface ScanProgress {
  phase:
    | "walking"
    | "languages"
    | "graph"
    | "entrypoints"
    | "chapters"
    | "done";
  /** Files seen so far (only meaningful during/after `walking`). */
  filesSeen?: number;
  /** The most recent path visited (only during `walking`). */
  currentPath?: string;
}

/** What a caller learns about one successfully narrated chapter. */
export interface ChapterNarrationReport {
  chapterId: string;
  blockCount: number;
  citationCount: number;
  droppedCitations: number;
  downgradedWhys: number;
  usage?: ModelUsage;
}

export interface ScanOptions {
  /** Honesty stamps from git, if the caller resolved them. */
  source?: Partial<SourceStamp>;
  /** Override the project name (defaults to the platform's sourceRef leaf). */
  projectName?: string;
  /** Pluggable import parser (defaults to the heuristic one). */
  parser?: ImportParser;
  /** When present, narrate `pending` chapters via the injected ModelClient. */
  narrator?: NarratorOptions;
  /**
   * Optional structural-scan progress sink. Fires at each phase boundary and
   * (throttled) during the walk. Injected by the host (e.g. the launcher
   * server's SSE endpoint) → core stays node-free. Never throws into the scan:
   * a callback that throws would corrupt the walk, so the host MUST not throw.
   */
  onProgress?: (ev: ScanProgress) => void;
}


/**
 * Run the full deterministic scan over `platform`. Returns a validated bundle.
 * Throws only on a programming error (a dangling reference) — I/O failures on
 * individual files are swallowed by the walk so one bad file can't abort a
 * whole scan.
 */
export async function scanWithPlatform(
  platform: Platform,
  opts: ScanOptions = {},
): Promise<TomeBundle> {
  const parser = opts.parser ?? new HeuristicParser();
  const projectName =
    opts.projectName ?? (leafName(platform.sourceRef) || "project");

  // Progress sink — a no-op when the host did not supply one. Wrapped so a
  // throwing callback can never corrupt the scan (the walk must finish).
  const emit = makeProgressEmitter(opts.onProgress);

  // 1. Walk — reads every kept text file once into the FileMap.
  let lastWalkEmit = 0;
  const { fileMap, files } = await walk(platform.fs, {
    onFile: (filesSeen, relPath) => {
      if (filesSeen - lastWalkEmit >= WALK_THROTTLE) {
        lastWalkEmit = filesSeen;
        emit({ phase: "walking", filesSeen, currentPath: relPath });
      }
    },
  });
  emit({ phase: "walking", filesSeen: files.length });
  const fileSet = new Set(files.map((f) => f.relPath));

  // 2. Languages (from the FileMap; no fs reads).
  emit({ phase: "languages", filesSeen: files.length });
  const langSummary = summarizeLanguages(files, fileMap);

  // 3. LOC per recognised source file (from the FileMap).
  const loc = computeLoc(files, langSummary.fileLanguage, fileMap);

  // 4. Imports per JS/TS source file → classified.
  const sourceFiles = new Set<string>(langSummary.fileLanguage.keys());
  const fileImports = extractAllImports(
    files,
    langSummary.fileLanguage,
    fileSet,
    parser,
    fileMap,
  );

  // 5. Surfaces (business branches) + file→surface assignment.
  emit({ phase: "entrypoints", filesSeen: files.length });
  const { surfaces: detected, fileSurface } = detectSurfaces(
    files,
    sourceFiles,
    langSummary.fileLanguage,
    projectName,
    fileMap,
  );

  // 6. Manifests — real where a package.json exists, else reconstructed.
  const manifests = buildManifests(detected, fileImports, fileSurface, fileMap);

  // 7. Dependency graph.
  emit({ phase: "graph", filesSeen: files.length });
  const sourceFileList = [...sourceFiles].sort();
  const { graph } = buildGraph({
    sourceFiles: sourceFileList,
    loc,
    fileSurface,
    fileImports: toFileImportsList(fileImports),
  });

  // 8. Flow discovery — the user-journey spine.
  // In the deterministic `scan` path (no narrator) we use the fallback flow.
  // When a narrator is supplied we run LLM flow discovery with its client.
  // This is the first place the model touches the project (and only for the
  // flow step; chapter narration runs separately in step 8b).
  const flowDiscovery = await discoverFlow({
    surfaces: detected,
    graph,
    manifests,
    fileMap,
    projectName,
    primaryLanguage: langSummary.primaryLanguage,
    // Pass the narrator's client + model for LLM flow discovery. When no
    // narrator is configured, `client` is undefined and the deterministic
    // fallback runs instead.
    client: opts.narrator?.client,
    model: opts.narrator?.model,
  });

  // 9. Chapters (+ citations) from the flow steps.
  emit({ phase: "chapters", filesSeen: files.length });
  const chapterResult = buildChapters(
    {
      steps: flowDiscovery.steps,
      loc,
      fileLanguage: langSummary.fileLanguage,
    },
    fileMap,
  );

  // Wire the flow step chapterIds now that chapters have been built.
  const flow: FlowStep[] = assignFlowChapterIds(
    flowDiscovery.steps,
    chapterResult.chaptersByOrder,
  );

  // 9b. Optional narration stage — turn `pending` stubs into real chapters.
  // Mutates `chapterResult.chapters` in place and folds in verified citations.
  let modelStamp: ModelStamp | undefined;
  if (opts.narrator) {
    modelStamp = await narrateAllChapters({
      narrator: opts.narrator,
      chapterResult,
      surfaces: detected,
      fileMap,
      loc,
      fileLanguage: langSummary.fileLanguage,
      manifests,
      primaryLanguage: langSummary.primaryLanguage,
    });
  }

  // Structural pipeline complete (narration, if any, has finished).
  emit({ phase: "done", filesSeen: files.length });

  // 10. Project info + emitted surfaces (now wired to their chapter ids).
  const emittedSurfaces: Surface[] = detected.map((s) =>
    toSurface(s, chapterResult.surfaceChapterIds.get(s.id) ?? []),
  );

  const project: ProjectInfo = {
    name: projectName,
    analogy: "business",
    primaryLanguage: langSummary.primaryLanguage,
    languages: langSummary.languages,
    surfaceCount: detected.length,
  };

  // 11. Provenance — explicit opts override; else the platform's git + ref.
  const git = opts.source ? null : await platform.git();
  const source: SourceStamp = {
    type: opts.source?.type ?? platform.sourceType,
    ref: opts.source?.ref ?? platform.sourceRef,
    commit: opts.source?.commit ?? git?.commit ?? null,
    branch: opts.source?.branch ?? git?.branch ?? null,
    dirty: opts.source?.dirty ?? git?.dirty ?? false,
  };

  // 12. Assemble + validate.
  return assembleBundle({
    generatedAt: new Date().toISOString(),
    source,
    project,
    surfaces: emittedSurfaces,
    chapters: chapterResult.chapters,
    citations: chapterResult.citations,
    flow,
    graph,
    manifests,
    model: modelStamp,
  });
}

// ── Narration stage ──────────────────────────────────────────────────────────

interface NarrateAllInput {
  narrator: NarratorOptions;
  chapterResult: ChapterBuildResult;
  surfaces: DetectedSurface[];
  fileMap: FileMap;
  loc: Map<string, number>;
  fileLanguage: Map<string, string>;
  manifests: Manifest[];
  primaryLanguage: string;
}

/**
 * Narrate every `pending` chapter (up to `maxChapters`) in dependency order,
 * mutating each chapter's blocks/status and folding verified citations into the
 * shared citation map. Returns the real model stamp for the bundle. A chapter
 * that fails narration is left `pending` and reported via `onError` — never
 * fabricated. The accumulated NarrationSummary is attached for callers.
 */
async function narrateAllChapters(input: NarrateAllInput): Promise<ModelStamp> {
  const { narrator, chapterResult, fileMap, loc, fileLanguage, primaryLanguage } =
    input;
  const { client, model, maxChapters } = narrator;

  const surfaceById = new Map<string, DetectedSurface>();
  for (const s of input.surfaces) surfaceById.set(s.id, s);

  // Map surfaceId → its external dependency names (suppliers) for the facts.
  const depsBySurface = new Map<string, string[]>();
  for (const m of input.manifests) {
    if (!m.surfaceId) continue;
    depsBySurface.set(m.surfaceId, m.dependencies.map((d) => d.name));
  }

  // Pre-pass: build the ordered work list of chapters we will actually narrate
  // (pending + readable source + within maxChapters). Doing this first gives a
  // correct `total` for `chapter_start` progress so the UI can show "3 of 12".
  const work: { chapter: Chapter; ctx: ChapterContext }[] = [];
  for (const chapter of chapterResult.chapters) {
    if (chapter.status !== "pending") continue;
    if (maxChapters !== undefined && work.length >= maxChapters) break;

    const surfaceId = chapterResult.chapterSurface.get(chapter.id);
    const surface = surfaceId ? surfaceById.get(surfaceId) : undefined;
    const relFiles = chapterResult.chapterFiles.get(chapter.id) ?? [];

    const ctx = buildChapterContext({
      chapter,
      surface,
      relFiles,
      fileMap,
      loc,
      fileLanguage,
      primaryLanguage,
      dependencies: surfaceId ? depsBySurface.get(surfaceId) : undefined,
    });

    // A chapter with no readable source can't be honestly narrated — skip it
    // (and don't let it count against maxChapters).
    if (ctx.files.length === 0) continue;

    work.push({ chapter, ctx });
  }

  const total = work.length;
  for (let i = 0; i < work.length; i++) {
    const { chapter, ctx } = work[i]!;
    narrator.onProgress?.({
      type: "chapter_start",
      chapterId: chapter.id,
      businessTitle: chapter.businessTitle,
      index: i,
      total,
    });

    try {
      const result = await narrateChapter(ctx, client, model);
      chapter.blocks = result.blocks;
      chapter.status = "complete";
      const citeIds = Object.keys(result.citations);
      chapter.citationIds = citeIds.length ? citeIds : undefined;
      for (const [id, cit] of Object.entries(result.citations)) {
        chapterResult.citations[id] = cit;
      }
      narrator.onChapter?.({
        chapterId: chapter.id,
        blockCount: result.blocks.length,
        citationCount: citeIds.length,
        droppedCitations: result.droppedCitations,
        downgradedWhys: result.downgradedWhys,
        usage: result.usage,
      });
      narrator.onProgress?.({
        type: "chapter_done",
        chapterId: chapter.id,
        blocks: result.blocks,
        citations: result.citations,
        droppedCitations: result.droppedCitations,
        downgradedWhys: result.downgradedWhys,
        usage: result.usage,
      });
    } catch (e) {
      const message =
        e instanceof NarrationError
          ? e.message
          : `narration error: ${e instanceof Error ? e.message : String(e)}`;
      narrator.onError?.(chapter.id, message);
      narrator.onProgress?.({
        type: "chapter_error",
        chapterId: chapter.id,
        message,
      });
      // Leave the chapter `pending` — honest, not fabricated — but rewrite its
      // stub note so the bundle tells the truth instead of "Run Tome with a model".
      rewriteFailedChapterNote(chapter, message);
    }
  }

  return {
    provider: narrator.provider ?? "claude-cli",
    name: model,
    qualityTier: qualityTierFor(model),
  };
}

interface BuildCtxInput {
  chapter: Chapter;
  surface: DetectedSurface | undefined;
  relFiles: string[];
  fileMap: FileMap;
  loc: Map<string, number>;
  fileLanguage: Map<string, string>;
  primaryLanguage: string;
  dependencies: string[] | undefined;
}

/** Assemble the `ChapterContext` (real file contents + facts) for one chapter. */
function buildChapterContext(input: BuildCtxInput): ChapterContext {
  const files: ChapterFile[] = [];
  let totalLoc = 0;
  for (const rel of input.relFiles) {
    const entry = input.fileMap.get(rel);
    if (!entry || entry.content === "") continue;
    const l = input.loc.get(rel) ?? 0;
    totalLoc += l;
    files.push({
      path: rel,
      content: entry.content,
      language: input.fileLanguage.get(rel),
      loc: l,
    });
  }

  const surface = input.surface;
  const location =
    surface && surface.dir !== "" ? surface.dir : ".";

  return {
    chapterId: input.chapter.id,
    businessTitle: input.chapter.businessTitle,
    technicalTitle: input.chapter.title,
    location,
    files,
    facts: {
      fileCount: files.length,
      totalLoc,
      primaryLanguage:
        surface?.language ?? input.primaryLanguage,
      dependencies: input.dependencies,
      entryPoints: surface?.entryPoints.map((e) => e.file),
    },
  };
}

// ── Internal helpers ─────────────────────────────────────────────────────

/** Maximum length of the failure reason line written into the stub note. */
const FAILED_NOTE_MAX_REASON = 200;

/**
 * Rewrite a failed chapter's pending stub note in place so the persisted bundle
 * is honest: instead of "Run Tome with a model to write this chapter" it carries
 * a single-line reason and a Re-narrate hint. The chapter's `status` stays
 * `"pending"` so Re-narrate still targets it.
 *
 * Strategy: find the first `callout` block whose `title` starts with "Narration"
 * (the stub built by `chapters.ts` `notePending`) and rewrite it. If none is
 * found, append a new one. The block is kept valid: `kind: "note"`, no provenance
 * required (only `why` callouts need it).
 */
function rewriteFailedChapterNote(chapter: Chapter, message: string): void {
  // Truncate the reason to a single line, max 200 chars.
  const reason = message
    .split(/\r?\n/)[0]!
    .slice(0, FAILED_NOTE_MAX_REASON)
    .trimEnd();

  const idx = chapter.blocks.findIndex(
    (b) => b.type === "callout" && b.title?.startsWith("Narration"),
  );

  const failedBlock: Block = {
    id: idx >= 0 ? chapter.blocks[idx]!.id : `${chapter.id}/b-failed`,
    type: "callout",
    level: "exec",
    kind: "note",
    title: "Narration failed",
    markdown: `Narration was attempted but failed after retries: ${reason}. Use Re-narrate to try again.`,
  };

  if (idx >= 0) {
    chapter.blocks[idx] = failedBlock;
  } else {
    chapter.blocks.push(failedBlock);
  }
}

/** Emit a throttled `walking` event roughly every this-many files. */
const WALK_THROTTLE = 25;

/**
 * Wrap an optional `onProgress` sink into a non-throwing emitter.
 */
function makeProgressEmitter(
  sink: ((ev: ScanProgress) => void) | undefined,
): (ev: ScanProgress) => void {
  if (!sink) return () => {};
  return (ev: ScanProgress) => {
    try {
      sink(ev);
    } catch {
      /* a host's progress handler must not be able to corrupt the scan */
    }
  };
}

/** Map of relPath → its classified imports. */
type ImportMap = Map<string, ClassifiedImport[]>;

/** Final path segment of an abs path or folder name (handles `/` and `\`). */
function leafName(ref: string): string {
  const norm = ref.replace(/[\\/]+$/, "");
  const i = Math.max(norm.lastIndexOf("/"), norm.lastIndexOf("\\"));
  return i === -1 ? norm : norm.slice(i + 1);
}

function computeLoc(
  files: WalkedFile[],
  fileLanguage: Map<string, string>,
  fileMap: FileMap,
): Map<string, number> {
  const loc = new Map<string, number>();
  for (const f of files) {
    if (!fileLanguage.has(f.relPath)) continue;
    const text = fileMap.get(f.relPath)?.content ?? "";
    loc.set(f.relPath, countLines(text));
  }
  return loc;
}

function extractAllImports(
  files: WalkedFile[],
  fileLanguage: Map<string, string>,
  fileSet: ReadonlySet<string>,
  parser: ImportParser,
  fileMap: FileMap,
): ImportMap {
  const map: ImportMap = new Map();
  for (const f of files) {
    const lang = fileLanguage.get(f.relPath);
    if (!lang || !parser.handles(lang)) continue;
    const src = fileMap.get(f.relPath)?.content ?? "";
    const raw = parser.extract(f.relPath, src, lang);
    const classified = raw.map((r) => classifyImport(f.relPath, r, fileSet));
    map.set(f.relPath, classified);
  }
  return map;
}

function toFileImportsList(map: ImportMap): FileImports[] {
  const out: FileImports[] = [];
  for (const [from, imports] of map) out.push({ from, imports });
  return out;
}

/**
 * Build one manifest per surface: parse the real `package.json` if present,
 * otherwise reconstruct from the bare imports of that surface's files.
 */
function buildManifests(
  detected: ReturnType<typeof detectSurfaces>["surfaces"],
  fileImports: ImportMap,
  fileSurface: Map<string, string>,
  fileMap: FileMap,
): Manifest[] {
  const manifests: Manifest[] = [];

  for (const surface of detected) {
    if (surface.manifestRel) {
      const rel = packageJsonRel(surface.dir);
      const parsed = parsePackageJson(fileMap, rel, surface.id);
      if (parsed) {
        manifests.push(parsed);
        continue;
      }
    }

    const occ: BareImportOccurrence[] = [];
    for (const rel of surface.files) {
      if (fileSurface.get(rel) !== surface.id) continue;
      const imports = fileImports.get(rel);
      if (imports) occ.push(...bareOccurrences(rel, imports));
    }
    if (occ.length > 0) {
      manifests.push(reconstructManifest(surface.id, occ));
    }
  }

  return manifests;
}
