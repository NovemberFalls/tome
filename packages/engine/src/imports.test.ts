/**
 * Tests for heuristic import extraction + classification + reconstruction.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  HeuristicParser,
  classifyImport,
  isRelative,
  distributionName,
  resolveRelative,
} from "./core/imports.js";
import { reconstructManifest, bareOccurrences } from "./core/manifest.js";

test("HeuristicParser extracts import/require/export/dynamic specifiers", () => {
  const p = new HeuristicParser();
  const src = [
    'import express from "express";',
    "import './local.js';",
    'export { x } from "../shared/x.js";',
    'const fs = require("node:fs");',
    'const mod = await import("lodash/fp");',
  ].join("\n");
  const found = p.extract("src/a.ts", src, "typescript").map((r) => r.spec);
  assert.deepEqual(found.sort(), [
    "../shared/x.js",
    "./local.js",
    "express",
    "lodash/fp",
    "node:fs",
  ]);
});

test("classifyImport separates relative, bare, and builtin specifiers", () => {
  const fileSet = new Set(["src/local.ts", "shared/x.ts"]);

  const rel = classifyImport(
    "src/a.ts",
    { spec: "./local.js", line: 1 },
    fileSet,
  );
  assert.equal(rel.kind, "relative");
  assert.equal(rel.resolved, "src/local.ts", "resolves .js→.ts NodeNext style");

  const bare = classifyImport("src/a.ts", { spec: "express", line: 2 }, fileSet);
  assert.equal(bare.kind, "bare");
  assert.equal(bare.packageName, "express");

  const scoped = classifyImport(
    "src/a.ts",
    { spec: "@tome/shared/dist/x", line: 3 },
    fileSet,
  );
  assert.equal(scoped.kind, "bare");
  assert.equal(scoped.packageName, "@tome/shared");

  const builtin = classifyImport(
    "src/a.ts",
    { spec: "node:fs", line: 4 },
    fileSet,
  );
  assert.equal(builtin.kind, "builtin");
  assert.equal(builtin.packageName, null);
});

test("distributionName and isRelative behave as expected", () => {
  assert.equal(distributionName("lodash/fp"), "lodash");
  assert.equal(distributionName("@scope/pkg/sub"), "@scope/pkg");
  assert.equal(distributionName("node:path"), "path");
  assert.equal(isRelative("./x"), true);
  assert.equal(isRelative("../x"), true);
  assert.equal(isRelative("x"), false);
});

test("resolveRelative tries extensions and index files", () => {
  const fileSet = new Set([
    "src/main.ts",
    "src/util/index.ts",
    "src/widget.tsx",
  ]);
  assert.equal(resolveRelative("src/main.ts", "./util", fileSet), "src/util/index.ts");
  assert.equal(resolveRelative("src/main.ts", "./widget", fileSet), "src/widget.tsx");
  assert.equal(resolveRelative("src/main.ts", "./missing", fileSet), null);
});

test("reconstructManifest produces evidence + confidence from bare imports", () => {
  const fileSet = new Set<string>();
  const imports = [
    classifyImport("src/a.ts", { spec: "express", line: 8 }, fileSet),
    classifyImport("src/a.ts", { spec: "express", line: 9 }, fileSet),
    classifyImport("src/b.ts", { spec: "@scope/pkg", line: 3 }, fileSet),
    classifyImport("src/b.ts", { spec: "lodash/fp", line: 4 }, fileSet),
  ];
  const occ = [
    ...bareOccurrences("src/a.ts", imports.slice(0, 2)),
    ...bareOccurrences("src/b.ts", imports.slice(2)),
  ];
  const manifest = reconstructManifest("root", occ);

  assert.equal(manifest.existed, false);
  assert.equal(manifest.ecosystem, "npm");

  const byName = new Map(manifest.dependencies.map((d) => [d.name, d]));

  const express = byName.get("express");
  assert.ok(express, "express dependency present");
  assert.deepEqual(express!.evidence, ["src/a.ts:8", "src/a.ts:9"]);
  assert.equal(express!.confidence, "low", "plain single-segment name → low");

  const scoped = byName.get("@scope/pkg");
  assert.ok(scoped);
  assert.equal(scoped!.confidence, "high", "scoped name → high");

  const lodash = byName.get("lodash");
  assert.ok(lodash);
  assert.equal(lodash!.confidence, "high", "subpath import → high");
  assert.deepEqual(lodash!.evidence, ["src/b.ts:4"]);
});
