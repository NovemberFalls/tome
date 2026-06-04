/**
 * Platform seam — the ONLY surface the engine core uses to touch the outside
 * world. NO `node:` imports here (this file must be browser-safe).
 *
 * Two adapters implement it:
 *   - NodePlatform     (platform/node.ts)     — fs/promises + child_process
 *   - BrowserPlatform  (platform/browser.ts)  — File System Access API
 *
 * The core analysis passes never import either adapter; the public entry points
 * (`index.ts` for Node, `browser.ts` for the browser) inject one. This is what
 * keeps the browser bundle free of `node:*`.
 */

/** A single directory entry, normalised across platforms. */
export interface DirEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
}

/**
 * Read-only file access rooted at the scanned folder. All paths are POSIX,
 * relative to the root; `""` denotes the root directory itself.
 */
export interface FileSource {
  /** List entries of `relDir` (`""` = root). Should not throw on a missing dir. */
  readdir(relDir: string): Promise<DirEntry[]>;
  /** Read a file as UTF-8 text. May throw if the file is missing/unreadable. */
  readText(relPath: string): Promise<string>;
  /** Byte size of a file. May throw if the file is missing/unreadable. */
  stat(relPath: string): Promise<{ size: number }>;
  /** True if a file or directory exists at `relPath`. Never throws. */
  exists(relPath: string): Promise<boolean>;
}

/** Honesty stamps resolved from the source's VCS, if any. */
export interface GitInfo {
  commit: string | null;
  branch: string | null;
  dirty: boolean;
}

/**
 * Everything a scan needs from its host environment: file access, optional git
 * provenance, and how to label the source in the emitted bundle.
 */
export interface Platform {
  fs: FileSource;
  /** Resolve git provenance, or null when unavailable (e.g. a browser folder). */
  git(): Promise<GitInfo | null>;
  /** How the source was supplied. */
  sourceType: "folder" | "github";
  /** Absolute path (Node) or the picked folder name (browser). */
  sourceRef: string;
}
