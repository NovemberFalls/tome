/**
 * Deterministic campus floor-plan emission. No LLM, no `node:`.
 *
 * One `FloorMap` (`scope:"campus"`) with one node per surface (`kind:"building"`)
 * linked to that surface's opening chapter. Edges:
 *   - "supply" lines between surfaces when cross-surface import edges exist;
 *   - otherwise, per-surface "flow" edges from the building to its first
 *     subsystem department (so a single-surface repo still shows movement).
 *
 * Every referenced node id exists; every `chapterId` is a real chapter id.
 */

import type { FloorMap, MapNode, MapEdge } from "@tome/shared";
import type { DetectedSurface } from "./entrypoints.js";

const GRID_COLS = 3;
const CELL_W = 240;
const CELL_H = 180;
const NODE_W = 200;
const NODE_H = 120;
const GAP_X = 80;
const GAP_Y = 80;

export interface BuildMapInput {
  surfaces: DetectedSurface[];
  /** surfaceId → opening chapter id. */
  openingChapterId: Map<string, string>;
  /** surfaceId → ordered subsystem chapters. */
  subsystemChapters: Map<string, { dir: string; chapterId: string }[]>;
  /** relPath → surfaceId, to detect cross-surface edges. */
  fileSurface: Map<string, string>;
  /** Resolved relative import edges from the graph pass. */
  resolvedEdges: { from: string; to: string; weight: number }[];
}

export function buildCampusMap(input: BuildMapInput): FloorMap {
  const { surfaces, openingChapterId } = input;
  const nodes: MapNode[] = [];
  const nodeIds = new Set<string>();

  // One building per surface, laid on a simple grid.
  surfaces.forEach((s, i) => {
    const col = i % GRID_COLS;
    const row = Math.floor(i / GRID_COLS);
    const id = `b-${s.id}`;
    nodes.push({
      id,
      label: s.name,
      kind: "building",
      x: col * (CELL_W + GAP_X),
      y: row * (CELL_H + GAP_Y),
      w: NODE_W,
      h: NODE_H,
      chapterId: openingChapterId.get(s.id),
      surfaceId: s.id,
    });
    nodeIds.add(id);
  });

  const edges: MapEdge[] = [];
  let edgeSeq = 0;
  const nextEdgeId = () => `me-${++edgeSeq}`;

  // 1. Cross-surface supply lines from import edges.
  const crossPairs = crossSurfacePairs(input);
  for (const [fromSurf, toSurf, weight] of crossPairs) {
    const from = `b-${fromSurf}`;
    const to = `b-${toSurf}`;
    if (!nodeIds.has(from) || !nodeIds.has(to)) continue;
    edges.push({
      id: nextEdgeId(),
      from,
      to,
      label: weight > 1 ? `${weight} supply lines` : "supplies",
      kind: "supply",
    });
  }

  // 2. If no cross-surface lines exist, add a flow edge from each building to
  //    its first subsystem department (rendered as a small department node).
  if (edges.length === 0) {
    surfaces.forEach((s, i) => {
      const subs = input.subsystemChapters.get(s.id) ?? [];
      const first = subs[0];
      if (!first) return;
      const deptId = `d-${s.id}-0`;
      const buildingNode = nodes.find((n) => n.id === `b-${s.id}`)!;
      nodes.push({
        id: deptId,
        label: first.dir,
        kind: "department",
        x: buildingNode.x,
        y: buildingNode.y + NODE_H + GAP_Y,
        w: NODE_W,
        h: NODE_H,
        chapterId: first.chapterId,
        surfaceId: s.id,
      });
      nodeIds.add(deptId);
      edges.push({
        id: nextEdgeId(),
        from: `b-${s.id}`,
        to: deptId,
        label: "first department",
        kind: "flow",
      });
    });
  }

  return {
    id: "campus",
    title: "The campus",
    scope: "campus",
    nodes,
    edges,
  };
}

/** Distinct (fromSurface, toSurface, totalWeight) pairs from import edges. */
function crossSurfacePairs(
  input: BuildMapInput,
): [string, string, number][] {
  const { fileSurface, resolvedEdges } = input;
  const weights = new Map<string, number>(); // "from\0to"
  for (const e of resolvedEdges) {
    const fs = fileSurface.get(e.from);
    const ts = fileSurface.get(e.to);
    if (!fs || !ts || fs === ts) continue;
    const key = `${fs} ${ts}`;
    weights.set(key, (weights.get(key) ?? 0) + e.weight);
  }
  return [...weights.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, w]) => {
      const [from, to] = key.split(" ") as [string, string];
      return [from, to, w] as [string, string, number];
    });
}
