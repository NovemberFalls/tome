/**
 * Deterministic business floor-plan emission — graph-driven map set.
 *
 * Emits an array of `FloorMap` objects (bundle.maps):
 *
 *   1. OVERVIEW MAP  id:"business", scope:"business"
 *      - One `kind:"branch"` node per surface, with `mapId` pointing at its
 *        detail map so the viewer can drill in.
 *      - No inter-branch edges (there are no cross-app import edges; faking
 *        them would be dishonest).
 *      - Exception: if there is only ONE surface, the overview is skipped and
 *        the single branch's flow map becomes the default directly.
 *
 *   2. PER-BRANCH FLOW MAPS  id:"branch-<surfaceId>", scope:"surface"
 *      - Nodes: one `kind:"entrypoint"` node for the opening chapter, plus
 *        one `kind:"department"` node per subsystem chapter.
 *      - Edges: inter-chapter import dependencies aggregated from the
 *        file-level graph (kind:"depends", weight = summed file-edge weights).
 *        Direction = importer → imported.
 *      - Layout: deterministic layered (topological) layout, entrance at the
 *        top (lowest y). Longest-path layering; cycles broken by stable id
 *        tie-break. x/y are pre-computed; the viewer auto-fits via viewBox.
 *      - Degenerate: 1-chapter surface → just the entrypoint node, no edges.
 *
 * No LLM, no `node:`.
 */

import type { FloorMap, MapNode, MapEdge, Pillar } from "@tome/shared";
import type { DetectedSurface } from "./entrypoints.js";

// ── Layout constants ────────────────────────────────────────────────────────

const NODE_W = 200;
const NODE_H = 120;
const GAP_X = 80;
const GAP_Y = 80;

/** Horizontal spacing between nodes in the same layer. */
const LAYER_GAP_Y = NODE_H + GAP_Y;
/** Vertical spacing between layers (rows). */
const COL_GAP_X = NODE_W + GAP_X;

// ── Public interface ─────────────────────────────────────────────────────────

export interface BuildMapInput {
  surfaces: DetectedSurface[];
  /** The business/project name — used as the overview map title. */
  businessName: string;
  /** surfaceId → opening chapter id. */
  openingChapterId: Map<string, string>;
  /** surfaceId → ordered subsystem chapters. */
  subsystemChapters: Map<string, { dir: string; chapterId: string }[]>;
  /** relPath → surfaceId, to restrict graph edges per surface. */
  fileSurface: Map<string, string>;
  /** Resolved relative import edges from the graph pass. */
  resolvedEdges: { from: string; to: string; weight: number }[];
  /** relPath → chapterId, derived from chapter build (for edge aggregation). */
  fileChapter: Map<string, string>;
}

/**
 * Build the full map set: one overview (business) map + one per-branch flow
 * map per surface. Returns an array ready for `bundle.maps`.
 */
export function buildMapSet(input: BuildMapInput): FloorMap[] {
  const { surfaces, businessName } = input;
  const maps: FloorMap[] = [];

  // Build per-branch flow maps first (the overview links to them).
  const branchMaps: FloorMap[] = surfaces.map((s) =>
    buildBranchFlowMap(s, input),
  );

  if (surfaces.length === 1) {
    // Single-surface: skip the pointless 1-box overview; the branch flow map IS
    // the cover default. Return only the branch map (id:"branch-<id>").
    maps.push(...branchMaps);
  } else {
    // Multi-surface: emit the overview first, then each branch map.
    maps.push(buildOverviewMap(surfaces, businessName, branchMaps));
    maps.push(...branchMaps);
  }

  return maps;
}

/**
 * Legacy shim: the single `buildBusinessMap` the scan pipeline currently calls.
 * Retained so `scan.ts` can be updated separately. Returns only the overview
 * (or the single branch map for 1-surface repos). The full set is in
 * `buildMapSet`.
 *
 * @deprecated Use `buildMapSet` directly and pass the full array to the bundle.
 */
export function buildBusinessMap(input: BuildMapInput): FloorMap {
  const maps = buildMapSet(input);
  // The overview (or the single branch map) is always first.
  return maps[0]!;
}

// ── Overview map ─────────────────────────────────────────────────────────────
//
// Layout strategy (2-level pillar grouping):
//
//   The canvas is divided into two vertical columns: Frontend (left) and
//   Backend (right). Each column has a "pillar" header node at the top,
//   followed by the branch nodes for that pillar stacked below it.
//
//   Column centres:
//     Frontend column: x = 0
//     Backend  column: x = PILLAR_COL_GAP  (e.g. 400px to the right)
//
//   Within each column, the pillar header sits at y=0, then branch nodes
//   start at y = PILLAR_H + GAP_Y and are stacked PILLAR_BRANCH_GAP_Y apart.
//
//   All nodes use a fixed width (NODE_W). The pillar header node is taller
//   (PILLAR_H) to visually distinguish it from branch nodes.
//
//   "contains" edges connect each pillar node to every one of its branches.
//   These are the ONLY edges in the overview map (no cross-app import lines
//   — fabricating supply lines is dishonest per the project rules).
//
//   Graceful degradation:
//     - If only one pillar has surfaces (all frontend or all backend), only
//       that pillar node is emitted — the empty pillar is omitted entirely.
//     - If there is only one surface total, `buildMapSet` already skips the
//       overview (returns only the branch flow map), so `buildOverviewMap` is
//       never called for single-surface repos.

const PILLAR_W = NODE_W;
const PILLAR_H = 80;
/** Horizontal distance between the two pillar column centres. */
const PILLAR_COL_GAP = NODE_W + GAP_X * 3;
/** Vertical gap between the pillar header and its first branch node. */
const PILLAR_TO_BRANCH_GAP_Y = PILLAR_H + GAP_Y;
/** Vertical gap between consecutive branch nodes in a column. */
const BRANCH_STACK_GAP_Y = NODE_H + GAP_Y;

function buildOverviewMap(
  surfaces: DetectedSurface[],
  businessName: string,
  branchMaps: FloorMap[],
): FloorMap {
  const title = businessName || "The business";
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];

  // Partition surfaces by pillar. Surfaces without a pillar default to backend
  // (same rule as classifyPillar's final fallback).
  const byPillar = new Map<Pillar, DetectedSurface[]>([
    ["frontend", []],
    ["backend", []],
  ]);
  for (const s of surfaces) {
    const p: Pillar = s.pillar ?? "backend";
    byPillar.get(p)!.push(s);
  }

  // Emit columns for non-empty pillars only.
  // Frontend is always the left column (x=0); Backend is to the right.
  const pillarOrder: Pillar[] = ["frontend", "backend"];
  let colIndex = 0;
  let edgeSeq = 0;

  for (const pillar of pillarOrder) {
    const group = byPillar.get(pillar)!;
    if (group.length === 0) continue; // skip empty pillar column

    const colX = colIndex * PILLAR_COL_GAP;
    colIndex++;

    // Pillar header node.
    const pillarNodeId = `pillar-${pillar}`;
    const pillarLabel = pillar === "frontend" ? "Frontend" : "Backend";
    nodes.push({
      id: pillarNodeId,
      label: pillarLabel,
      kind: "pillar",
      pillar,
      x: colX,
      y: 0,
      w: PILLAR_W,
      h: PILLAR_H,
    });

    // Branch nodes stacked below the pillar header.
    group.forEach((s, rowIdx) => {
      const branchMap = branchMaps.find((m) => m.id === `branch-${s.id}`);
      const branchNodeId = `b-${s.id}`;
      nodes.push({
        id: branchNodeId,
        label: s.name,
        kind: "branch",
        pillar,
        x: colX,
        y: PILLAR_TO_BRANCH_GAP_Y + rowIdx * BRANCH_STACK_GAP_Y,
        w: NODE_W,
        h: NODE_H,
        surfaceId: s.id,
        // mapId links to the drill-in flow map for this branch.
        mapId: branchMap?.id,
      });

      // "contains" edge: pillar → branch.
      edges.push({
        id: `pce-${++edgeSeq}`,
        from: pillarNodeId,
        to: branchNodeId,
        kind: "contains",
      });
    });
  }

  return {
    id: "business",
    title,
    scope: "business",
    nodes,
    edges,
  };
}

// ── Per-branch flow map ───────────────────────────────────────────────────────

function buildBranchFlowMap(
  surface: DetectedSurface,
  input: BuildMapInput,
): FloorMap {
  const {
    openingChapterId,
    subsystemChapters,
    fileSurface,
    resolvedEdges,
    fileChapter,
  } = input;

  const epChapterId = openingChapterId.get(surface.id);
  const subs = subsystemChapters.get(surface.id) ?? [];

  // ── Build chapter nodes ────────────────────────────────────────────────────
  const epNodeId = `ep-${surface.id}`;
  // Map chapterId → node id.
  const chapterNodeId = new Map<string, string>();
  chapterNodeId.set(epChapterId ?? "", epNodeId);

  // All chapter ids for this surface, in order (opening first, then subsystems).
  const allChapterIds: string[] = [];
  if (epChapterId) allChapterIds.push(epChapterId);
  for (const s of subs) allChapterIds.push(s.chapterId);

  for (const { chapterId } of subs) {
    chapterNodeId.set(chapterId, `d-${surface.id}-${chapterId}`);
  }

  // ── Aggregate inter-chapter import edges ──────────────────────────────────
  // Only edges where BOTH endpoints belong to this surface and to DIFFERENT
  // chapters. Weight = sum of file-level edge weights.
  const edgeWeights = new Map<string, number>(); // "fromChId\0toChId"
  for (const e of resolvedEdges) {
    if (fileSurface.get(e.from) !== surface.id) continue;
    if (fileSurface.get(e.to) !== surface.id) continue;
    const fromCh = fileChapter.get(e.from);
    const toCh = fileChapter.get(e.to);
    if (!fromCh || !toCh || fromCh === toCh) continue;
    // Only include chapters we're actually rendering.
    if (!chapterNodeId.has(fromCh) || !chapterNodeId.has(toCh)) continue;
    const key = `${fromCh}\0${toCh}`;
    edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + e.weight);
  }

  // ── Layered layout ────────────────────────────────────────────────────────
  // Longest-path algorithm: layer 0 = nodes with no in-edges from within this
  // map (i.e. the entrance). Break cycles by stable id comparison.
  const layers = computeLayers(allChapterIds, edgeWeights, epChapterId ?? "");

  // Assign x/y per layer. Entrance (layer 0) at the top (y=0).
  // Within a layer, nodes are laid out horizontally centred.
  const positions = new Map<string, { x: number; y: number }>();
  for (const [layerIdx, layerChapters] of layers.entries()) {
    const totalWidth =
      layerChapters.length * NODE_W + (layerChapters.length - 1) * GAP_X;
    for (let i = 0; i < layerChapters.length; i++) {
      const ch = layerChapters[i]!;
      // Centre the layer horizontally at x=0.
      const x = -totalWidth / 2 + i * COL_GAP_X;
      const y = layerIdx * LAYER_GAP_Y;
      positions.set(ch, { x, y });
    }
  }

  // ── Emit nodes ─────────────────────────────────────────────────────────────
  const nodes: MapNode[] = [];

  if (epChapterId) {
    const pos = positions.get(epChapterId) ?? { x: 0, y: 0 };
    nodes.push({
      id: epNodeId,
      label: surface.name,
      kind: "entrypoint",
      x: pos.x,
      y: pos.y,
      w: NODE_W,
      h: NODE_H,
      chapterId: epChapterId,
      surfaceId: surface.id,
    });
  }

  for (const { dir, chapterId } of subs) {
    const nodeId = chapterNodeId.get(chapterId)!;
    const pos = positions.get(chapterId) ?? { x: 0, y: LAYER_GAP_Y };
    nodes.push({
      id: nodeId,
      label: dir,
      kind: "department",
      x: pos.x,
      y: pos.y,
      w: NODE_W,
      h: NODE_H,
      chapterId,
      surfaceId: surface.id,
    });
  }

  // ── Emit edges ─────────────────────────────────────────────────────────────
  const edges: MapEdge[] = [];
  let edgeSeq = 0;
  for (const [key, weight] of [...edgeWeights.entries()].sort()) {
    const [fromCh, toCh] = key.split("\0") as [string, string];
    const fromNodeId = chapterNodeId.get(fromCh);
    const toNodeId = chapterNodeId.get(toCh);
    if (!fromNodeId || !toNodeId) continue;
    edges.push({
      id: `bme-${surface.id}-${++edgeSeq}`,
      from: fromNodeId,
      to: toNodeId,
      label: weight > 1 ? `${weight} imports` : undefined,
      kind: "depends",
    });
  }

  return {
    id: `branch-${surface.id}`,
    title: surface.name,
    scope: "surface",
    surfaceId: surface.id,
    nodes,
    edges,
  };
}

// ── Layered layout algorithm ──────────────────────────────────────────────────

/**
 * Assign each chapter to a layer (0 = topmost / entrance). Uses longest-path
 * layering: each node's layer = 1 + max(layer of its predecessors). The
 * opening/entry chapter is forced to layer 0 even if it has no in-edges.
 * Cycles are broken by always processing nodes in stable alphabetical order
 * (a DAG approximation: when a cycle is detected the back-edge is ignored).
 */
function computeLayers(
  chapterIds: string[],
  edgeWeights: Map<string, number>,
  entranceChapterId: string,
): string[][] {
  if (chapterIds.length === 0) return [];

  // Build adjacency: fromCh → Set<toCh> (directed: importer → imported).
  const succ = new Map<string, Set<string>>();
  const pred = new Map<string, Set<string>>();
  for (const id of chapterIds) {
    succ.set(id, new Set());
    pred.set(id, new Set());
  }
  const chapterSet = new Set(chapterIds);
  for (const [key] of edgeWeights) {
    const [from, to] = key.split("\0") as [string, string];
    if (!chapterSet.has(from) || !chapterSet.has(to)) continue;
    succ.get(from)!.add(to);
    pred.get(to)!.add(from);
  }

  // Kahn's topological sort for layering (handles cycles: back-edges are
  // skipped, so cycles appear at the deepest reachable layer).
  const layer = new Map<string, number>();
  const inDeg = new Map<string, number>();
  for (const id of chapterIds) inDeg.set(id, pred.get(id)!.size);

  // Force entrance to layer 0.
  layer.set(entranceChapterId, 0);
  inDeg.set(entranceChapterId, 0);

  // Queue: nodes with in-degree 0, sorted for determinism.
  const ready: string[] = chapterIds
    .filter((id) => inDeg.get(id) === 0)
    .sort();

  while (ready.length > 0) {
    // Stable pop: always take the alphabetically smallest (deterministic).
    ready.sort();
    const id = ready.shift()!;
    const myLayer = layer.get(id) ?? 0;

    for (const next of [...succ.get(id)!].sort()) {
      // Longest-path: next node's layer = max(current, myLayer + 1).
      const cur = layer.get(next) ?? 0;
      layer.set(next, Math.max(cur, myLayer + 1));
      const newDeg = (inDeg.get(next) ?? 1) - 1;
      inDeg.set(next, newDeg);
      if (newDeg <= 0 && !layer.has(next)) {
        // Only add to ready if not yet layered (handles cycles by ignoring
        // back-edges — back-edge targets already have a layer assigned).
        ready.push(next);
      } else if (newDeg <= 0) {
        // Already layered (possibly by a longer path); may still need re-queue
        // if a longer path was discovered. We use a simple re-check instead of
        // a full Bellman-Ford: just ensure it's in the ready list.
        if (!ready.includes(next)) ready.push(next);
      }
    }
  }

  // Any remaining un-layered nodes (isolated or cycle tails) get the max+1 layer.
  const maxLayer = layer.size > 0 ? Math.max(...layer.values()) : 0;
  for (const id of chapterIds) {
    if (!layer.has(id)) layer.set(id, maxLayer + 1);
  }

  // Group by layer, sort within each layer alphabetically (deterministic).
  const layerCount = Math.max(...layer.values()) + 1;
  const result: string[][] = Array.from({ length: layerCount }, () => []);
  for (const id of chapterIds) {
    result[layer.get(id)!]!.push(id);
  }
  for (const grp of result) grp.sort();

  return result.filter((grp) => grp.length > 0);
}
