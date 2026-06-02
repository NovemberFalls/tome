/**
 * Tests for the intake walk + gitignore matcher.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { walk, GitignoreMatcher } from "./core/walk.js";
import { NodePlatform } from "./platform/node.js";

/** Walk a real temp dir via the Node FileSource, returning the inventory. */
async function walkDir(dir: string) {
  const fs = new NodePlatform(dir).fs;
  return (await walk(fs)).files;
}

async function makeFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tome-walk-"));
  await writeFile(join(dir, ".gitignore"), "ignored-by-git/\n*.log\n");
  await writeFile(join(dir, "keep.ts"), "export const a = 1;\n");
  await writeFile(join(dir, "noise.log"), "log line\n");

  await mkdir(join(dir, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(dir, "node_modules", "pkg", "index.js"), "module.exports={}\n");

  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(join(dir, "dist", "out.js"), "console.log(1)\n");

  await mkdir(join(dir, "ignored-by-git"), { recursive: true });
  await writeFile(join(dir, "ignored-by-git", "secret.ts"), "x\n");

  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(join(dir, "src", "main.ts"), "import './util.js';\n");
  await writeFile(join(dir, "src", "util.ts"), "export const u = 2;\n");

  return dir;
}

test("walk skips hard-skip dirs (node_modules, dist) and gitignored entries", async () => {
  const dir = await makeFixture();
  try {
    const files = await walkDir(dir);
    const rels = new Set(files.map((f) => f.relPath));

    assert.ok(rels.has("keep.ts"), "keeps a normal file");
    assert.ok(rels.has("src/main.ts"), "keeps nested source");
    assert.ok(rels.has("src/util.ts"), "keeps nested source");

    assert.ok(!rels.has("node_modules/pkg/index.js"), "skips node_modules");
    assert.ok(!rels.has("dist/out.js"), "skips dist");
    assert.ok(!rels.has("noise.log"), "skips *.log via gitignore");
    assert.ok(
      !rels.has("ignored-by-git/secret.ts"),
      "skips gitignored dir contents",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("walk flags binary files via null-byte sniff", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tome-bin-"));
  try {
    await writeFile(join(dir, "text.ts"), "const a = 1;\n");
    await writeFile(join(dir, "blob.bin"), Buffer.from([0x00, 0x01, 0x02, 0x00]));
    const files = await walkDir(dir);
    const byRel = new Map(files.map((f) => [f.relPath, f]));
    assert.equal(byRel.get("text.ts")?.binary, false);
    assert.equal(byRel.get("blob.bin")?.binary, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("GitignoreMatcher handles bare names, dir entries, and wildcards", () => {
  const m = new GitignoreMatcher(["build/", "*.tmp", "/output", "# comment", "!keep"]);
  assert.equal(m.ignores("build", true), true, "dir entry matches dir");
  assert.equal(m.ignores("a/build", true), true, "dir entry matches nested segment");
  assert.equal(m.ignores("x.tmp", false), true, "wildcard matches");
  assert.equal(m.ignores("output", true), true, "anchored entry matches");
  assert.equal(m.ignores("src/main.ts", false), false, "normal file not ignored");
  assert.equal(m.ignores("keep", false), false, "negation lines are not applied");
});
