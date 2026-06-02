/**
 * Manifest detection, parsing, and reconstruction. Deterministic, no LLM, no
 * `node:`.
 *
 * - JS/TS (`package.json`) is fully implemented.
 * - The shape is structured so a pyproject / Cargo parser can slot in: add a
 *   detector + a parse function and register it. Only JS/TS is required for v1.
 *
 * When a surface has no manifest file, we RECONSTRUCT one from the bare imports
 * seen in that surface's files — each reconstructed dependency carries the
 * `importedAs` specifiers, `file:line` evidence, and a confidence flag.
 *
 * `package.json` content comes from the read-once `FileMap` (no fs reads here).
 */

import type { Manifest, ManifestDependency, Confidence } from "@tome/shared";
import type { ClassifiedImport } from "./imports.js";
import type { FileMap } from "./walk.js";

/** A bare import occurrence tagged with where it was seen. */
export interface BareImportOccurrence {
  /** Distribution/package name (already reduced). */
  packageName: string;
  /** The literal specifier as written. */
  spec: string;
  /** Importing file relPath (POSIX). */
  fromRel: string;
  line: number;
}

/**
 * Parse a real `package.json` (by relPath, from the FileMap) into a Manifest.
 * Returns null if the file is missing or unparseable.
 */
export function parsePackageJson(
  fileMap: FileMap,
  relPath: string,
  surfaceId: string | undefined,
): Manifest | null {
  const entry = fileMap.get(relPath);
  if (!entry) return null;
  let json: unknown;
  try {
    json = JSON.parse(entry.content);
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null) return null;

  const pkg = json as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };

  const deps: ManifestDependency[] = [];
  collectDeps(pkg.dependencies, deps);
  collectDeps(pkg.devDependencies, deps);
  collectDeps(pkg.peerDependencies, deps);

  return {
    surfaceId,
    ecosystem: "npm",
    existed: true,
    path: relPath,
    dependencies: deps.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function collectDeps(
  src: Record<string, string> | undefined,
  out: ManifestDependency[],
): void {
  if (!src) return;
  for (const [name, version] of Object.entries(src)) {
    // De-dup: dependencies wins over devDependencies if both list it.
    if (out.some((d) => d.name === name)) continue;
    out.push({
      name,
      version: version ?? null,
      importedAs: [name],
      confidence: "high",
    });
  }
}

/**
 * Reconstruct a Manifest for a surface that has NO `package.json`, using the
 * bare imports observed in its files. Each dependency lists the specifiers it
 * was `importedAs`, `file:line` evidence, and a confidence:
 *   - "high"   the specifier is an unambiguous bare module name.
 *   - "low"    the specifier looks unusual (scoped without subpath collisions,
 *              or a single-segment name that could also be a path alias).
 */
export function reconstructManifest(
  surfaceId: string | undefined,
  occurrences: BareImportOccurrence[],
): Manifest {
  const byPackage = new Map<
    string,
    { importedAs: Set<string>; evidence: string[]; specs: Set<string> }
  >();

  for (const occ of occurrences) {
    let agg = byPackage.get(occ.packageName);
    if (!agg) {
      agg = { importedAs: new Set(), evidence: [], specs: new Set() };
      byPackage.set(occ.packageName, agg);
    }
    agg.importedAs.add(occ.packageName);
    agg.specs.add(occ.spec);
    agg.evidence.push(`${occ.fromRel}:${occ.line}`);
  }

  const dependencies: ManifestDependency[] = [];
  for (const [name, agg] of byPackage) {
    dependencies.push({
      name,
      version: null,
      importedAs: [...agg.importedAs].sort(),
      evidence: dedupeSorted(agg.evidence),
      confidence: confidenceFor(name, agg.specs),
    });
  }
  dependencies.sort((a, b) => a.name.localeCompare(b.name));

  return {
    surfaceId,
    ecosystem: "npm",
    existed: false,
    dependencies,
  };
}

/**
 * Confidence that a reconstructed name is a real external package. A scoped
 * name (`@scope/pkg`) or a name imported with a subpath (`pkg/sub`) is a strong
 * bare-import signal → "high". A plain single-segment name with no subpath is
 * still likely external but could be a path alias the build resolves → "low".
 */
function confidenceFor(name: string, specs: Set<string>): Confidence {
  if (name.startsWith("@")) return "high";
  const hasSubpath = [...specs].some((s) => s.includes("/"));
  if (hasSubpath) return "high";
  return "low";
}

function dedupeSorted(items: string[]): string[] {
  return [...new Set(items)].sort();
}

/** Collect bare-import occurrences from classified imports of a file. */
export function bareOccurrences(
  fromRel: string,
  imports: ClassifiedImport[],
): BareImportOccurrence[] {
  const out: BareImportOccurrence[] = [];
  for (const imp of imports) {
    if (imp.kind === "bare" && imp.packageName) {
      out.push({
        packageName: imp.packageName,
        spec: imp.spec,
        fromRel,
        line: imp.line,
      });
    }
  }
  return out;
}

/** Build the POSIX relPath of a surface's package.json. */
export function packageJsonRel(surfaceDir: string): string {
  return surfaceDir === "" ? "package.json" : `${surfaceDir}/package.json`;
}
