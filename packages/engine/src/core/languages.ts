/**
 * Language detection + per-language aggregate stats (file count, LOC, token
 * estimate). Deterministic, no LLM, no `node:`. Drives `project.primaryLanguage`
 * and `project.languages[]`.
 *
 * Content comes from the read-once `FileMap` (no fs reads here).
 */

import type { WalkedFile, FileMap } from "./walk.js";

/** Extension → canonical language id. Lower-case keys (incl. the dot). */
const EXT_LANG: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".swift": "swift",
  ".dart": "dart",
  ".scala": "scala",
  ".sh": "shell",
  ".bash": "shell",
  ".sql": "sql",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".md": "markdown",
  ".html": "html",
  ".css": "css",
  ".scss": "css",
  ".vue": "vue",
  ".svelte": "svelte",
};

/** Exact filename → language (no extension or special files). */
const FILENAME_LANG: Readonly<Record<string, string>> = {
  dockerfile: "docker",
  makefile: "make",
};

/** Languages that carry actual program logic (used to pick primaryLanguage). */
const CODE_LANGUAGES: ReadonlySet<string> = new Set([
  "typescript",
  "javascript",
  "python",
  "rust",
  "go",
  "java",
  "kotlin",
  "ruby",
  "php",
  "c",
  "cpp",
  "csharp",
  "swift",
  "dart",
  "scala",
  "vue",
  "svelte",
]);

export interface LanguageStat {
  language: string;
  files: number;
  loc: number;
  /** Rough token estimate: ceil(totalChars / 4). */
  tokens: number;
}

export interface LanguageSummary {
  primaryLanguage: string;
  languages: string[];
  perLanguage: LanguageStat[];
  /** relPath → language, for files we recognised as code/text. */
  fileLanguage: Map<string, string>;
}

/** Best-effort language id for a single walked file ("" if unknown). */
export function languageOf(file: WalkedFile): string {
  if (file.binary) return "";
  const base = baseName(file.relPath).toLowerCase();
  if (FILENAME_LANG[base]) return FILENAME_LANG[base]!;
  return EXT_LANG[file.ext] ?? "";
}

/**
 * Aggregate language stats across the walked files. Reads content from the
 * `FileMap` (already loaded by the walk). `primaryLanguage` = the code language
 * with the most LOC; falls back to the most-LOC of any language, then
 * "unknown".
 */
export function summarizeLanguages(
  files: WalkedFile[],
  fileMap: FileMap,
): LanguageSummary {
  const stats = new Map<string, LanguageStat>();
  const fileLanguage = new Map<string, string>();

  for (const file of files) {
    const lang = languageOf(file);
    if (!lang) continue;
    fileLanguage.set(file.relPath, lang);

    const text = fileMap.get(file.relPath)?.content ?? "";
    const chars = text.length;
    const loc = countLines(text);

    const stat = stats.get(lang) ?? { language: lang, files: 0, loc: 0, tokens: 0 };
    stat.files += 1;
    stat.loc += loc;
    stat.tokens += Math.ceil(chars / 4);
    stats.set(lang, stat);
  }

  const perLanguage = [...stats.values()].sort(
    (a, b) => b.loc - a.loc || a.language.localeCompare(b.language),
  );

  const primaryLanguage = pickPrimary(perLanguage);
  const languages = perLanguage.map((s) => s.language);

  return { primaryLanguage, languages, perLanguage, fileLanguage };
}

function pickPrimary(perLanguage: LanguageStat[]): string {
  const code = perLanguage.filter((s) => CODE_LANGUAGES.has(s.language));
  if (code.length > 0) return code[0]!.language;
  if (perLanguage.length > 0) return perLanguage[0]!.language;
  return "unknown";
}

/** Count source lines. An empty string is 0; otherwise newline count + 1. */
export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) lines++;
  }
  // A trailing newline shouldn't inflate the count by one.
  if (text.charCodeAt(text.length - 1) === 10) lines--;
  return Math.max(1, lines);
}

function baseName(relPath: string): string {
  const parts = relPath.split("/");
  return parts[parts.length - 1] ?? relPath;
}
