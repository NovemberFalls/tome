/**
 * Tome engine — browser public API.
 *
 * `scanDirectory(handle, opts)` runs the full deterministic structural scan
 * (NO LLM) over a folder the user picked via the File System Access API, and
 * returns a schema-valid `TomeBundle`. It injects the browser platform adapter
 * into the platform-agnostic core (`scanWithPlatform`).
 *
 * INVARIANT: nothing reachable from this file may import `node:*`,
 * `platform/node.ts`, or `cli.ts`. The whole import graph here is node-free,
 * so this module bundles for `--platform=browser` with no `node:` resolution.
 */

import type { TomeBundle } from "@tome/shared";

import { BrowserPlatform } from "./platform/browser.js";
import {
  scanWithPlatform,
  type ScanOptions,
  type NarratorOptions,
  type ScanProgress,
  type NarrateProgress,
} from "./core/scan.js";
import { toNdjson, toEvents } from "./core/ndjson.js";
import type { FileSystemDirectoryHandle } from "./platform/fsa-types.js";

export { toNdjson, toEvents };
export { scanWithPlatform };
export type { ScanOptions, NarratorOptions, ScanProgress, NarrateProgress };
export type { TomeBundle } from "@tome/shared";
export type { FileSystemDirectoryHandle } from "./platform/fsa-types.js";

// Narration core is browser-safe (it only references the ModelClient interface;
// the concrete Node clients are NEVER imported here). A browser host can inject
// its own fetch-based ModelClient.
export {
  narrateChapter,
  buildChapterPrompt,
  buildSystemPrompt,
  parseNarration,
  qualityTierFor,
  NarrationError,
} from "./core/narrate.js";
export type {
  ModelClient,
  ModelUsage,
  ChapterContext,
  ChapterFile,
  NarrationResult,
  NarrateOptions,
} from "./core/narrate.js";

/**
 * Run the full deterministic scan over a picked browser directory handle.
 * Returns a validated bundle. Git provenance is always null (a browser folder
 * has no VCS) — honest, never fabricated.
 */
export async function scanDirectory(
  handle: FileSystemDirectoryHandle,
  opts: ScanOptions = {},
): Promise<TomeBundle> {
  return scanWithPlatform(new BrowserPlatform(handle), opts);
}
