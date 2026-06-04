/**
 * narrateController.ts — steps 5 & 6 of the launcher flow: scan + narrate.
 *
 * Two SSE-driven phases over the same render path:
 *
 *   SCAN  (`GET /api/scan`)    → live progress (phase · filesSeen · currentPath)
 *                                then a structural bundle (`scanned`) we render
 *                                with the existing book/floor-plan path, every
 *                                chapter "pending".
 *
 *   NARRATE (`GET /api/narrate`) → per-chapter status on the TOC + floor plan
 *                                  (queued → narrating → done/error), a global
 *                                  progress line (3/23 · $0.42 · 18k tokens), a
 *                                  heartbeat ("still working… 45s"), and each
 *                                  chapter rendered as its `chapter_done` lands.
 *                                  Final `narrated` → the full book.
 *
 * Auth/model/BYOK params are passed straight through to the narrate URL. An
 * `error` with `scope:"auth"` surfaces a "Connect Claude" hint instead of a hard
 * failure.
 */
import type { Block, Citation, TomeBundle } from "@tome/shared";
import { apiEventSource } from "./session.js";
import { setChapterState, applyChapterBlocks, mergeCitations } from "./live.js";

/* ── Event payload shapes (mirrors server.ts) ────────────────────────────── */

interface ScanProgressEvent {
  type: "scan_progress";
  phase: string;
  filesSeen: number;
  currentPath?: string;
}
interface ScannedEvent {
  type: "scanned";
  bundle: TomeBundle;
}
interface ChapterStartEvent {
  type: "chapter_start";
  chapterId: string;
  businessTitle: string;
  index: number;
  total: number;
}
interface ChapterDoneEvent {
  type: "chapter_done";
  chapterId: string;
  blocks: Block[];
  citations?: Record<string, Citation>;
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
}
interface ChapterErrorEvent {
  type: "chapter_error";
  chapterId: string;
  message: string;
}
interface ProgressEvent {
  type: "progress";
  chaptersDone: number;
  chaptersTotal: number;
  tokensUsed: number;
  costUsd: number;
}
interface HeartbeatEvent {
  type: "heartbeat";
  chapterId: string;
  elapsedMs: number;
}
interface NarratedEvent {
  type: "narrated";
  bundle: TomeBundle;
}
/** The shelf card the server persists, emitted before `done` (scan + narrate). */
export interface SavedBookMeta {
  slug: string;
  title: string;
  source: string;
  sourcePath: string;
  primaryLanguage: string;
  chapters: number;
  narrated: boolean;
  model: string;
  provider: string;
  qualityTier: string;
  createdAt: string;
  updatedAt: string;
}
interface SavedEvent {
  type: "saved";
  book: SavedBookMeta;
}
interface ErrorEvent {
  type: "error";
  scope: string;
  message: string;
}

/* ── Scan ────────────────────────────────────────────────────────────────── */

export interface ScanHandlers {
  onProgress: (phase: string, filesSeen: number, currentPath?: string) => void;
  onScanned: (bundle: TomeBundle) => void;
  /** Fired when the server persists the structural book onto the shelf. */
  onSaved?: (book: SavedBookMeta) => void;
  onError: (message: string) => void;
}

/** Open the scan SSE. Returns the EventSource so the caller can close() it. */
export function startScan(path: string, token: string, h: ScanHandlers): EventSource {
  const es = apiEventSource(`/api/scan?path=${encodeURIComponent(path)}`, token);

  es.onmessage = (ev) => {
    let msg: unknown;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const m = msg as { type?: string };
    switch (m.type) {
      case "scan_progress": {
        const p = msg as ScanProgressEvent;
        h.onProgress(p.phase, p.filesSeen, p.currentPath);
        break;
      }
      case "scanned": {
        h.onScanned((msg as ScannedEvent).bundle);
        break;
      }
      case "saved": {
        h.onSaved?.((msg as SavedEvent).book);
        break;
      }
      case "error": {
        h.onError((msg as ErrorEvent).message);
        es.close();
        break;
      }
      case "done": {
        es.close();
        break;
      }
    }
  };
  es.onerror = () => {
    // EventSource auto-retries; we treat a hard failure as terminal here.
    if (es.readyState === EventSource.CLOSED) {
      h.onError("The scan connection was lost.");
    }
  };
  return es;
}

/* ── Narrate ──────────────────────────────────────────────────────────────── */

export interface NarrateParams {
  path: string;
  model: string;
  /** Sample-first cap; omitted ⇒ all chapters. */
  chapters?: number;
  /** BYOK: pass provider+key when the user chose an API key. */
  provider?: string;
  key?: string;
}

export interface NarrateHandlers {
  /** The structural bundle (rendered before narration) — chapters update live. */
  bundle: TomeBundle;
  onScanProgress?: (phase: string, filesSeen: number, currentPath?: string) => void;
  onChapterStart: (e: ChapterStartEvent) => void;
  onChapterDone: (e: ChapterDoneEvent) => void;
  onChapterError: (e: ChapterErrorEvent) => void;
  onProgress: (e: ProgressEvent) => void;
  onHeartbeat: (e: HeartbeatEvent) => void;
  onNarrated: (bundle: TomeBundle) => void;
  /** Fired when the server persists the narrated book onto the shelf. */
  onSaved?: (book: SavedBookMeta) => void;
  /** scope === "auth" ⇒ show the Connect-Claude hint. */
  onError: (scope: string, message: string) => void;
  onDone: () => void;
}

function buildNarrateUrl(p: NarrateParams): string {
  const q = new URLSearchParams();
  q.set("path", p.path);
  q.set("model", p.model);
  if (typeof p.chapters === "number" && p.chapters > 0) q.set("chapters", String(p.chapters));
  if (p.provider && p.key) {
    q.set("provider", p.provider);
    q.set("key", p.key);
  }
  return `/api/narrate?${q.toString()}`;
}

/**
 * Open the narrate SSE and drive the live render. The handlers update the DOM
 * via live.ts; this function only translates events. Returns the EventSource.
 */
export function startNarrate(
  params: NarrateParams,
  token: string,
  h: NarrateHandlers,
): EventSource {
  const es = apiEventSource(buildNarrateUrl(params), token);

  es.onmessage = (ev) => {
    let msg: unknown;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const m = msg as { type?: string };
    switch (m.type) {
      case "scan_progress": {
        const p = msg as ScanProgressEvent;
        h.onScanProgress?.(p.phase, p.filesSeen, p.currentPath);
        break;
      }
      case "chapter_start": {
        const e = msg as ChapterStartEvent;
        setChapterState(e.chapterId, "narrating");
        h.onChapterStart(e);
        break;
      }
      case "chapter_done": {
        const e = msg as ChapterDoneEvent;
        mergeCitations(h.bundle, e.citations);
        // Look up the chapter's titles so the leading-heading dedupe (which
        // mirrors chapter.ts) can drop a heading that just repeats the title.
        const ch = h.bundle.book.chapters.find((c) => c.id === e.chapterId);
        applyChapterBlocks(e.chapterId, e.blocks, h.bundle, ch?.businessTitle, ch?.title);
        setChapterState(e.chapterId, "done");
        h.onChapterDone(e);
        break;
      }
      case "chapter_error": {
        const e = msg as ChapterErrorEvent;
        setChapterState(e.chapterId, "error");
        h.onChapterError(e);
        break;
      }
      case "progress": {
        h.onProgress(msg as ProgressEvent);
        break;
      }
      case "heartbeat": {
        h.onHeartbeat(msg as HeartbeatEvent);
        break;
      }
      case "narrated": {
        h.onNarrated((msg as NarratedEvent).bundle);
        break;
      }
      case "saved": {
        h.onSaved?.((msg as SavedEvent).book);
        break;
      }
      case "error": {
        const e = msg as ErrorEvent;
        h.onError(e.scope, e.message);
        break;
      }
      case "done": {
        h.onDone();
        es.close();
        break;
      }
    }
  };
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) {
      h.onError("transport", "The narration connection was lost.");
    }
  };
  return es;
}
