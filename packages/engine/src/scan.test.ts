/**
 * Integration test: a full scan() of a tiny fixture produces a bundle that
 * passes validateBundle(), and toNdjson()'s fold matches the snapshot.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { validateBundle } from "@tome/shared";
import { scan, toEvents } from "./index.js";

/** A minimal but realistic JS/TS project with a manifest + reconstructed one. */
async function makeProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tome-scan-"));

  // Root manifest (real).
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "fixture",
        version: "1.0.0",
        bin: { fixture: "dist/cli.js" },
        main: "dist/index.js",
        dependencies: { express: "^4.0.0" },
        devDependencies: { typescript: "^6.0.0" },
      },
      null,
      2,
    ),
  );

  await mkdir(join(dir, "src", "auth"), { recursive: true });
  await mkdir(join(dir, "src", "routes"), { recursive: true });

  await writeFile(
    join(dir, "src", "cli.ts"),
    [
      '#!/usr/bin/env node',
      'import express from "express";',
      'import { check } from "./auth/guard.js";',
      'import { handle } from "./routes/index.js";',
      "const app = express();",
      "check();",
      "handle(app);",
      "app.listen(3000);",
    ].join("\n") + "\n",
  );
  await writeFile(
    join(dir, "src", "index.ts"),
    'export { check } from "./auth/guard.js";\n',
  );
  await writeFile(
    join(dir, "src", "auth", "guard.ts"),
    'import jsonwebtoken from "jsonwebtoken";\nexport function check() { return jsonwebtoken; }\n',
  );
  await writeFile(
    join(dir, "src", "routes", "index.ts"),
    'export function handle(app: unknown) { return app; }\n',
  );

  return dir;
}

test("scan() produces a bundle that passes validateBundle()", async () => {
  const dir = await makeProject();
  try {
    const bundle = await scan(dir, { projectName: "fixture" });

    const { ok, errors } = validateBundle(bundle);
    assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

    // Acceptance-criteria shape checks.
    assert.ok(bundle.surfaces.length >= 1, "≥1 surface");
    // Under the new flow-driven spine, the deterministic fallback produces one
    // chapter per surface (one step = one chapter). The fixture has one surface.
    assert.ok(bundle.book.chapters.length >= 1, "≥1 chapter");
    assert.ok((bundle.graph?.nodes.length ?? 0) > 0, "non-empty graph nodes");
    assert.ok((bundle.manifests?.length ?? 0) > 0, "non-empty manifests");

    // Flow spine must be present and non-empty (the new home view).
    assert.ok(Array.isArray(bundle.flow), "bundle.flow must be an array");
    assert.ok((bundle.flow?.length ?? 0) >= 1, "flow must have ≥1 step");
    // Every flow step must resolve to a real chapter.
    const chapterIds = new Set(bundle.book.chapters.map((c) => c.id));
    for (const step of bundle.flow ?? []) {
      assert.ok(chapterIds.has(step.chapterId), `flow step ${step.id} chapterId resolves`);
    }
    const citationIds = Object.keys(bundle.citations);
    assert.ok(citationIds.length >= 1, "≥1 citation");
    const firstCit = bundle.citations[citationIds[0]!]!;
    assert.ok(firstCit.snippet.length > 0, "citation has a real snippet");

    // Honesty stamps.
    assert.equal(bundle.model.provider, "none");
    assert.equal(bundle.model.qualityTier, "sketch");
    assert.equal(bundle.project.analogy, "business");

    // No invented "why" callouts in the deterministic pass.
    for (const ch of bundle.book.chapters) {
      for (const b of ch.blocks) {
        assert.notEqual(
          b.kind,
          "why",
          `chapter ${ch.id} must not contain a why callout`,
        );
      }
    }

    // The real manifest was parsed (express present, existed=true somewhere).
    const real = bundle.manifests!.find((m) => m.existed);
    assert.ok(real, "a real manifest exists");
    assert.ok(
      real!.dependencies.some((d) => d.name === "express"),
      "express dependency parsed from package.json",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scan() graph has resolved import edges between in-repo files", async () => {
  const dir = await makeProject();
  try {
    const bundle = await scan(dir, { projectName: "fixture" });
    const edges = bundle.graph?.edges ?? [];
    assert.ok(
      edges.some(
        (e) => e.from === "src/cli.ts" && e.to === "src/auth/guard.ts",
      ),
      "cli.ts → auth/guard.ts edge resolved",
    );
    // fanIn on guard.ts should be ≥ 1 (imported by cli.ts and index.ts).
    const guard = bundle.graph?.nodes.find((n) => n.id === "src/auth/guard.ts");
    assert.ok((guard?.metrics?.fanIn ?? 0) >= 1, "guard.ts has fanIn");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("toEvents fold reconstructs the same chapters/citations as the snapshot", async () => {
  const dir = await makeProject();
  try {
    const bundle = await scan(dir, { projectName: "fixture" });
    const events = toEvents(bundle);

    // Every chapter has a chapter_start and a chapter_done.
    const starts = events.filter((e) => e.type === "chapter_start").length;
    const dones = events.filter((e) => e.type === "chapter_done").length;
    assert.equal(starts, bundle.book.chapters.length);
    assert.equal(dones, bundle.book.chapters.length);

    // Exactly one meta and one done.
    assert.equal(events.filter((e) => e.type === "meta").length, 1);
    assert.equal(events.filter((e) => e.type === "done").length, 1);

    // Every emitted citation id exists in the snapshot citations.
    for (const e of events) {
      if (e.type === "citation") {
        assert.ok(bundle.citations[e.id], `citation ${e.id} exists in snapshot`);
      }
    }

    // Block count across events equals the snapshot's total block count.
    const blockEvents = events.filter((e) => e.type === "block").length;
    const snapshotBlocks = bundle.book.chapters.reduce(
      (n, ch) => n + ch.blocks.length,
      0,
    );
    assert.equal(blockEvents, snapshotBlocks);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
