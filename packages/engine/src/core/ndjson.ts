/**
 * NDJSON event stream emission. Deterministic, no LLM, no `node:`.
 *
 * Produces the `.tome.ndjson` event lines whose FOLD equals the snapshot bundle
 * (see docs/BUNDLE_SCHEMA.md "Snapshot + stream are the same data"). Emission
 * is mechanical: walk the bundle and emit events in viewer-render order —
 * meta → surfaces → flow → graph → manifest(s) → per chapter
 * (chapter_start → citations → blocks → chapter_done) → done.
 *
 * The `map` event is @deprecated and is no longer emitted. The home view is
 * now the `flow` event (user-journey spine).
 */

import type { TomeBundle, TomeEvent, Citation } from "@tome/shared";

/** Serialize a bundle to NDJSON event lines (newline-terminated string). */
export function toNdjson(bundle: TomeBundle): string {
  const events = toEvents(bundle);
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

/** Produce the ordered event list for a bundle (snapshot = fold of these). */
export function toEvents(bundle: TomeBundle): TomeEvent[] {
  const events: TomeEvent[] = [];

  events.push({
    type: "meta",
    project: bundle.project,
    model: bundle.model,
    source: bundle.source,
    generator: bundle.generator,
  });

  for (const surface of bundle.surfaces) {
    events.push({ type: "surface", surface });
  }

  // Emit the flow spine (user journey) before chapters so the viewer can render
  // the home view while chapters are still streaming in.
  if (bundle.flow && bundle.flow.length > 0) {
    events.push({ type: "flow", flow: bundle.flow });
  }

  // `map` events are @deprecated and intentionally NOT emitted.

  if (bundle.graph) {
    events.push({ type: "graph", graph: bundle.graph });
  }

  for (const manifest of bundle.manifests ?? []) {
    events.push({ type: "manifest", manifest });
  }

  // Track which citations have already been emitted so each appears once,
  // attached to the first chapter that references it.
  const emittedCitations = new Set<string>();

  // Chapters in declared (order) sequence.
  const chapters = bundle.book.chapters
    .slice()
    .sort((a, b) => a.order - b.order);

  for (const ch of chapters) {
    events.push({
      type: "chapter_start",
      chapter: {
        id: ch.id,
        title: ch.title,
        businessTitle: ch.businessTitle,
        order: ch.order,
        surfaceId: ch.surfaceId,
      },
    });

    // Citations referenced by this chapter, emitted before its blocks.
    for (const cid of collectChapterCitationIds(ch)) {
      if (emittedCitations.has(cid)) continue;
      const citation = bundle.citations[cid];
      if (!citation) continue;
      emittedCitations.add(cid);
      events.push({ type: "citation", id: cid, citation: citation as Citation });
    }

    for (const block of ch.blocks) {
      events.push({ type: "block", chapterId: ch.id, block });
    }

    events.push({ type: "chapter_done", id: ch.id, contentHash: ch.contentHash });
  }

  events.push({ type: "done" });
  return events;
}

/** All citation ids a chapter references: explicit list + block citationIds. */
function collectChapterCitationIds(ch: {
  citationIds?: string[];
  blocks: { citationId?: string }[];
}): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id: string | undefined) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };
  for (const cid of ch.citationIds ?? []) add(cid);
  for (const b of ch.blocks) add(b.citationId);
  return ids;
}
