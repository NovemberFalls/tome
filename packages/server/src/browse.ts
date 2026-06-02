/**
 * Server-side directory listing for the folder picker.
 *
 * The browser cannot enumerate the filesystem, so the launcher does it: given an
 * absolute path, return that folder's immediate SUBDIRECTORIES plus its parent,
 * so the UI can render a click-to-descend picker. We list directories only (the
 * user is choosing a project FOLDER), skip dotdirs and the usual build/vendor
 * noise, cap the result, and degrade gracefully on permission errors.
 *
 * On Windows an empty path is special: there is no single filesystem root, so we
 * return the available DRIVE ROOTS (`C:\`, `D:\`, …) as the top level.
 *
 * The fs reads are injected (`Deps`) so the path logic + shaping is unit-tested
 * with a fake — no real directory tree needed.
 */

import { readdir as fsReaddir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { isAbsolute, resolve, dirname, sep } from "node:path";

/** The shape `/api/browse` returns. */
export interface BrowseResult {
  /** The absolute path that was listed (normalized). "" for the Windows drive list. */
  path: string;
  /** The parent directory's absolute path, or null at a root / the drive list. */
  parent: string | null;
  /** Immediate child directory names (or drive roots at the Windows top level). */
  dirs: string[];
}

/** Injected platform reads (real impls below; tests pass fakes). */
export interface BrowseDeps {
  /** List a directory's entries, or throw on permission/missing. */
  readdir: (abs: string) => Promise<{ name: string; isDirectory: boolean }[]>;
  /** Enumerate drive roots on Windows (e.g. ["C:\\","D:\\"]). */
  listDrives: () => string[];
  /** Is this the platform's notion of a filesystem root (no parent)? */
  isRoot: (abs: string) => boolean;
  /** Path separator for the running platform. */
  sep: string;
}

const MAX_DIRS = 100;

/** Dirs we never surface in the picker (noise the user never wants to scan). */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "target",
  "build",
  "dist",
  ".next",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
]);

/**
 * Compute the parent of an absolute path, or null if it is a root. We use the
 * injected `isRoot` so the same logic works for POSIX (`/`) and Windows drive
 * roots (`C:\`).
 */
export function parentOf(abs: string, deps: Pick<BrowseDeps, "isRoot">): string | null {
  if (deps.isRoot(abs)) return null;
  const parent = dirname(abs);
  if (parent === abs) return null; // dirname fixed point → already a root
  return parent;
}

/**
 * Shape a raw directory listing into the picker's `dirs`: directories only,
 * dotdirs and build/vendor noise removed, sorted case-insensitively, capped.
 * Pure — exported for unit testing.
 */
export function shapeDirs(entries: { name: string; isDirectory: boolean }[]): string[] {
  return entries
    .filter((e) => e.isDirectory)
    .map((e) => e.name)
    .filter((name) => !name.startsWith(".") && !SKIP_DIRS.has(name))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    .slice(0, MAX_DIRS);
}

/**
 * List a folder for the picker. An empty/whitespace `path` on Windows yields the
 * drive list; on POSIX it yields the filesystem root (`/`). A non-absolute path
 * is rejected (the picker only ever sends absolute paths). Permission/missing
 * errors return an empty `dirs` rather than throwing, so the UI never breaks.
 */
export async function browse(rawPath: string, deps: BrowseDeps): Promise<BrowseResult> {
  const path = (rawPath ?? "").trim();

  // Empty path → top level. On Windows that's the drive list (no single root).
  if (path === "") {
    const drives = deps.listDrives();
    if (drives.length > 0) {
      return { path: "", parent: null, dirs: drives.slice(0, MAX_DIRS) };
    }
    // POSIX (or a Windows box with no drives enumerated): fall through to "/".
    const root = deps.sep === "/" ? "/" : drives[0] ?? deps.sep;
    return listAbs(root, deps);
  }

  if (!isAbsolute(path)) {
    // Reject relative paths firmly — the caller must send an absolute path.
    return { path, parent: null, dirs: [] };
  }

  return listAbs(resolve(path), deps);
}

async function listAbs(abs: string, deps: BrowseDeps): Promise<BrowseResult> {
  let dirs: string[] = [];
  try {
    const entries = await deps.readdir(abs);
    dirs = shapeDirs(entries);
  } catch {
    // EACCES / ENOENT / ENOTDIR → empty listing, but still return the path so
    // the UI can show "(no accessible subfolders)" and offer the parent.
    dirs = [];
  }
  return { path: abs, parent: parentOf(abs, deps), dirs };
}

// ── Real platform deps ───────────────────────────────────────────────────────

/** Enumerate Windows drive roots by probing A:\ … Z:\ for existence. */
export function listWindowsDrives(): string[] {
  if (process.platform !== "win32") return [];
  const out: string[] = [];
  for (let c = 67 /* C */; c <= 90 /* Z */; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    if (existsSync(root)) out.push(root);
  }
  // Include A:/B: only if present (rare) — checked after C..Z for natural order.
  for (const c of [65, 66]) {
    const root = `${String.fromCharCode(c)}:\\`;
    if (existsSync(root)) out.unshift(root);
  }
  return out;
}

/** A filesystem root has a parent equal to itself (dirname fixed point). */
function isPlatformRoot(abs: string): boolean {
  return dirname(abs) === abs;
}

/** The real, Node-backed browse deps. */
export const realBrowseDeps: BrowseDeps = {
  readdir: async (abs) => {
    const entries = await fsReaddir(abs, { withFileTypes: true });
    return entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory() }));
  },
  listDrives: listWindowsDrives,
  isRoot: isPlatformRoot,
  sep,
};
