/**
 * Surface ("campus") + entry-point detection. Deterministic, no LLM, no
 * `node:`.
 *
 * A surface is one "building" of the business — a deployable/runnable unit. We
 * detect surfaces in priority order:
 *   1. Every directory with its own `package.json` (a real, declared unit).
 *   2. Top-level `packages/<name>` dirs (monorepo workspaces) lacking a manifest.
 *   3. If neither yields anything, one surface rooted at the repo itself.
 *
 * Entry points per surface = `bin`/`main`/`exports` from its manifest (if any),
 * plus conventionally-named files (`index.*`, `main.*`, `server.*`, `app.*`,
 * `cli.*`) found directly under the surface dir or its `src/`.
 *
 * Manifest content comes from the read-once `FileMap` (no fs reads here).
 */

import type { EntryPoint, Surface } from "@tome/shared";
import type { WalkedFile, FileMap } from "./walk.js";

/** Internal surface descriptor (richer than the emitted `Surface`). */
export interface DetectedSurface {
  id: string;
  name: string;
  role?: string;
  /** POSIX dir relPath of the surface root ("" for repo root). */
  dir: string;
  /** Relative path of this surface's package.json, or null if reconstructed. */
  manifestRel: string | null;
  language?: string;
  entryPoints: EntryPoint[];
  /** All in-repo source files assigned to this surface (relPaths, POSIX). */
  files: string[];
}

const ENTRY_BASENAMES = ["index", "main", "server", "app", "cli"];
const ENTRY_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"];

export interface SurfaceDetectionResult {
  surfaces: DetectedSurface[];
  /** relPath → surfaceId. Every source file maps to exactly one surface. */
  fileSurface: Map<string, string>;
}

/**
 * Detect surfaces and assign every walked file to one. `sourceFiles` are the
 * relPaths considered "source" (non-binary code/text); `fileLanguage` gives a
 * language id per relPath. `fileMap` supplies manifest content.
 */
export function detectSurfaces(
  files: WalkedFile[],
  sourceFiles: ReadonlySet<string>,
  fileLanguage: Map<string, string>,
  projectName: string,
  fileMap: FileMap,
): SurfaceDetectionResult {
  const fileSet = new Set(files.map((f) => f.relPath));
  const packageJsonDirs = findPackageJsonDirs(fileSet);

  // Candidate surface dirs: every dir holding a package.json, plus packages/*.
  const surfaceDirs = new Set<string>(packageJsonDirs);
  for (const wsDir of findWorkspaceDirs(fileSet)) surfaceDirs.add(wsDir);

  let surfaces: DetectedSurface[];
  if (surfaceDirs.size === 0) {
    surfaces = [buildSurface("", projectName, packageJsonDirs)];
  } else {
    // Sort longest-dir-first so nested package dirs claim their files before
    // an ancestor surface does (file→surface assignment below is greedy).
    const sorted = [...surfaceDirs].sort(
      (a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b),
    );
    surfaces = sorted.map((dir) =>
      buildSurface(dir, projectName, packageJsonDirs),
    );
  }

  // Assign files: each file goes to the surface with the longest matching dir
  // prefix. Files under no surface dir attach to the root-most surface.
  const fileSurface = new Map<string, string>();
  const byDirDepth = [...surfaces].sort(
    (a, b) => b.dir.split("/").length - a.dir.split("/").length,
  );
  const rootSurface = surfaces.reduce((best, s) =>
    s.dir.length < best.dir.length ? s : best,
  );

  for (const rel of sourceFiles) {
    const owner = byDirDepth.find((s) => underDir(rel, s.dir)) ?? rootSurface;
    fileSurface.set(rel, owner.id);
    owner.files.push(rel);
  }

  // Derive each surface's language from its files (most common), and detect
  // entry points now that we know which files belong to it.
  for (const s of surfaces) {
    s.language = dominantLanguage(s.files, fileLanguage);
    s.entryPoints = detectEntryPoints(s, fileSet, fileMap);
    s.files.sort();
  }

  return { surfaces: surfaces.sort(byDirAsc), fileSurface };
}

function byDirAsc(a: DetectedSurface, b: DetectedSurface): number {
  return a.dir.split("/").length - b.dir.split("/").length || a.id.localeCompare(b.id);
}

/** Dirs (POSIX relPaths, "" = root) that directly contain a package.json. */
function findPackageJsonDirs(fileSet: ReadonlySet<string>): Set<string> {
  const dirs = new Set<string>();
  for (const rel of fileSet) {
    if (rel === "package.json") dirs.add("");
    else if (rel.endsWith("/package.json")) {
      dirs.add(rel.slice(0, -"/package.json".length));
    }
  }
  return dirs;
}

/** Top-level `packages/<name>` directories present in the file set. */
function findWorkspaceDirs(fileSet: ReadonlySet<string>): Set<string> {
  const dirs = new Set<string>();
  for (const rel of fileSet) {
    const parts = rel.split("/");
    if (parts.length >= 3 && parts[0] === "packages") {
      dirs.add(`packages/${parts[1]}`);
    }
  }
  return dirs;
}

function buildSurface(
  dir: string,
  projectName: string,
  packageJsonDirs: ReadonlySet<string>,
): DetectedSurface {
  const id = surfaceIdFor(dir);
  const name = surfaceNameFor(dir, projectName);
  const manifestRel = packageJsonDirs.has(dir)
    ? dir === ""
      ? "package.json"
      : `${dir}/package.json`
    : null;
  return { id, name, dir, manifestRel, entryPoints: [], files: [] };
}

function surfaceIdFor(dir: string): string {
  if (dir === "") return "root";
  return dir.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
}

function surfaceNameFor(dir: string, projectName: string): string {
  if (dir === "") return projectName;
  const last = dir.split("/").pop() ?? dir;
  return last.charAt(0).toUpperCase() + last.slice(1);
}

/** Is `rel` inside dir `dir` ("" matches everything)? */
function underDir(rel: string, dir: string): boolean {
  if (dir === "") return true;
  return rel === dir || rel.startsWith(dir + "/");
}

function dominantLanguage(
  files: string[],
  fileLanguage: Map<string, string>,
): string | undefined {
  const counts = new Map<string, number>();
  for (const rel of files) {
    const lang = fileLanguage.get(rel);
    if (!lang || NON_CODE.has(lang)) continue;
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

const NON_CODE = new Set(["json", "yaml", "toml", "markdown", "html", "css"]);

/**
 * Detect entry points for a surface: manifest `bin`/`main`/`exports` targets
 * plus conventionally-named files at the surface root or under `src/`.
 */
function detectEntryPoints(
  surface: DetectedSurface,
  fileSet: ReadonlySet<string>,
  fileMap: FileMap,
): EntryPoint[] {
  const found = new Map<string, EntryPoint>(); // keyed by file relPath

  // 1. From the manifest, if it exists.
  if (surface.manifestRel) {
    for (const rel of manifestEntryFiles(surface, fileSet, fileMap)) {
      found.set(rel, { file: rel, symbol: null });
    }
  }

  // 2. Conventionally-named files directly under the surface dir or its src/.
  const searchDirs = [surface.dir, joinRel(surface.dir, "src")];
  for (const rel of fileSet) {
    if (!surfaceOwns(rel, surface)) continue;
    const parentDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    if (!searchDirs.includes(parentDir)) continue;
    const base = rel.slice(rel.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    if (dot <= 0) continue;
    const stem = base.slice(0, dot);
    const ext = base.slice(dot);
    if (ENTRY_BASENAMES.includes(stem) && ENTRY_EXTS.includes(ext)) {
      if (!found.has(rel)) found.set(rel, { file: rel, symbol: null });
    }
  }

  return [...found.values()].sort((a, b) => a.file.localeCompare(b.file));
}

/** A surface "owns" a file if it's the file's assigned surface (by prefix). */
function surfaceOwns(rel: string, surface: DetectedSurface): boolean {
  return underDir(rel, surface.dir);
}

/** Resolve manifest `bin`/`main`/`exports` string targets to in-repo files. */
function manifestEntryFiles(
  surface: DetectedSurface,
  fileSet: ReadonlySet<string>,
  fileMap: FileMap,
): string[] {
  if (!surface.manifestRel) return [];
  const entry = fileMap.get(surface.manifestRel);
  if (!entry) return [];
  let pkg: {
    bin?: string | Record<string, string>;
    main?: string;
    module?: string;
    exports?: unknown;
  };
  try {
    pkg = JSON.parse(entry.content);
  } catch {
    return [];
  }

  const raw = new Set<string>();
  if (typeof pkg.main === "string") raw.add(pkg.main);
  if (typeof pkg.module === "string") raw.add(pkg.module);
  if (typeof pkg.bin === "string") raw.add(pkg.bin);
  else if (pkg.bin && typeof pkg.bin === "object") {
    for (const v of Object.values(pkg.bin)) if (typeof v === "string") raw.add(v);
  }
  collectExportTargets(pkg.exports, raw);

  const out: string[] = [];
  for (const target of raw) {
    const rel = resolveManifestTarget(surface.dir, target, fileSet);
    if (rel) out.push(rel);
  }
  return out;
}

function collectExportTargets(exp: unknown, into: Set<string>): void {
  if (typeof exp === "string") {
    into.add(exp);
  } else if (exp && typeof exp === "object") {
    for (const v of Object.values(exp as Record<string, unknown>)) {
      collectExportTargets(v, into);
    }
  }
}

/**
 * A manifest `bin`/`main` target usually points at compiled `dist/*.js`, which
 * we don't walk. Map it back to a likely source file by trying the literal
 * path, then swapping `dist/`→`src/` and `.js`→`.ts`.
 */
function resolveManifestTarget(
  surfaceDir: string,
  target: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const clean = target.replace(/^\.\//, "");
  const direct = joinRel(surfaceDir, clean);
  if (fileSet.has(direct)) return direct;

  const srcGuess = clean.replace(/^dist\//, "src/").replace(/\.js$/, ".ts");
  const srcRel = joinRel(surfaceDir, srcGuess);
  if (fileSet.has(srcRel)) return srcRel;

  // Also try plain `.js`→`.ts` without the dist/src swap.
  const tsGuess = clean.replace(/\.js$/, ".ts");
  const tsRel = joinRel(surfaceDir, tsGuess);
  if (fileSet.has(tsRel)) return tsRel;

  return null;
}

function joinRel(dir: string, sub: string): string {
  if (dir === "") return sub;
  if (sub === "") return dir;
  return `${dir}/${sub}`;
}

/** Project the internal surface to the emitted `Surface` shape. */
export function toSurface(s: DetectedSurface, chapterIds: string[]): Surface {
  return {
    id: s.id,
    name: s.name,
    role: s.role,
    path: s.dir === "" ? "." : s.dir,
    language: s.language,
    entryPoints: s.entryPoints,
    chapterIds,
  };
}
