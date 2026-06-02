/**
 * Regression + negative tests for the deterministic scan engine, filling the
 * gaps left by scan.test.ts / walk.test.ts / imports.test.ts (ash's suite):
 *
 *   - Manifest RECONSTRUCTION at the scan() level (no package.json on disk):
 *     the resulting bundle carries a manifest with existed:false and per-dep
 *     `evidence` of the form "relpath:line". (imports.test.ts unit-tests the
 *     reconstructor in isolation; this drives it through a full scan.)
 *   - .gitignore is honored in the SCAN GRAPH (walk.test.ts checks walk(); this
 *     checks the dependency graph + citations the scan emits).
 *   - NDJSON fold STRUCTURAL invariants beyond ash's counts: chapter_start /
 *     chapter_done pair by id, every block event's chapterId exists, and the
 *     stream ends with exactly one `done` as its final element.
 *   - DETERMINISM: scanning the same fixture twice is byte-identical once the
 *     intentionally non-deterministic generatedAt timestamp is nulled.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TomeBundle } from "@tome/shared";
import { scan, toEvents } from "./index.js";

/**
 * A fixture with NO package.json anywhere: a single root surface whose only
 * external dependencies must be RECONSTRUCTED from bare imports. Uses a scoped
 * package and a subpath import (both "high" confidence) plus a plain name.
 */
async function makeManifestlessProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tome-recon-"));
  await mkdir(join(dir, "src"), { recursive: true });

  await writeFile(
    join(dir, "src", "index.ts"),
    [
      'import express from "express";', // line 1 — plain → low confidence
      'import { z } from "@scope/validators";', // line 2 — scoped → high
      'import fp from "lodash/fp";', // line 3 — subpath → high
      'import { local } from "./helper.js";', // line 4 — relative, not a dep
      "export const app = express();",
    ].join("\n") + "\n",
  );
  await writeFile(
    join(dir, "src", "helper.ts"),
    'export const local = 1;\n',
  );

  return dir;
}

test("scan() reconstructs a manifest (existed:false) with relpath:line evidence when no package.json exists", async () => {
  const dir = await makeManifestlessProject();
  try {
    const bundle = await scan(dir, { projectName: "recon" });

    const manifests = bundle.manifests ?? [];
    assert.ok(manifests.length >= 1, "expected at least one manifest");

    // No real manifest should exist; the only manifest must be reconstructed.
    assert.ok(
      manifests.every((m) => m.existed === false),
      "all manifests must be reconstructed (existed:false) — no package.json on disk",
    );

    const recon = manifests[0]!;
    const byName = new Map(recon.dependencies.map((d) => [d.name, d]));

    // Bare deps were reconstructed; the relative import was NOT treated as a dep.
    assert.ok(byName.has("express"), "express reconstructed");
    assert.ok(byName.has("@scope/validators"), "scoped pkg reconstructed");
    assert.ok(byName.has("lodash"), "lodash (from lodash/fp) reconstructed");
    assert.ok(!byName.has("./helper.js"), "relative import is not a dependency");

    // Evidence is "relpath:line" pointing at the importing source file.
    const express = byName.get("express")!;
    assert.ok(express.evidence && express.evidence.length >= 1, "express has evidence");
    for (const ev of express.evidence!) {
      assert.match(ev, /^src\/index\.ts:\d+$/, `evidence "${ev}" is relpath:line`);
    }
    assert.deepEqual(express.evidence, ["src/index.ts:1"], "evidence pins the exact line");

    // Confidence flags survive the full pipeline.
    assert.equal(express.confidence, "low", "plain name → low confidence");
    assert.equal(byName.get("@scope/validators")!.confidence, "high", "scoped → high");
    assert.equal(byName.get("lodash")!.confidence, "high", "subpath → high");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * A fixture whose .gitignore excludes a whole dir. The scan's dependency graph
 * and citations must not reference any file inside that dir.
 */
async function makeGitignoredProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tome-gi-"));
  await writeFile(join(dir, ".gitignore"), "generated/\n");

  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(
    join(dir, "src", "index.ts"),
    'import { keep } from "./keep.js";\nexport const app = keep;\n',
  );
  await writeFile(join(dir, "src", "keep.ts"), "export const keep = 1;\n");

  // This dir is gitignored; its files must be invisible to the scan.
  await mkdir(join(dir, "generated"), { recursive: true });
  await writeFile(
    join(dir, "generated", "secret.ts"),
    "export const secret = 42;\n",
  );

  return dir;
}

test("scan() honors .gitignore: ignored dir is absent from the dependency graph and citations", async () => {
  const dir = await makeGitignoredProject();
  try {
    const bundle = await scan(dir, { projectName: "gi" });

    const graphNodeIds = (bundle.graph?.nodes ?? []).map((n) => n.id);
    const graphRefs = new Set<string>(graphNodeIds);
    for (const e of bundle.graph?.edges ?? []) {
      graphRefs.add(e.from);
      graphRefs.add(e.to);
    }
    for (const ref of graphRefs) {
      assert.ok(
        !ref.startsWith("generated/") && !ref.includes("secret"),
        `graph must not reference gitignored file: ${ref}`,
      );
    }

    // The kept files should be present, proving the scan ran (not just empty).
    assert.ok(graphNodeIds.includes("src/index.ts"), "kept index.ts present in graph");
    assert.ok(graphNodeIds.includes("src/keep.ts"), "kept keep.ts present in graph");

    // No citation may point into the gitignored dir.
    for (const [id, c] of Object.entries(bundle.citations)) {
      assert.ok(
        !c.file.startsWith("generated/") && !c.file.includes("secret"),
        `citation ${id} must not cite a gitignored file: ${c.file}`,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * Minimal multi-chapter fixture for the NDJSON + determinism checks.
 */
async function makeStreamProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tome-stream-"));
  await mkdir(join(dir, "src", "lib"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "stream", version: "1.0.0", main: "src/index.ts" }, null, 2),
  );
  await writeFile(
    join(dir, "src", "index.ts"),
    'import { util } from "./lib/util.js";\nexport const app = util();\n',
  );
  await writeFile(
    join(dir, "src", "lib", "util.ts"),
    "export function util() { return 1; }\n",
  );
  return dir;
}

test("toEvents stream: chapter_start/chapter_done pair by id, block chapterIds exist, ends with one done", async () => {
  const dir = await makeStreamProject();
  try {
    const bundle = await scan(dir, { projectName: "stream" });
    const events = toEvents(bundle);

    assert.ok(events.length > 0, "stream is non-empty");

    // The stream ends with exactly one `done`, and it is the final element.
    assert.equal(events.filter((e) => e.type === "done").length, 1, "exactly one done");
    assert.equal(events[events.length - 1]!.type, "done", "done is the final event");

    // The stream starts with exactly one meta.
    assert.equal(events.filter((e) => e.type === "meta").length, 1, "exactly one meta");
    assert.equal(events[0]!.type, "meta", "meta is the first event");

    // chapter_start and chapter_done pair up exactly, by id.
    const starts = events.filter((e) => e.type === "chapter_start").map((e) => e.chapter.id);
    const dones = events.filter((e) => e.type === "chapter_done").map((e) => e.id);
    assert.deepEqual(
      [...starts].sort(),
      [...dones].sort(),
      "every chapter_start id has a matching chapter_done id",
    );
    assert.equal(
      new Set(starts).size,
      starts.length,
      "no duplicate chapter_start ids",
    );

    // For each chapter, chapter_start precedes chapter_done in the stream.
    for (const id of starts) {
      const startIdx = events.findIndex(
        (e) => e.type === "chapter_start" && e.chapter.id === id,
      );
      const doneIdx = events.findIndex(
        (e) => e.type === "chapter_done" && e.id === id,
      );
      assert.ok(startIdx >= 0 && doneIdx > startIdx, `chapter_start precedes chapter_done for ${id}`);
    }

    // Every block event's chapterId refers to a real chapter.
    const chapterIds = new Set(bundle.book.chapters.map((c) => c.id));
    for (const e of events) {
      if (e.type === "block") {
        assert.ok(chapterIds.has(e.chapterId), `block event chapterId ${e.chapterId} exists`);
      }
    }

    // Folding block events back per chapter equals the snapshot block count.
    const blockEvents = events.filter((e) => e.type === "block");
    const snapshotBlocks = bundle.book.chapters.reduce((n, c) => n + c.blocks.length, 0);
    assert.equal(blockEvents.length, snapshotBlocks, "block event count == snapshot block count");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Null the one intentionally non-deterministic field for comparison. */
function stripTimestamp(b: TomeBundle): TomeBundle {
  const clone = JSON.parse(JSON.stringify(b)) as TomeBundle;
  (clone.generator as { generatedAt: string | null }).generatedAt = null;
  return clone;
}

test("scan() is deterministic: two scans of the same fixture are byte-identical apart from generatedAt", async () => {
  const dir = await makeStreamProject();
  try {
    const a = await scan(dir, { projectName: "stream" });
    const b = await scan(dir, { projectName: "stream" });

    // Sanity: generatedAt is a real ISO timestamp on each (the non-deterministic field).
    assert.match(a.generator.generatedAt, /^\d{4}-\d{2}-\d{2}T/, "a has a timestamp");
    assert.match(b.generator.generatedAt, /^\d{4}-\d{2}-\d{2}T/, "b has a timestamp");

    const aJson = JSON.stringify(stripTimestamp(a));
    const bJson = JSON.stringify(stripTimestamp(b));
    assert.equal(
      aJson,
      bJson,
      "two scans must be byte-identical once generatedAt is nulled (key order + array order must be stable)",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
