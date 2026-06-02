/**
 * `.gitignore`-aware recursive folder walk over a `FileSource`. No `node:`.
 *
 * Produces the read-once `FileMap` every later pass consumes: each kept text
 * file is read exactly once here, so downstream passes are pure (no fs). We
 * hard-skip the usual build/vendor noise, honour a pragmatic subset of
 * `.gitignore`, and cap individual reads so a stray binary blob can't blow up
 * memory.
 *
 * Binary detection (no Buffer in the browser): a file is treated as binary if
 * its decoded text contains a NUL char (code point 0) OR has a known-binary
 * extension. Such files are recorded in the inventory but carry no content.
 */

import { extname } from "./path.js";
import type { FileSource } from "../platform/types.js";

/** Dirs we always skip regardless of `.gitignore` (build output / vendored). */
export const HARD_SKIP_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "target",
  "build",
  "dist",
  ".next",
  "coverage",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vscode",
]);

/** Reads larger than this are treated as opaque blobs and skipped (bytes). */
export const MAX_FILE_BYTES = 1_500_000;

/** Extensions we treat as binary without reading (covers the common blobs). */
const BINARY_EXTS: ReadonlySet<string> = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".tiff",
  ".pdf", ".zip", ".gz", ".tar", ".tgz", ".bz2", ".xz", ".7z", ".rar",
  ".mp3", ".mp4", ".wav", ".flac", ".ogg", ".mov", ".avi", ".mkv", ".webm",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".wasm", ".so", ".dll", ".dylib", ".exe", ".bin", ".o", ".a", ".class",
  ".jar", ".node", ".pdb", ".lib", ".obj",
  ".db", ".sqlite", ".sqlite3",
]);

export interface WalkedFile {
  /** POSIX-style path relative to the walk root (forward slashes). */
  relPath: string;
  /** Size in bytes. */
  size: number;
  /** Lower-case extension including the dot (e.g. ".ts"), or "" if none. */
  ext: string;
  /** True if the file sniffed as binary or exceeded the size cap. */
  binary: boolean;
}

/** One entry in the read-once file map: text content + metadata. */
export interface FileMapEntry {
  /** UTF-8 content ("" for binary/over-cap files we didn't read). */
  content: string;
  size: number;
  /** Lower-case extension including the dot, or "". */
  ext: string;
}

/** Read-once map: POSIX relPath → its content + metadata. */
export type FileMap = Map<string, FileMapEntry>;

export interface WalkResult {
  /** Read-once content map (text files only carry content). */
  fileMap: FileMap;
  /** Ordered inventory of every kept file (sorted, deterministic). */
  files: WalkedFile[];
}

export interface WalkOptions {
  /** Override the hard-skip set (defaults to HARD_SKIP_DIRS). */
  skipDirs?: ReadonlySet<string>;
  /** Per-file byte cap before a file is flagged binary (defaults MAX_FILE_BYTES). */
  maxBytes?: number;
  /**
   * Called once per kept file as it is visited, with the running count and the
   * file's relPath. Lets a host emit throttled progress during a large walk.
   * Must NOT throw — a throwing callback would abort the walk; the caller is
   * responsible for swallowing its own errors. Throttling is the host's job
   * (this fires on every file).
   */
  onFile?: (filesSeen: number, relPath: string) => void;
}

/**
 * A pragmatic `.gitignore` matcher. This is deliberately NOT the full gitignore
 * spec — it covers the common shapes that actually appear: bare names, dir
 * entries (`foo/`), simple `*` wildcard globs (`*.log`), and leading-slash
 * anchored entries (`/output`). Negation (`!`) and `**` are not modelled; the
 * goal is to avoid scanning generated junk, not bit-for-bit git parity.
 */
export class GitignoreMatcher {
  private readonly patterns: { regex: RegExp; dirOnly: boolean }[] = [];

  constructor(lines: string[]) {
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || line.startsWith("!")) continue;
      const dirOnly = line.endsWith("/");
      let body = dirOnly ? line.slice(0, -1) : line;
      // Strip a leading slash (anchored-to-root) — we match on relPath which is
      // already root-relative, so anchoring is implicit for our purposes.
      if (body.startsWith("/")) body = body.slice(1);
      if (!body) continue;
      this.patterns.push({ regex: globToRegExp(body), dirOnly });
    }
  }

  /** Build a matcher from a `.gitignore` body (split on newlines). */
  static fromText(text: string): GitignoreMatcher {
    return new GitignoreMatcher(text.split(/\r?\n/));
  }

  /**
   * Should `relPath` (POSIX, root-relative) be ignored? `isDir` lets dir-only
   * patterns (`foo/`) match. A pattern matches either the full relPath or any
   * single path segment (so `*.log` hits `a/b/x.log` and `dist` hits `a/dist`).
   */
  ignores(relPath: string, isDir: boolean): boolean {
    const segments = relPath.split("/");
    const lastSegment = segments[segments.length - 1] ?? relPath;
    for (const { regex, dirOnly } of this.patterns) {
      if (dirOnly && !isDir) continue;
      if (regex.test(relPath) || regex.test(lastSegment)) return true;
    }
    return false;
  }
}

/** Convert a single (non-`**`) gitignore glob to an anchored RegExp. */
function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (const ch of glob) {
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += escapeRegExp(ch);
  }
  out += "$";
  return new RegExp(out);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Treat a decoded string as binary if it contains a NUL byte. */
function textLooksBinary(text: string): boolean {
  const len = Math.min(text.length, 8000);
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) === 0) return true;
  }
  return false;
}

/**
 * Recursively walk the root of `fs`, reading each kept text file once. Returns
 * the inventory plus a read-once `FileMap`. The root `.gitignore` (if present)
 * is honoured in addition to the hard-skip set. Order is stable (sorted) so
 * output is deterministic across runs and platforms.
 */
export async function walk(
  fs: FileSource,
  opts: WalkOptions = {},
): Promise<WalkResult> {
  const skipDirs = opts.skipDirs ?? HARD_SKIP_DIRS;
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const onFile = opts.onFile;
  const gitignore = await loadGitignore(fs);

  const fileMap: FileMap = new Map();
  const files: WalkedFile[] = [];

  async function recurse(relDir: string): Promise<void> {
    const entries = await fs.readdir(relDir);
    // Sort for deterministic ordering.
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;

      if (entry.isDirectory) {
        if (skipDirs.has(entry.name)) continue;
        if (gitignore.ignores(rel, true)) continue;
        await recurse(rel);
      } else if (entry.isFile) {
        if (gitignore.ignores(rel, false)) continue;
        await visitFile(rel);
      }
      // Symlinks and other node types are ignored deliberately.
    }
  }

  async function visitFile(rel: string): Promise<void> {
    const ext = extname(entryNameOf(rel)).toLowerCase();

    let size: number;
    try {
      size = (await fs.stat(rel)).size;
    } catch {
      return; // unreadable stat — skip rather than crash the whole scan
    }

    // Known-binary extension or over the cap: record, but don't read content.
    if (BINARY_EXTS.has(ext) || size > maxBytes) {
      files.push({ relPath: rel, size, ext, binary: true });
      fileMap.set(rel, { content: "", size, ext });
      onFile?.(files.length, rel);
      return;
    }

    let content = "";
    let binary = false;
    try {
      content = await fs.readText(rel);
      binary = textLooksBinary(content);
    } catch {
      binary = true; // unreadable → treat as opaque
      content = "";
    }
    if (binary) content = "";

    files.push({ relPath: rel, size, ext, binary });
    fileMap.set(rel, { content, size, ext });
    onFile?.(files.length, rel);
  }

  await recurse("");
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { fileMap, files };
}

/** Load the root `.gitignore` via the FileSource (empty matcher if absent). */
async function loadGitignore(fs: FileSource): Promise<GitignoreMatcher> {
  try {
    if (!(await fs.exists(".gitignore"))) return new GitignoreMatcher([]);
    const text = await fs.readText(".gitignore");
    return GitignoreMatcher.fromText(text);
  } catch {
    return new GitignoreMatcher([]);
  }
}

function entryNameOf(relPath: string): string {
  const parts = relPath.split("/");
  return parts[parts.length - 1] ?? relPath;
}
