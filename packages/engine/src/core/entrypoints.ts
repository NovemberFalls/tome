/**
 * Surface (business branch) + entry-point detection. Deterministic, no LLM, no
 * `node:`.
 *
 * A surface is one "branch" of the business — a deployable/runnable unit. We
 * detect surfaces in priority order:
 *   1. Every directory with its own `package.json` (a real, declared unit).
 *   2. Every directory with a `pubspec.yaml` (Flutter/Dart app).
 *   3. Every directory with a Chrome-extension `manifest.json` (manifest_version field).
 *   4. A directory with a bare `index.html` and no other manifest (static site).
 *   5. Top-level `packages/<name>` dirs (monorepo workspaces) lacking a manifest.
 *   6. If nothing yields a surface, one surface rooted at the repo itself.
 *
 * Entry points per surface = `bin`/`main`/`exports` from its manifest (if any),
 * plus conventionally-named files (`index.*`, `main.*`, `server.*`, `app.*`,
 * `cli.*`) found directly under the surface dir or its `src/`.
 *
 * Flutter surfaces get `lib/main.dart` as their entry point when present.
 * Chrome-extension surfaces get `background.js`/`service_worker` when present.
 * Static-site surfaces get `index.html` as their entry point.
 *
 * Manifest content comes from the read-once `FileMap` (no fs reads here).
 */

import type { EntryPoint, Pillar, Surface } from "@tome/shared";
import type { WalkedFile, FileMap } from "./walk.js";

/** Internal surface descriptor (richer than the emitted `Surface`). */
export interface DetectedSurface {
  id: string;
  name: string;
  role?: string;
  /**
   * Which business division this surface belongs to. Computed deterministically
   * by `classifyPillar()` — see that function's JSDoc for the full rules.
   */
  pillar?: Pillar;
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
  const pubspecDirs = findPubspecDirs(fileSet);
  const chromeExtDirs = findChromeExtDirs(fileSet, fileMap);
  const staticSiteDirs = findStaticSiteDirs(fileSet, packageJsonDirs, pubspecDirs, chromeExtDirs);

  // Candidate surface dirs: every dir holding a package.json, pubspec.yaml,
  // chrome extension manifest.json, a bare index.html static site, plus packages/*.
  const surfaceDirs = new Set<string>(packageJsonDirs);
  for (const d of pubspecDirs) surfaceDirs.add(d);
  for (const d of chromeExtDirs) surfaceDirs.add(d);
  for (const d of staticSiteDirs) surfaceDirs.add(d);
  for (const wsDir of findWorkspaceDirs(fileSet)) surfaceDirs.add(wsDir);

  let surfaces: DetectedSurface[];
  if (surfaceDirs.size === 0) {
    surfaces = [buildSurface("", projectName, packageJsonDirs, pubspecDirs, chromeExtDirs, staticSiteDirs)];
  } else {
    // Sort longest-dir-first so nested package dirs claim their files before
    // an ancestor surface does (file→surface assignment below is greedy).
    const sorted = [...surfaceDirs].sort(
      (a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b),
    );
    surfaces = sorted.map((dir) =>
      buildSurface(dir, projectName, packageJsonDirs, pubspecDirs, chromeExtDirs, staticSiteDirs),
    );
  }

  // Classify each surface into a business pillar (frontend | backend).
  // Done here, before file assignment, because classifyPillar only needs the
  // fileSet (for src-tauri/ detection) and fileMap (for package.json deps) —
  // both of which are available now.
  for (const s of surfaces) {
    s.pillar = classifyPillar(s, fileSet, fileMap);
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

/** Dirs that directly contain a `pubspec.yaml` (Flutter/Dart apps). */
function findPubspecDirs(fileSet: ReadonlySet<string>): Set<string> {
  const dirs = new Set<string>();
  for (const rel of fileSet) {
    if (rel === "pubspec.yaml") dirs.add("");
    else if (rel.endsWith("/pubspec.yaml")) {
      dirs.add(rel.slice(0, -"/pubspec.yaml".length));
    }
  }
  return dirs;
}

/**
 * Dirs that contain a Chrome-extension `manifest.json` (identified by the
 * presence of a `manifest_version` key). We parse lightly — no full schema
 * validation. Returns the dirs, not the files.
 */
function findChromeExtDirs(
  fileSet: ReadonlySet<string>,
  fileMap: FileMap,
): Set<string> {
  const dirs = new Set<string>();
  for (const rel of fileSet) {
    if (rel !== "manifest.json" && !rel.endsWith("/manifest.json")) continue;
    const entry = fileMap.get(rel);
    if (!entry || !entry.content) continue;
    try {
      const parsed = JSON.parse(entry.content) as Record<string, unknown>;
      if (typeof parsed.manifest_version === "number") {
        const dir = rel === "manifest.json" ? "" : rel.slice(0, -"/manifest.json".length);
        dirs.add(dir);
      }
    } catch {
      // Malformed JSON — skip.
    }
  }
  return dirs;
}

/**
 * Dirs that look like static sites: they have an `index.html` but no
 * `package.json`, `pubspec.yaml`, or chrome-extension `manifest.json` in the
 * same dir. We only look at the top level of each candidate dir (not recursive)
 * to avoid matching framework templates inside larger surfaces.
 *
 * We only consider top-level dirs (1 path segment) and the root to keep this
 * from matching every sub-directory with an index.html.
 */
function findStaticSiteDirs(
  fileSet: ReadonlySet<string>,
  packageJsonDirs: ReadonlySet<string>,
  pubspecDirs: ReadonlySet<string>,
  chromeExtDirs: ReadonlySet<string>,
): Set<string> {
  const dirs = new Set<string>();
  for (const rel of fileSet) {
    if (rel !== "index.html" && !rel.endsWith("/index.html")) continue;
    const dir = rel === "index.html" ? "" : rel.slice(0, -"/index.html".length);
    // Only top-level dirs (one segment) or root.
    if (dir.includes("/")) continue;
    // Don't double-count dirs already claimed by other manifest types.
    if (packageJsonDirs.has(dir) || pubspecDirs.has(dir) || chromeExtDirs.has(dir)) continue;
    dirs.add(dir);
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
  pubspecDirs: ReadonlySet<string>,
  chromeExtDirs: ReadonlySet<string>,
  staticSiteDirs: ReadonlySet<string>,
): DetectedSurface {
  const id = surfaceIdFor(dir);
  const name = surfaceNameFor(dir, projectName);
  const manifestRel = packageJsonDirs.has(dir)
    ? dir === ""
      ? "package.json"
      : `${dir}/package.json`
    : null;

  let role: string | undefined;
  if (pubspecDirs.has(dir)) role = "flutter";
  else if (chromeExtDirs.has(dir)) role = "chrome-extension";
  else if (staticSiteDirs.has(dir)) role = "static-site";

  return { id, name, role, dir, manifestRel, entryPoints: [], files: [] };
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

// ── Pillar classification ─────────────────────────────────────────────────────
//
// Rules (deterministic, no LLM):
//
//  1. role "flutter"          → frontend  (mobile app)
//  2. role "chrome-extension" → frontend  (browser extension)
//  3. role "static-site"      → frontend  (web / marketing site)
//  4. role undefined, has src-tauri/ dir  → frontend  (Tauri desktop app)
//  5. role undefined, frontend framework/bundler in deps/devDeps
//       (vite, webpack, react, vue, svelte, @tauri-apps/*, next) → frontend
//  6. role undefined, has index.html + package.json with bundler entry → frontend
//  7. role undefined, server framework in deps
//       (express, fastify, koa, hapi) → backend
//  8. role undefined, entry file named server.js / server.ts → backend
//  9. Ambiguous / unknown → backend  (servers are the safe default)
//
// Example mapping for a typical multi-surface monorepo (6 surfaces):
//   app/frontend          → frontend  (Tauri: @tauri-apps + vite, has src-tauri/)
//   mobile                → frontend  (flutter)
//   landing               → frontend  (static-site)
//   browser-extension     → frontend  (chrome-extension)
//   app/backend           → backend   (express)
//   payments-server       → backend   (express)

/** Dep names that signal a frontend bundler or framework. */
const FRONTEND_DEPS = new Set([
  "vite",
  "webpack",
  "webpack-cli",
  "@webpack-cli/generators",
  "react",
  "react-dom",
  "vue",
  "@vue/core",
  "svelte",
  "next",
  "nuxt",
  "gatsby",
  "astro",
  "parcel",
  "@tauri-apps/api",
  "@tauri-apps/cli",
  "@tauri-apps/tauri",
]);

/** Dep names that signal a server-side framework. */
const BACKEND_DEPS = new Set([
  "express",
  "fastify",
  "koa",
  "hapi",
  "@hapi/hapi",
  "restify",
  "http",
  "https",
]);

/**
 * Classify a `DetectedSurface` into a business pillar ("frontend" | "backend").
 *
 * This is called AFTER `buildSurface` has set `role` and AFTER we know the
 * `fileSet` (for `src-tauri/` detection). The `fileMap` is needed to read the
 * surface's `package.json` dependencies when `role` is undefined.
 *
 * See the constant-block above for the full decision rules.
 */
export function classifyPillar(
  surface: DetectedSurface,
  fileSet: ReadonlySet<string>,
  fileMap: FileMap,
): Pillar {
  // Rules 1-3: explicit role.
  if (surface.role === "flutter") return "frontend";
  if (surface.role === "chrome-extension") return "frontend";
  if (surface.role === "static-site") return "frontend";

  // Rule 4: Tauri desktop — a src-tauri/ dir under the surface root.
  const srcTauriDir = joinRel(surface.dir, "src-tauri");
  // Check if any file lives under src-tauri/.
  for (const rel of fileSet) {
    if (rel.startsWith(srcTauriDir + "/") || rel === srcTauriDir) {
      return "frontend";
    }
  }

  // Rules 5, 7, 8: inspect package.json deps/devDeps (if we have one).
  if (surface.manifestRel) {
    const entry = fileMap.get(surface.manifestRel);
    if (entry && entry.content) {
      let pkg: {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        main?: string;
      };
      try {
        pkg = JSON.parse(entry.content) as typeof pkg;
      } catch {
        // Malformed package.json — fall through to default.
        return "backend";
      }

      const allDeps = [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ];

      // Rule 5: frontend framework/bundler.
      for (const dep of allDeps) {
        if (FRONTEND_DEPS.has(dep) || dep.startsWith("@tauri-apps/")) {
          return "frontend";
        }
      }

      // Rule 7: server framework.
      for (const dep of allDeps) {
        if (BACKEND_DEPS.has(dep)) return "backend";
      }

      // Rule 8: entry file named server.* at the surface root.
      if (typeof pkg.main === "string") {
        const mainBase = pkg.main.split("/").pop() ?? "";
        if (mainBase.startsWith("server.") || mainBase.startsWith("app.")) {
          return "backend";
        }
      }
    }
  }

  // Rule 6: bare index.html (no package.json but has an index.html + surface is
  // not already identified as static-site by role — a belt-and-suspenders check).
  const indexHtml = joinRel(surface.dir, "index.html");
  if (fileSet.has(indexHtml)) return "frontend";

  // Rule 9: default — backend is the safe default.
  return "backend";
}

/**
 * Detect entry points for a surface: manifest `bin`/`main`/`exports` targets
 * plus conventionally-named files at the surface root or under `src/`.
 *
 * Flutter surfaces: `lib/main.dart` is the canonical entry point.
 * Chrome-extension surfaces: `background.js` or the `service_worker` target
 *   from `manifest.json`.
 * Static-site surfaces: `index.html`.
 */
function detectEntryPoints(
  surface: DetectedSurface,
  fileSet: ReadonlySet<string>,
  fileMap: FileMap,
): EntryPoint[] {
  const found = new Map<string, EntryPoint>(); // keyed by file relPath

  // ── Flutter surfaces ───────────────────────────────────────────────────────
  if (surface.role === "flutter") {
    const mainDart = joinRel(surface.dir, "lib/main.dart");
    if (fileSet.has(mainDart)) found.set(mainDart, { file: mainDart, symbol: null });
    return [...found.values()];
  }

  // ── Chrome-extension surfaces ──────────────────────────────────────────────
  if (surface.role === "chrome-extension") {
    const manifestRel = joinRel(surface.dir, "manifest.json");
    const entry = fileMap.get(manifestRel);
    if (entry && entry.content) {
      try {
        const parsed = JSON.parse(entry.content) as {
          background?: { service_worker?: string; scripts?: string[] };
          content_scripts?: Array<{ js?: string[] }>;
        };
        const sw = parsed.background?.service_worker;
        if (sw) {
          const rel = joinRel(surface.dir, sw);
          if (fileSet.has(rel)) found.set(rel, { file: rel, symbol: null });
        }
        for (const s of parsed.background?.scripts ?? []) {
          const rel = joinRel(surface.dir, s);
          if (fileSet.has(rel)) found.set(rel, { file: rel, symbol: null });
        }
      } catch { /* malformed manifest — fall through */ }
    }
    // Fallback: background.js convention.
    const bgJs = joinRel(surface.dir, "background.js");
    if (!found.size && fileSet.has(bgJs)) found.set(bgJs, { file: bgJs, symbol: null });
    return [...found.values()];
  }

  // ── Static-site surfaces ───────────────────────────────────────────────────
  if (surface.role === "static-site") {
    const indexHtml = joinRel(surface.dir, "index.html");
    if (fileSet.has(indexHtml)) found.set(indexHtml, { file: indexHtml, symbol: null });
    return [...found.values()];
  }

  // ── JS/TS surfaces (package.json or workspace dir) ─────────────────────────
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
    pillar: s.pillar,
    path: s.dir === "" ? "." : s.dir,
    language: s.language,
    entryPoints: s.entryPoints,
    chapterIds,
  };
}
