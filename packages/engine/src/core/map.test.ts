/**
 * Flow-spine, dependency-graph, and pillar-classification tests.
 *
 * This file tests the home-view contract:
 *
 *   - `bundle.flow` is the user-journey spine (non-empty, referentially intact).
 *   - `bundle.graph` is the dependency lens (nodes + edges from imports).
 *   - Pillar classification (frontend/backend) is deterministic and tested
 *     via `surface.pillar`.
 *
 * Driven through `scanWithPlatform` over an in-memory FileSource.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBundle } from "@tome/shared";
import { scanWithPlatform } from "./scan.js";
import type { DirEntry, FileSource, Platform } from "../platform/types.js";

// ── In-memory file source ─────────────────────────────────────────────────────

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

// ── Flow spine tests ──────────────────────────────────────────────────────────

test("bundle.flow IS the home view (present and non-empty)", async () => {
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

  // flow must be present and valid.
  assert.ok(Array.isArray(bundle.flow), "bundle.flow must be an array");
  assert.ok((bundle.flow?.length ?? 0) >= 1, "bundle.flow must have ≥1 step");
});

test("flow steps reference real chapter ids (referential integrity)", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "backend/package.json": JSON.stringify({ name: "backend", version: "1.0.0" }),
      "backend/index.ts": "export const api = true;\n",
      "frontend/package.json": JSON.stringify({ name: "frontend", version: "1.0.0" }),
      "frontend/index.ts": "export const app = true;\n",
    }),
    { projectName: "MyApp" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const chapterIds = new Set(bundle.book.chapters.map((c) => c.id));
  for (const step of bundle.flow ?? []) {
    assert.ok(
      chapterIds.has(step.chapterId),
      `flow step ${step.id}: chapterId "${step.chapterId}" must exist in bundle.book.chapters`,
    );
  }
});

test("flow step graphNodeIds (when present) reference real graph nodes", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "gni", version: "1.0.0", main: "index.ts" }),
      "index.ts": 'import { helper } from "./lib/helper.js";\nexport const x = helper;\n',
      "lib/helper.ts": "export const helper = 1;\n",
    }),
    { projectName: "gni" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const graphNodeIds = new Set((bundle.graph?.nodes ?? []).map((n) => n.id));
  for (const step of bundle.flow ?? []) {
    for (const gid of step.graphNodeIds ?? []) {
      assert.ok(
        graphNodeIds.has(gid),
        `flow step ${step.id}: graphNodeId "${gid}" must exist in bundle.graph.nodes`,
      );
    }
  }
});

// ── Dependency graph tests ────────────────────────────────────────────────────

test("dependency graph: import edges resolved between in-repo files", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "wired", version: "1.0.0" }),
      "index.ts":
        'import { auth } from "./services/auth.js";\nexport const x = auth;\n',
      "services/auth.ts": "export function auth() { return true; }\n",
    }),
    { projectName: "wired" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const edges = bundle.graph?.edges ?? [];
  assert.ok(
    edges.some((e) => e.from === "index.ts" && e.to === "services/auth.ts"),
    "index.ts → services/auth.ts edge must be resolved in the graph",
  );
});

// ── Pillar classification tests (still deterministic — tested via surface) ────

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

// ── Platform-noise exclusion (still relevant — graph-level) ──────────────────

test("android/ and ios/ dirs are excluded from surfaces and graph", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "pubspec.yaml": "name: my_app\nflutter:\n  uses-material-design: true\n",
      "lib/main.dart": "void main() {}\n",
      "lib/screens/home.dart": "class HomeScreen {}\n",
      "android/app/build.gradle.kts": "plugins { id 'com.android.application' }\n",
      "android/app/src/main/AndroidManifest.xml": "<manifest/>\n",
      "ios/Runner/AppDelegate.swift": "import UIKit\n",
      "ios/Runner/Info.plist": "<plist/>\n",
    }),
    { projectName: "my_app" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  for (const s of bundle.surfaces) {
    assert.ok(
      !s.path?.startsWith("android") && !s.path?.startsWith("ios"),
      `surface ${s.id} should not be rooted in android/ or ios/`,
    );
  }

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
