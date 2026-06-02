/**
 * Dependency-graph construction. Deterministic, no LLM, no `node:`.
 *
 * Nodes  = in-repo source files (`type:"file"`), tagged with their surface and
 *          per-file metrics (loc, fanIn, fanOut).
 * Edges  = resolved relative imports (`type:"import"`), weighted by how many
 *          times one file imports another.
 *
 * fanOut(n) = distinct files n imports; fanIn(n) = distinct files importing n.
 */

import type { DependencyGraph, GraphNode, GraphEdge } from "@tome/shared";
import type { ClassifiedImport } from "./imports.js";

export interface FileImports {
  /** Importing file relPath (POSIX). */
  from: string;
  imports: ClassifiedImport[];
}

export interface BuildGraphInput {
  /** All source-file relPaths that are graph nodes. */
  sourceFiles: string[];
  /** relPath → LOC. */
  loc: Map<string, number>;
  /** relPath → surfaceId. */
  fileSurface: Map<string, string>;
  /** Per-file classified imports. */
  fileImports: FileImports[];
}

export interface BuiltGraph {
  graph: DependencyGraph;
  /** from → to → weight, exposed so the map pass can find cross-surface lines. */
  resolvedEdges: { from: string; to: string; weight: number }[];
}

export function buildGraph(input: BuildGraphInput): BuiltGraph {
  const { sourceFiles, loc, fileSurface, fileImports } = input;
  const nodeSet = new Set(sourceFiles);

  // Aggregate resolved relative edges with weights (dedupe per from→to).
  const edgeWeights = new Map<string, number>(); // key "from\0to"
  const fanOut = new Map<string, Set<string>>();
  const fanIn = new Map<string, Set<string>>();

  for (const { from, imports } of fileImports) {
    if (!nodeSet.has(from)) continue;
    for (const imp of imports) {
      if (imp.kind !== "relative" || !imp.resolved) continue;
      const to = imp.resolved;
      if (!nodeSet.has(to) || to === from) continue;
      const key = `${from} ${to}`;
      edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + 1);
      addTo(fanOut, from, to);
      addTo(fanIn, to, from);
    }
  }

  const nodes: GraphNode[] = sourceFiles
    .slice()
    .sort()
    .map((rel) => ({
      id: rel,
      label: basename(rel),
      type: "file" as const,
      surfaceId: fileSurface.get(rel),
      metrics: {
        loc: loc.get(rel) ?? 0,
        fanIn: fanIn.get(rel)?.size ?? 0,
        fanOut: fanOut.get(rel)?.size ?? 0,
      },
    }));

  const edges: GraphEdge[] = [];
  const resolvedEdges: { from: string; to: string; weight: number }[] = [];
  for (const [key, weight] of [...edgeWeights.entries()].sort(byKey)) {
    const [from, to] = key.split(" ") as [string, string];
    edges.push({ from, to, type: "import", weight });
    resolvedEdges.push({ from, to, weight });
  }

  return { graph: { nodes, edges }, resolvedEdges };
}

function addTo(map: Map<string, Set<string>>, key: string, val: string): void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(val);
}

function byKey(a: [string, number], b: [string, number]): number {
  return a[0].localeCompare(b[0]);
}

function basename(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i === -1 ? rel : rel.slice(i + 1);
}
