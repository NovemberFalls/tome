/**
 * Tome engine — Node public API.
 *
 * `scan(rootDir, opts)` runs the full deterministic structural scan (NO LLM)
 * over a local folder and returns a schema-valid `TomeBundle`. It injects the
 * Node platform adapter into the platform-agnostic core (`scanWithPlatform`).
 *
 * The browser entry (`./browser`) injects the FSA adapter instead; the core is
 * shared and node-free.
 */

import type { TomeBundle } from "@tome/shared";

import { NodePlatform } from "./platform/node.js";
import {
  scanWithPlatform,
  type ScanOptions,
  type NarratorOptions,
  type ChapterNarrationReport,
  type ScanProgress,
  type NarrateProgress,
} from "./core/scan.js";
import { toNdjson, toEvents } from "./core/ndjson.js";

export { toNdjson, toEvents };
export { scanWithPlatform };
export type {
  ScanOptions,
  NarratorOptions,
  ChapterNarrationReport,
  ScanProgress,
  NarrateProgress,
};
export type { TomeBundle } from "@tome/shared";

// Markdown vault emitter (browser-safe — no node: imports).
export { bundleToMarkdown } from "./core/markdown.js";
export type { VaultFile } from "./core/markdown.js";

// Narration core (browser-safe). The concrete Node clients live under
// ./narrate/* and are exported from their own modules (cli.ts wires them).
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

// Node model clients.
export { ClaudeCliClient } from "./narrate/claudeCli.js";
export { AnthropicApiClient } from "./narrate/anthropic.js";
export { OpenAICompatibleClient } from "./narrate/openai.js";

/**
 * Run the full deterministic scan over `rootDir` (a local path). Returns a
 * validated bundle. Signature is stable — the CLI and tests depend on it.
 */
export async function scan(
  rootDir: string,
  opts: ScanOptions = {},
): Promise<TomeBundle> {
  return scanWithPlatform(new NodePlatform(rootDir), opts);
}
