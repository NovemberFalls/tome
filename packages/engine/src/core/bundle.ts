/**
 * Full `.tome` bundle assembly. Deterministic, no LLM, no `node:`.
 *
 * This takes the products of the structural passes and folds them into one
 * `TomeBundle`, then runs `assertValidBundle` so emission fails LOUDLY if any
 * reference dangles (a dangling citation/chapter/node id is a bug, not output).
 *
 * The honesty stamps are deliberate: model.provider="none" and
 * qualityTier="sketch" because NO model ran — this is a structural skeleton.
 *
 * The home view is `bundle.flow` (the user-journey spine from flow.ts).
 */

import {
  assertValidBundle,
  type TomeBundle,
  type Surface,
  type Chapter,
  type Citation,
  type FlowStep,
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
  /** The user-journey spine (replaces maps as the home view). */
  flow: FlowStep[];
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
      },
      chapters: input.chapters,
    },
    citations: input.citations,
    // `flow` is the user-journey spine — the home view.
    flow: input.flow,
    graph: input.graph,
    manifests: input.manifests,
    glossary: [],
    outline: buildOutline(input.chapters, input.flow),
  };

  // Fail loudly on any dangling reference.
  assertValidBundle(bundle);
  return bundle;
}

/**
 * Build a flat outline tree that mirrors the flow spine: one node per flow
 * step in order, linking to its chapter. Grouped by surface when surfaceId
 * is present so the outline mirrors the business → branches → steps hierarchy.
 */
function buildOutline(chapters: Chapter[], flow: FlowStep[]): OutlineNode[] {
  if (flow.length === 0) {
    // Fallback: flat outline in chapter order.
    return chapters
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((ch) => ({ title: ch.title ?? ch.businessTitle, chapterId: ch.id }));
  }

  const chapterById = new Map(chapters.map((c) => [c.id, c]));

  // Group flow steps by surfaceId (undefined = no surface grouping).
  const bySurface = new Map<string | undefined, FlowStep[]>();
  for (const step of flow) {
    const sid = step.surfaceId;
    const arr = bySurface.get(sid) ?? [];
    arr.push(step);
    bySurface.set(sid, arr);
  }

  const out: OutlineNode[] = [];

  for (const [, steps] of bySurface) {
    const sorted = steps.slice().sort((a, b) => a.order - b.order);
    if (sorted.length === 1) {
      // Single step for this surface — emit flat.
      const step = sorted[0]!;
      const ch = chapterById.get(step.chapterId);
      out.push({ title: step.title, chapterId: ch?.id });
    } else {
      // Multiple steps — the first heads the group as a branch, the rest
      // are children (matching the old opening/subsystem hierarchy pattern).
      const [head, ...rest] = sorted;
      const headCh = chapterById.get(head!.chapterId);
      out.push({
        title: head!.title,
        chapterId: headCh?.id,
        children: rest.map((step) => {
          const ch = chapterById.get(step.chapterId);
          return { title: step.title, chapterId: ch?.id };
        }),
      });
    }
  }

  return out;
}
