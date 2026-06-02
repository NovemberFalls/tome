/**
 * Full `.tome` bundle assembly. Deterministic, no LLM, no `node:`.
 *
 * This takes the products of the structural passes and folds them into one
 * `TomeBundle`, then runs `assertValidBundle` so emission fails LOUDLY if any
 * reference dangles (a dangling citation/chapter/node id is a bug, not output).
 *
 * The honesty stamps are deliberate: model.provider="none" and
 * qualityTier="sketch" because NO model ran — this is a structural skeleton.
 */

import {
  assertValidBundle,
  type TomeBundle,
  type Surface,
  type Chapter,
  type Citation,
  type FloorMap,
  type DependencyGraph,
  type Manifest,
  type OutlineNode,
  type SourceStamp,
  type ProjectInfo,
  type ModelStamp,
} from "@tome/shared";

export interface AssembleInput {
  generatedAt: string;
  source: SourceStamp;
  project: ProjectInfo;
  surfaces: Surface[];
  chapters: Chapter[];
  citations: Record<string, Citation>;
  maps: FloorMap[];
  graph: DependencyGraph;
  manifests: Manifest[];
  /**
   * Real model stamp when a narration pass ran. Defaults to the deterministic
   * `provider:"none"` / `qualityTier:"sketch"` stamp for un-narrated scans.
   */
  model?: ModelStamp;
}

const GENERATOR_NAME = "tome";
const GENERATOR_VERSION = "0.1.0";

export function assembleBundle(input: AssembleInput): TomeBundle {
  const coverTitle = `${input.project.name}, the Business`;
  // For single-surface repos there is no "business" overview; the cover's
  // default map is the first available map (the branch flow map).
  const businessMapId =
    input.maps.find((m) => m.id === "business")?.id ?? input.maps[0]?.id;

  const bundle: TomeBundle = {
    schemaVersion: "1.0",
    generator: {
      name: GENERATOR_NAME,
      version: GENERATOR_VERSION,
      generatedAt: input.generatedAt,
    },
    model: input.model ?? {
      provider: "none",
      name: "deterministic-scan",
      qualityTier: "sketch",
    },
    source: input.source,
    project: input.project,
    surfaces: input.surfaces,
    book: {
      cover: {
        title: coverTitle,
        blurb:
          `Structural scan of ${input.project.name} — ` +
          `${input.surfaces.length} branch${input.surfaces.length === 1 ? "" : "es"}, ` +
          `${input.chapters.length} chapter stub${input.chapters.length === 1 ? "" : "s"}. ` +
          `Narration pending (run Tome with a model).`,
        mapId: businessMapId,
      },
      chapters: input.chapters,
    },
    citations: input.citations,
    maps: input.maps,
    graph: input.graph,
    manifests: input.manifests,
    glossary: [],
    outline: buildOutline(input.chapters),
  };

  // Fail loudly on any dangling reference.
  assertValidBundle(bundle);
  return bundle;
}

/** Build a flat-ish outline tree: one node per chapter, in order. */
function buildOutline(chapters: Chapter[]): OutlineNode[] {
  // Group by surface so the outline mirrors the business → branches → chapters.
  const bySurface = new Map<string | undefined, Chapter[]>();
  for (const ch of chapters) {
    const arr = bySurface.get(ch.surfaceId) ?? [];
    arr.push(ch);
    bySurface.set(ch.surfaceId, arr);
  }

  const out: OutlineNode[] = [];
  for (const [, chs] of bySurface) {
    const sorted = chs.slice().sort((a, b) => a.order - b.order);
    // The first chapter (opening) heads the branch; the rest are children.
    const [head, ...rest] = sorted;
    if (!head) continue;
    out.push({
      title: head.title ?? head.businessTitle,
      chapterId: head.id,
      children: rest.map((c) => ({
        title: c.title ?? c.businessTitle,
        chapterId: c.id,
      })),
    });
  }
  return out;
}
