/// <reference types="node" />
/**
 * Negative-space tests for the programmatic `.tome` bundle validator.
 *
 * The validator (validate.ts) had ZERO tests. These cover the invariants that
 * actually break in practice: required top-level keys, enum/version pinning,
 * and — most importantly — REFERENTIAL INTEGRITY across citations, chapters,
 * map nodes, and surfaces.
 *
 * Strategy: build one minimal VALID bundle, assert it passes, then per test
 * deep-clone it, introduce exactly one defect, and assert (a) ok === false and
 * (b) the errors array names the right thing. Each test would be RED if the
 * corresponding check in validate.ts were removed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  validateBundle,
  assertValidBundle,
  type TomeBundle,
} from "@tome/shared";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Deep clone via JSON round-trip — bundles are pure JSON, so this is exact. */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * A minimal, self-contained VALID bundle. Exercises every cross-reference the
 * validator checks: a citation referenced by a chapter, an inline cite marker,
 * a "why" callout with provenance, a code block citationId, a map with an edge
 * between two nodes plus a node→chapter link, and a surface→chapter link.
 */
function validBundle(): TomeBundle {
  return {
    schemaVersion: "1.0",
    generator: { name: "tome", version: "0.0.0-test", generatedAt: "2026-06-01T00:00:00Z" },
    model: { provider: "none", name: "none", qualityTier: "sketch" },
    source: { type: "folder", ref: "/tmp/x", commit: null, branch: null, dirty: false },
    project: {
      name: "Fixture",
      analogy: "business",
      primaryLanguage: "typescript",
      languages: ["typescript"],
      surfaceCount: 1,
    },
    surfaces: [
      {
        id: "s1",
        name: "Main",
        entryPoints: [{ file: "src/index.ts", symbol: null }],
        chapterIds: ["ch-01"],
      },
    ],
    book: {
      cover: { title: "Fixture, the Business", mapId: "business" },
      chapters: [
        {
          id: "ch-01",
          surfaceId: "s1",
          order: 1,
          businessTitle: "Opening for Business",
          status: "complete",
          citationIds: ["c1"],
          blocks: [
            { id: "ch-01/b01", type: "heading", level: "exec", text: "Opening", depth: 1 },
            {
              id: "ch-01/b02",
              type: "prose",
              level: "exec",
              markdown: "See the front door at [index.ts:1](tome:cite/c1).",
            },
            {
              id: "ch-01/b03",
              type: "callout",
              level: "deep",
              kind: "why",
              title: "Why a front door?",
              markdown: "Because every business needs an entrance.",
              provenance: { type: "comment", ref: "src/index.ts:1" },
            },
            {
              id: "ch-01/b04",
              type: "code",
              level: "deep",
              citationId: "c1",
              language: "typescript",
              code: "export const open = true;",
            },
          ],
        },
      ],
    },
    citations: {
      c1: {
        file: "src/index.ts",
        startLine: 1,
        endLine: 1,
        symbol: "open",
        language: "typescript",
        snippetStartLine: 1,
        snippet: "export const open = true;",
        commit: null,
      },
    },
    maps: [
      {
        id: "business",
        title: "The Fixture business",
        scope: "business",
        nodes: [
          { id: "door", label: "Front door", kind: "entrypoint", x: 0, y: 0, w: 100, h: 60, chapterId: "ch-01" },
          { id: "floor", label: "Shop floor", kind: "department", x: 200, y: 0, w: 100, h: 60 },
        ],
        edges: [{ id: "e1", from: "door", to: "floor", kind: "flow" }],
      },
    ],
    graph: { nodes: [], edges: [] },
    manifests: [],
  };
}

// ── The happy path ─────────────────────────────────────────────────────────

test("validateBundle accepts a minimal valid bundle", () => {
  const { ok, errors } = validateBundle(validBundle());
  assert.equal(ok, true, `expected valid, got errors:\n${errors.join("\n")}`);
  assert.deepEqual(errors, []);
});

test("validateBundle accepts the shipped klikor example bundle", () => {
  const examplePath = resolve(__dirname, "../../../examples/klikor.tome.json");
  const bundle = JSON.parse(readFileSync(examplePath, "utf8"));
  const { ok, errors } = validateBundle(bundle);
  assert.equal(ok, true, `klikor example should validate, got:\n${errors.join("\n")}`);
});

// ── Non-object / null input ──────────────────────────────────────────────────

test("validateBundle rejects non-object input", () => {
  for (const bad of [null, undefined, 42, "str", true]) {
    const { ok, errors } = validateBundle(bad);
    assert.equal(ok, false, `should reject ${String(bad)}`);
    assert.ok(errors.some((e) => /not an object/.test(e)), `errors mention non-object for ${String(bad)}`);
  }
});

// ── Required top-level keys ─────────────────────────────────────────────────

test("validateBundle rejects a bundle missing a required top-level key (citations)", () => {
  const b = clone(validBundle()) as Partial<TomeBundle>;
  delete b.citations;
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /missing top-level key: citations/.test(e)),
    `errors should name the missing key, got:\n${errors.join("\n")}`,
  );
});

// ── schemaVersion pinning ───────────────────────────────────────────────────

test("validateBundle rejects schemaVersion other than 1.0", () => {
  const b = clone(validBundle());
  (b as { schemaVersion: string }).schemaVersion = "2.0";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /schemaVersion must be "1\.0"/.test(e)),
    `errors should mention schemaVersion, got:\n${errors.join("\n")}`,
  );
});

// ── project.analogy pinning (the one global analogy) ────────────────────────

test('validateBundle rejects project.analogy other than "business"', () => {
  const b = clone(validBundle());
  (b.project as { analogy: string }).analogy = "factory";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /analogy must be "business"/.test(e)),
    `errors should mention analogy, got:\n${errors.join("\n")}`,
  );
});

// ── Chapter citationIds referential integrity ───────────────────────────────

test("validateBundle rejects a chapter citationIds pointing at an unknown citation", () => {
  const b = clone(validBundle());
  b.book.chapters[0]!.citationIds = ["c1", "does-not-exist"];
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /citationIds references unknown citation "does-not-exist"/.test(e)),
    `errors should name the dangling citation, got:\n${errors.join("\n")}`,
  );
});

// ── Block type / level enums ────────────────────────────────────────────────

test("validateBundle rejects a block with a bad type", () => {
  const b = clone(validBundle());
  (b.book.chapters[0]!.blocks[0] as { type: string }).type = "banana";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /bad type "banana"/.test(e)),
    `errors should name the bad block type, got:\n${errors.join("\n")}`,
  );
});

test("validateBundle rejects a block with a bad level", () => {
  const b = clone(validBundle());
  (b.book.chapters[0]!.blocks[0] as { level: string }).level = "stratosphere";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /bad level "stratosphere"/.test(e)),
    `errors should name the bad block level, got:\n${errors.join("\n")}`,
  );
});

// ── "why" callouts MUST carry provenance (never invented) ───────────────────

test('validateBundle rejects a "why" callout with NO provenance', () => {
  const b = clone(validBundle());
  const why = b.book.chapters[0]!.blocks.find((x) => x.kind === "why")!;
  delete why.provenance;
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /"why" callout must carry provenance/.test(e)),
    `errors should demand provenance, got:\n${errors.join("\n")}`,
  );
});

test('validateBundle accepts a "why" callout WITH provenance', () => {
  // The base bundle's why callout already has provenance; assert it passes and
  // that no provenance complaint appears.
  const { ok, errors } = validateBundle(validBundle());
  assert.equal(ok, true);
  assert.ok(!errors.some((e) => /provenance/.test(e)));
});

// ── Inline (tome:cite/<id>) markers in prose ────────────────────────────────

test("validateBundle rejects a prose inline cite marker to an unknown id", () => {
  const b = clone(validBundle());
  const prose = b.book.chapters[0]!.blocks.find((x) => x.type === "prose")!;
  prose.markdown = "See [ghost](tome:cite/ghost-id).";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /inline marker references unknown citation "ghost-id"/.test(e)),
    `errors should name the dangling inline cite, got:\n${errors.join("\n")}`,
  );
});

test("validateBundle accepts a prose inline cite marker to a known id", () => {
  const b = clone(validBundle());
  const prose = b.book.chapters[0]!.blocks.find((x) => x.type === "prose")!;
  prose.markdown = "See [known](tome:cite/c1) and again [twice](tome:cite/c1).";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, true, `expected valid, got:\n${errors.join("\n")}`);
});

// ── Map edge endpoints must be nodes in the same map ────────────────────────

test("validateBundle rejects a map edge referencing a node id not in that map (from)", () => {
  const b = clone(validBundle());
  b.maps![0]!.edges[0]!.from = "nowhere";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /"from" → unknown node "nowhere"/.test(e)),
    `errors should name the dangling edge endpoint, got:\n${errors.join("\n")}`,
  );
});

test("validateBundle rejects a map edge referencing a node id not in that map (to)", () => {
  const b = clone(validBundle());
  b.maps![0]!.edges[0]!.to = "nowhere";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /"to" → unknown node "nowhere"/.test(e)),
    `errors should name the dangling edge endpoint, got:\n${errors.join("\n")}`,
  );
});

test("validateBundle rejects a map node referencing an unknown chapterId", () => {
  const b = clone(validBundle());
  b.maps![0]!.nodes[0]!.chapterId = "ch-99";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /unknown chapterId "ch-99"/.test(e)),
    `errors should name the dangling node→chapter link, got:\n${errors.join("\n")}`,
  );
});

// ── Surface chapterIds referential integrity ────────────────────────────────

test("validateBundle rejects a surface chapterIds referencing an unknown chapter", () => {
  const b = clone(validBundle());
  b.surfaces[0]!.chapterIds = ["ch-01", "ch-missing"];
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /chapterIds references unknown chapter "ch-missing"/.test(e)),
    `errors should name the dangling surface→chapter link, got:\n${errors.join("\n")}`,
  );
});

// ── Block-level citationId referential integrity ────────────────────────────

test("validateBundle rejects a code block citationId pointing at an unknown citation", () => {
  const b = clone(validBundle());
  const code = b.book.chapters[0]!.blocks.find((x) => x.type === "code")!;
  code.citationId = "c-ghost";
  const { ok, errors } = validateBundle(b);
  assert.equal(ok, false);
  assert.ok(
    errors.some((e) => /unknown citationId "c-ghost"/.test(e)),
    `errors should name the dangling block citationId, got:\n${errors.join("\n")}`,
  );
});

// ── assertValidBundle throw behavior ────────────────────────────────────────

test("assertValidBundle throws on an invalid bundle", () => {
  const b = clone(validBundle()) as Partial<TomeBundle>;
  delete b.citations;
  assert.throws(
    () => assertValidBundle(b),
    /Invalid \.tome bundle/,
    "should throw with the invalid-bundle prefix",
  );
});

test("assertValidBundle does NOT throw on a valid bundle", () => {
  assert.doesNotThrow(() => assertValidBundle(validBundle()));
});
