/**
 * Tests for the graph-driven map set (overview + per-branch flow maps).
 *
 * Covers:
 *   - Overview map: `id:"business"`, `scope:"business"`, branch nodes with
 *     `mapId` linking to their detail map, no inter-branch edges.
 *   - Per-branch flow map: id pattern `branch-<surfaceId>`, `scope:"surface"`,
 *     entrypoint + department nodes, `depends` edges, pre-computed x/y.
 *   - Single-surface projects: overview is omitted; only the branch flow map.
 *   - Inter-chapter edge aggregation from file-level graph.
 *   - Platform-noise dirs (android, ios, .wrangler etc.) excluded from surfaces.
 *
 * Driven through `scanWithPlatform` over an in-memory FileSource — the same
 * path the browser uses — so all wiring (graph → map) is tested end-to-end.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBundle, type FloorMap } from "@tome/shared";
import { scanWithPlatform } from "./scan.js";
import type { DirEntry, FileSource, Platform } from "../platform/types.js";

// ── In-memory file source (shared with chapters.test.ts) ────────────────────

class MemoryFileSource implements FileSource {
  constructor(private readonly files: Map<string, string>) {}

  async readdir(relDir: string): Promise<DirEntry[]> {
    const prefix = relDir === "" || relDir === "." ? "" : relDir + "/";
    const dirs = new Set<string>();
    const filesHere = new Set<string>();
    for (const path of this.files.keys()) {
      if (prefix && !path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        if (rest) filesHere.add(rest);
      } else {
        dirs.add(rest.slice(0, slash));
      }
    }
    const out: DirEntry[] = [];
    for (const name of dirs) out.push({ name, isDirectory: true, isFile: false });
    for (const name of filesHere) out.push({ name, isDirectory: false, isFile: true });
    return out;
  }

  async readText(relPath: string): Promise<string> {
    const content = this.files.get(relPath);
    if (content === undefined) throw new Error(`ENOENT: ${relPath}`);
    return content;
  }

  async stat(relPath: string): Promise<{ size: number }> {
    const content = this.files.get(relPath);
    if (content === undefined) throw new Error(`ENOENT: ${relPath}`);
    return { size: Buffer.byteLength(content, "utf8") };
  }

  async exists(relPath: string): Promise<boolean> {
    if (this.files.has(relPath)) return true;
    const dirPrefix = relPath + "/";
    for (const p of this.files.keys()) if (p.startsWith(dirPrefix)) return true;
    return false;
  }
}

function memoryPlatform(files: Record<string, string>, ref = "test-fixture"): Platform {
  return {
    fs: new MemoryFileSource(new Map(Object.entries(files))),
    git: async () => null,
    sourceType: "folder",
    sourceRef: ref,
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function findMap(maps: FloorMap[] | undefined, id: string): FloorMap | undefined {
  return maps?.find((m) => m.id === id);
}

// ── Single-surface tests ──────────────────────────────────────────────────────

test("single-surface project: no business overview, only branch-<id> flow map", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "solo", version: "1.0.0" }),
      "index.ts": "export const x = 1;\n",
      "lib/helper.ts": "export function help() {}\n",
    }),
    { projectName: "solo" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const maps = bundle.maps ?? [];
  // No overview map for single-surface.
  assert.ok(!findMap(maps, "business"), "single-surface should have no 'business' overview map");

  // One branch flow map.
  const branchMaps = maps.filter((m) => m.id.startsWith("branch-"));
  assert.equal(branchMaps.length, 1, "exactly one branch flow map");
  const bm = branchMaps[0]!;
  assert.equal(bm.scope, "surface", "branch map scope must be 'surface'");
  assert.ok(bm.nodes.some((n) => n.kind === "entrypoint"), "branch map has entrypoint node");
});

test("single-surface: cover mapId points to the branch flow map", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "solo2", version: "1.0.0" }),
      "index.ts": "export const y = 2;\n",
    }),
    { projectName: "solo2" },
  );

  const branchMap = bundle.maps?.find((m) => m.id.startsWith("branch-"));
  assert.ok(branchMap, "branch map must exist");
  assert.equal(
    bundle.book.cover.mapId,
    branchMap!.id,
    "cover.mapId should point to the branch flow map for single-surface",
  );
});

// ── Multi-surface tests ───────────────────────────────────────────────────────

test("multi-surface project: business overview map has branch nodes with mapId", async () => {
  // Two packages in a monorepo: backend + frontend.
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "backend/package.json": JSON.stringify({ name: "backend", version: "1.0.0" }),
      "backend/index.ts": "export const api = true;\n",
      "backend/controllers/ctrl.ts": "export function ctrl() {}\n",
      "frontend/package.json": JSON.stringify({ name: "frontend", version: "1.0.0" }),
      "frontend/index.ts": "export const app = true;\n",
      "frontend/components/Button.ts": "export function Button() {}\n",
    }),
    { projectName: "MyApp" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const overview = findMap(bundle.maps, "business");
  assert.ok(overview, "multi-surface must have a 'business' overview map");
  assert.equal(overview!.scope, "business");

  // All branch nodes must have a mapId.
  const branchNodes = overview!.nodes.filter((n) => n.kind === "branch");
  assert.equal(branchNodes.length, 2, "two branch nodes in the overview");
  for (const node of branchNodes) {
    assert.ok(node.mapId, `branch node ${node.id} must have a mapId`);
    // The mapId must reference an existing map.
    const target = findMap(bundle.maps, node.mapId!);
    assert.ok(target, `mapId "${node.mapId}" on node ${node.id} must point at an existing map`);
    assert.equal(target!.scope, "surface", "drill-in map must have scope:'surface'");
  }
});

test("multi-surface overview: no fabricated cross-app import/supply edges", async () => {
  // The overview may have pillar→branch "contains" edges (structural grouping),
  // but must never have fabricated "flow", "supply", or "depends" edges between
  // branches — there are no cross-app import edges and fabricating supply lines
  // would be dishonest per the project rules.
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "backend/package.json": JSON.stringify({ name: "backend", version: "1.0.0" }),
      "backend/index.ts": "export const api = true;\n",
      "frontend/package.json": JSON.stringify({ name: "frontend", version: "1.0.0" }),
      "frontend/index.ts": "export const app = true;\n",
    }),
    { projectName: "MyApp" },
  );

  const overview = findMap(bundle.maps, "business");
  assert.ok(overview, "overview map must exist");

  const fabricatedEdges = overview!.edges.filter(
    (e) => e.kind === "flow" || e.kind === "supply" || e.kind === "depends",
  );
  assert.equal(
    fabricatedEdges.length,
    0,
    "overview must have no fabricated cross-app edges (flow/supply/depends)",
  );
});

// ── Per-branch flow map tests ─────────────────────────────────────────────────

test("per-branch flow map: scope, id pattern, entrypoint + department nodes", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "backend/package.json": JSON.stringify({ name: "backend", version: "1.0.0" }),
      "backend/index.ts": "export const api = true;\n",
      "backend/controllers/ctrl.ts": "export function ctrl() {}\n",
      "backend/services/svc.ts": "export function svc() {}\n",
      "frontend/package.json": JSON.stringify({ name: "frontend", version: "1.0.0" }),
      "frontend/index.ts": "export const app = true;\n",
    }),
    { projectName: "MyApp" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const maps = bundle.maps ?? [];
  const branchMaps = maps.filter((m) => m.scope === "surface");
  assert.ok(branchMaps.length >= 1, "at least one surface-scoped flow map");

  for (const bm of branchMaps) {
    assert.ok(
      bm.id.startsWith("branch-"),
      `per-branch map id must start with "branch-", got "${bm.id}"`,
    );
    assert.ok(
      bm.nodes.some((n) => n.kind === "entrypoint"),
      `branch map ${bm.id} must have at least one entrypoint node`,
    );
    // x/y must be numbers (pre-computed layout).
    for (const n of bm.nodes) {
      assert.equal(typeof n.x, "number", `node ${n.id} x must be a number`);
      assert.equal(typeof n.y, "number", `node ${n.id} y must be a number`);
    }
  }
});

test("per-branch flow map: department nodes have chapterId linking to real chapters", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "mono", version: "1.0.0" }),
      "index.ts": "export const x = 1;\n",
      "services/auth.ts": "export function auth() {}\n",
      "services/users.ts": "export function users() {}\n",
    }),
    { projectName: "mono" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const chapterIds = new Set(bundle.book.chapters.map((c) => c.id));
  const maps = bundle.maps ?? [];
  for (const m of maps) {
    for (const n of m.nodes) {
      if (n.chapterId) {
        assert.ok(
          chapterIds.has(n.chapterId),
          `node ${n.id} in map ${m.id}: chapterId "${n.chapterId}" must exist in chapters`,
        );
      }
    }
  }
});

// ── Inter-chapter edge aggregation ───────────────────────────────────────────

test("inter-chapter depends edges aggregated from file-level imports", async () => {
  // auth.ts is imported by index.ts and ctrl.ts — so there should be
  // edges from the opening chapter (which contains index.ts) and controllers
  // chapter to the services chapter (which contains auth.ts).
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "wired", version: "1.0.0" }),
      "index.ts":
        'import { auth } from "./services/auth.js";\nexport const x = auth;\n',
      "controllers/ctrl.ts":
        'import { auth } from "../services/auth.js";\nexport function ctrl() { return auth; }\n',
      "services/auth.ts": "export function auth() { return true; }\n",
    }),
    { projectName: "wired" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  // Find the branch flow map (single-surface, so there is exactly one).
  const branchMap = bundle.maps?.find((m) => m.id.startsWith("branch-"));
  assert.ok(branchMap, "branch map must exist");

  // There should be at least one 'depends' edge.
  const dependsEdges = branchMap!.edges.filter((e) => e.kind === "depends");
  assert.ok(
    dependsEdges.length >= 1,
    `expected ≥1 depends edge, got ${dependsEdges.length}`,
  );

  // All edge from/to must reference nodes in the same map.
  const nodeIds = new Set(branchMap!.nodes.map((n) => n.id));
  for (const e of branchMap!.edges) {
    assert.ok(nodeIds.has(e.from), `edge ${e.id} from="${e.from}" not in map nodes`);
    assert.ok(nodeIds.has(e.to), `edge ${e.id} to="${e.to}" not in map nodes`);
  }
});

test("branch flow map: entrance node is at y=0 (topmost layer)", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "layered", version: "1.0.0" }),
      "index.ts": 'import { svc } from "./services/svc.js";\nexport const x = svc;\n',
      "services/svc.ts": "export function svc() {}\n",
    }),
    { projectName: "layered" },
  );

  const bm = bundle.maps?.find((m) => m.id.startsWith("branch-"));
  assert.ok(bm, "branch map must exist");

  const entrance = bm!.nodes.find((n) => n.kind === "entrypoint");
  assert.ok(entrance, "branch map must have an entrypoint node");
  assert.equal(entrance!.y, 0, "entrance node must be at y=0 (top of the layout)");
});

// ── Platform-noise exclusion ──────────────────────────────────────────────────

test("android/ and ios/ dirs are excluded from surfaces and graph", async () => {
  // Simulate a Flutter-like project root with real source + platform scaffolding.
  // The android/ and ios/ dirs should produce NO surface or graph nodes.
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "pubspec.yaml": "name: my_app\nflutter:\n  uses-material-design: true\n",
      "lib/main.dart": "void main() {}\n",
      "lib/screens/home.dart": "class HomeScreen {}\n",
      // Platform scaffolding — should be skipped entirely.
      "android/app/build.gradle.kts": "plugins { id 'com.android.application' }\n",
      "android/app/src/main/AndroidManifest.xml": "<manifest/>\n",
      "ios/Runner/AppDelegate.swift": "import UIKit\n",
      "ios/Runner/Info.plist": "<plist/>\n",
    }),
    { projectName: "my_app" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  // No surface should reference android or ios.
  for (const s of bundle.surfaces) {
    assert.ok(
      !s.path?.startsWith("android") && !s.path?.startsWith("ios"),
      `surface ${s.id} should not be rooted in android/ or ios/`,
    );
  }

  // No graph node from android/ or ios/.
  const graphNodes = bundle.graph?.nodes ?? [];
  for (const n of graphNodes) {
    assert.ok(
      !n.id.startsWith("android/") && !n.id.startsWith("ios/"),
      `graph node "${n.id}" from platform scaffold must be excluded`,
    );
  }
});

test(".wrangler/ dir is excluded from surfaces and graph", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "worker", version: "1.0.0" }),
      "src/index.ts": "export default { fetch() {} }\n",
      // .wrangler is a Cloudflare Workers build-state dir — should be skipped.
      ".wrangler/state/d1/miniflare-D1DatabaseObject/data.sqlite": "",
      ".wrangler/state/kv/miniflare-KVNamespace/cache.json": "{}",
    }),
    { projectName: "worker" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const graphNodes = bundle.graph?.nodes ?? [];
  for (const n of graphNodes) {
    assert.ok(
      !n.id.startsWith(".wrangler/"),
      `graph node "${n.id}" from .wrangler/ must be excluded`,
    );
  }
});

// ── Pillar classification tests ───────────────────────────────────────────────

test("flutter surface classifies as frontend pillar", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "pubspec.yaml": "name: my_app\nflutter:\n  uses-material-design: true\n",
      "lib/main.dart": "void main() {}\n",
    }),
    { projectName: "my_app" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  assert.equal(bundle.surfaces.length, 1, "one surface detected");
  assert.equal(bundle.surfaces[0]!.pillar, "frontend", "flutter surface is frontend");
});

test("chrome-extension surface classifies as frontend pillar", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "manifest.json": JSON.stringify({ manifest_version: 3, name: "My Ext", version: "1.0" }),
      "background.js": "chrome.runtime.onInstalled.addListener(() => {});\n",
    }),
    { projectName: "my_ext" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  assert.equal(bundle.surfaces.length, 1);
  assert.equal(bundle.surfaces[0]!.pillar, "frontend", "chrome-extension surface is frontend");
});

test("static-site surface (bare index.html) classifies as frontend pillar", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "index.html": "<!DOCTYPE html><html><body>Hi</body></html>\n",
      "script.js": "console.log('hello');\n",
    }),
    { projectName: "landing" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  // The root surface should be detected as static-site → frontend.
  const s = bundle.surfaces.find((x) => x.role === "static-site") ?? bundle.surfaces[0]!;
  assert.equal(s.pillar, "frontend", "static-site surface is frontend");
});

test("Tauri desktop surface (src-tauri/ dir) classifies as frontend pillar", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({
        name: "tauri-app",
        version: "1.0.0",
        dependencies: { "@tauri-apps/api": "^2.0.0" },
        devDependencies: { vite: "^5.0.0" },
      }),
      "index.html": "<!DOCTYPE html><html></html>\n",
      "src/main.ts": "import { invoke } from '@tauri-apps/api/core';\n",
      "src-tauri/Cargo.toml": "[package]\nname = \"tauri-app\"\n",
      "src-tauri/src/main.rs": "fn main() {}\n",
    }),
    { projectName: "tauri-app" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const s = bundle.surfaces[0]!;
  assert.equal(s.pillar, "frontend", "Tauri desktop surface is frontend");
});

test("express server surface classifies as backend pillar", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({
        name: "my-api",
        version: "1.0.0",
        dependencies: { express: "^4.18.2" },
      }),
      "server.js": "const express = require('express');\nconst app = express();\n",
    }),
    { projectName: "my-api" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  assert.equal(bundle.surfaces[0]!.pillar, "backend", "express server is backend");
});

test("vite frontend surface classifies as frontend pillar", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({
        name: "spa",
        version: "1.0.0",
        devDependencies: { vite: "^5.0.0" },
        dependencies: { react: "^18.0.0", "react-dom": "^18.0.0" },
      }),
      "index.html": "<!DOCTYPE html><html></html>\n",
      "src/main.tsx": "import React from 'react';\n",
    }),
    { projectName: "spa" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  assert.equal(bundle.surfaces[0]!.pillar, "frontend", "vite+react surface is frontend");
});

// ── Pillar grouping in the overview map ────────────────────────────────────────

test("multi-surface overview: pillar nodes present and branch nodes grouped under them", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      // Backend surface — express
      "backend/package.json": JSON.stringify({
        name: "backend",
        version: "1.0.0",
        dependencies: { express: "^4.18.2" },
      }),
      "backend/server.ts": "import express from 'express';\n",
      // Frontend surface — vite
      "frontend/package.json": JSON.stringify({
        name: "frontend",
        version: "1.0.0",
        devDependencies: { vite: "^5.0.0" },
      }),
      "frontend/index.ts": "export const app = true;\n",
    }),
    { projectName: "MyApp" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const overview = findMap(bundle.maps, "business");
  assert.ok(overview, "multi-surface must have a 'business' overview map");

  // There should be exactly 2 pillar nodes.
  const pillarNodes = overview!.nodes.filter((n) => n.kind === "pillar");
  assert.equal(pillarNodes.length, 2, "overview must have exactly 2 pillar nodes");

  // Pillar labels must be "Frontend" and "Backend".
  const pillarLabels = new Set(pillarNodes.map((n) => n.label));
  assert.ok(pillarLabels.has("Frontend"), "Frontend pillar node must exist");
  assert.ok(pillarLabels.has("Backend"), "Backend pillar node must exist");

  // Each pillar node must carry the correct `pillar` field.
  for (const pn of pillarNodes) {
    assert.ok(
      pn.pillar === "frontend" || pn.pillar === "backend",
      `pillar node "${pn.id}" must have pillar field set`,
    );
    assert.equal(pn.label, pn.pillar === "frontend" ? "Frontend" : "Backend");
  }

  // Branch nodes must carry a `pillar` field.
  const branchNodes = overview!.nodes.filter((n) => n.kind === "branch");
  assert.equal(branchNodes.length, 2, "two branch nodes");
  for (const bn of branchNodes) {
    assert.ok(bn.pillar, `branch node "${bn.id}" must have a pillar field`);
    assert.ok(bn.mapId, `branch node "${bn.id}" must have a mapId`);
  }

  // "contains" edges must connect each pillar to its branches.
  const containsEdges = overview!.edges.filter((e) => e.kind === "contains");
  assert.equal(
    containsEdges.length,
    2,
    "overview must have 2 contains edges (one per branch)",
  );

  // Every contains edge must go from a pillar node to a branch node.
  const pillarNodeIds = new Set(pillarNodes.map((n) => n.id));
  const branchNodeIds = new Set(branchNodes.map((n) => n.id));
  for (const e of containsEdges) {
    assert.ok(pillarNodeIds.has(e.from), `contains edge ${e.id} 'from' must be a pillar node`);
    assert.ok(branchNodeIds.has(e.to), `contains edge ${e.id} 'to' must be a branch node`);
  }
});

test("single-pillar overview: only non-empty pillar node is emitted", async () => {
  // Both surfaces are backend — no frontend pillar node should appear.
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "api/package.json": JSON.stringify({
        name: "api",
        version: "1.0.0",
        dependencies: { express: "^4.18.2" },
      }),
      "api/server.ts": "import express from 'express';\n",
      "worker/package.json": JSON.stringify({
        name: "worker",
        version: "1.0.0",
        dependencies: { express: "^4.18.2" },
      }),
      "worker/index.ts": "export default {};\n",
    }),
    { projectName: "AllBackend" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const overview = findMap(bundle.maps, "business");
  assert.ok(overview, "multi-surface project must still have a business overview");

  const pillarNodes = overview!.nodes.filter((n) => n.kind === "pillar");
  assert.equal(pillarNodes.length, 1, "only the backend pillar node should be emitted");
  assert.equal(pillarNodes[0]!.label, "Backend");
});

test("branch nodes in overview retain mapId linking to per-branch flow maps", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "backend/package.json": JSON.stringify({
        name: "backend",
        version: "1.0.0",
        dependencies: { express: "^4.18.2" },
      }),
      "backend/server.ts": "import express from 'express';\n",
      "frontend/package.json": JSON.stringify({
        name: "frontend",
        version: "1.0.0",
        devDependencies: { vite: "^5.0.0" },
      }),
      "frontend/index.ts": "export const app = true;\n",
    }),
    { projectName: "MyApp" },
  );

  const overview = findMap(bundle.maps, "business");
  assert.ok(overview, "overview map must exist");

  const branchNodes = overview!.nodes.filter((n) => n.kind === "branch");
  for (const bn of branchNodes) {
    assert.ok(bn.mapId, `branch node "${bn.id}" must have a mapId`);
    const target = findMap(bundle.maps, bn.mapId!);
    assert.ok(target, `mapId "${bn.mapId}" must reference an existing map`);
    assert.equal(target!.scope, "surface", "drill-in map must have scope:'surface'");
  }
});
