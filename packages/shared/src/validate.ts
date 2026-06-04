/**
 * Programmatic `.tome` bundle validator — the typed twin of the zero-dep
 * `scripts/validate-bundle.mjs`. Checks the invariants that actually break in
 * practice: required keys, enum values, and REFERENTIAL INTEGRITY (every
 * citation / chapter / map-node id that is referenced actually exists).
 *
 * This is intentionally not a full JSON-Schema validator; the JSON Schema file
 * covers structural shape. This covers the cross-reference graph that a schema
 * can't easily express.
 */

import {
  type TomeBundle,
  type Block,
  LEVEL_ORDER,
} from "./bundle.js";

const LEVELS = new Set<string>(LEVEL_ORDER);
const BLOCK_TYPES = new Set([
  "heading",
  "prose",
  "mermaid",
  "callout",
  "code",
  "table",
]);

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const INLINE_CITE = /\(tome:cite\/([^)]+)\)/g;

/**
 * Validate an already-parsed bundle. Pass `unknown` straight from JSON.parse —
 * the function defends against missing shapes rather than trusting the type.
 */
export function validateBundle(input: unknown): ValidationResult {
  const errors: string[] = [];
  const err = (m: string) => errors.push(m);

  if (typeof input !== "object" || input === null) {
    return { ok: false, errors: ["bundle is not an object"] };
  }
  const bundle = input as Partial<TomeBundle>;

  for (const k of [
    "schemaVersion",
    "generator",
    "model",
    "source",
    "project",
    "surfaces",
    "book",
    "citations",
  ] as const) {
    if (!(k in bundle)) err(`missing top-level key: ${k}`);
  }

  if (bundle.schemaVersion !== "1.0") {
    err(`schemaVersion must be "1.0" (got ${String(bundle.schemaVersion)})`);
  }
  if (bundle.project?.analogy !== "business") {
    err(`project.analogy must be "business"`);
  }

  const citationIds = new Set(Object.keys(bundle.citations ?? {}));
  const chapters = bundle.book?.chapters ?? [];
  const chapterIds = new Set(chapters.map((c) => c.id));

  for (const ch of chapters) {
    for (const k of ["id", "order", "businessTitle", "status", "blocks"] as const) {
      if (!(k in ch)) err(`chapter ${ch.id ?? "?"}: missing ${k}`);
    }
    for (const cid of ch.citationIds ?? []) {
      if (!citationIds.has(cid)) {
        err(`chapter ${ch.id}: citationIds references unknown citation "${cid}"`);
      }
    }
    for (const b of ch.blocks ?? []) {
      validateBlock(b, ch.id, citationIds, err);
    }
  }

  // ── Flow spine (the user-journey home view) ───────────────────────────────
  // Every step must resolve to a real chapter; its citations and graph-node
  // drill-ins must exist; and step `order` must be unique (the spine is a
  // sequence, not a set).
  const graphNodeIds = new Set((bundle.graph?.nodes ?? []).map((n) => n.id));
  const seenOrders = new Set<number>();
  (bundle.flow ?? []).forEach((step, i) => {
    if (step == null || typeof step !== "object") {
      err(`flow step #${i}: not an object`);
      return;
    }
    for (const k of ["id", "order", "title", "chapterId"] as const) {
      if (!(k in step)) err(`flow step ${step.id ?? `#${i}`}: missing ${k}`);
    }
    if (step.chapterId && !chapterIds.has(step.chapterId)) {
      err(`flow step ${step.id}: unknown chapterId "${step.chapterId}"`);
    }
    for (const cid of step.citationIds ?? []) {
      if (!citationIds.has(cid)) {
        err(`flow step ${step.id}: unknown citation "${cid}"`);
      }
    }
    for (const gid of step.graphNodeIds ?? []) {
      if (graphNodeIds.size > 0 && !graphNodeIds.has(gid)) {
        err(`flow step ${step.id}: unknown graph node "${gid}"`);
      }
    }
    if (typeof step.order === "number") {
      if (seenOrders.has(step.order)) {
        err(`flow step ${step.id}: duplicate order ${step.order}`);
      }
      seenOrders.add(step.order);
    }
  });

  for (const s of bundle.surfaces ?? []) {
    for (const cid of s.chapterIds ?? []) {
      if (!chapterIds.has(cid)) {
        err(`surface ${s.id}: chapterIds references unknown chapter "${cid}"`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function validateBlock(
  b: Block,
  chapterId: string,
  citationIds: Set<string>,
  err: (m: string) => void,
): void {
  if (!b.id) err(`chapter ${chapterId}: a block is missing id`);
  if (!BLOCK_TYPES.has(b.type)) err(`block ${b.id}: bad type "${b.type}"`);
  if (!LEVELS.has(b.level)) err(`block ${b.id}: bad level "${b.level}"`);
  if (b.citationId && !citationIds.has(b.citationId)) {
    err(`block ${b.id}: unknown citationId "${b.citationId}"`);
  }
  if (b.type === "callout" && b.kind === "why" && !b.provenance) {
    err(`block ${b.id}: a "why" callout must carry provenance`);
  }
  if (typeof b.markdown === "string") {
    for (const m of b.markdown.matchAll(INLINE_CITE)) {
      const id = m[1];
      if (id && !citationIds.has(id)) {
        err(`block ${b.id}: inline marker references unknown citation "${id}"`);
      }
    }
  }
}

/** Convenience: throw on the first validation failure (handy in the emitter). */
export function assertValidBundle(input: unknown): asserts input is TomeBundle {
  const { ok, errors } = validateBundle(input);
  if (!ok) {
    throw new Error(
      `Invalid .tome bundle:\n${errors.map((e) => "  - " + e).join("\n")}`,
    );
  }
}
