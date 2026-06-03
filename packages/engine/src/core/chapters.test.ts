/**
 * Flow-driven chapter building tests.
 *
 * The book spine is now the user journey (`FlowStep[]` from `flow.ts`), so
 * chapter building is 1-to-1 with flow steps — one chapter per step. These
 * tests verify:
 *
 *   - The deterministic fallback produces one step/chapter per surface,
 *     the bundle validates, and the flow spine is wired correctly.
 *   - Chapter `order` is contiguous and matches step order.
 *   - The opening chapter (order=0) carries a real code citation from its
 *     step's first graphNodeId file (the "front door" exhibit).
 *   - No "why" callouts are emitted in the deterministic pass.
 *   - No dangling chapter refs in surfaces or outline.
 *
 * Driven through `scanWithPlatform` over an in-memory FileSource (the same
 * platform seam the browser uses), so this is a full deterministic-scan check.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { validateBundle, type TomeBundle } from "@tome/shared";
import { scanWithPlatform } from "./scan.js";
import type { DirEntry, FileSource, Platform } from "../platform/types.js";

/** In-memory FileSource over a flat `Map<relPath, content>` (POSIX paths). */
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

function memoryPlatform(files: Record<string, string>): Platform {
  return {
    fs: new MemoryFileSource(new Map(Object.entries(files))),
    git: async () => null,
    sourceType: "folder",
    sourceRef: "flow-chapters-fixture",
  };
}

/** Assert the bundle has no reference to a chapter id that isn't in the book. */
function assertNoDanglingChapterRefs(bundle: TomeBundle): void {
  const chapterIds = new Set(bundle.book.chapters.map((c) => c.id));

  for (const s of bundle.surfaces) {
    for (const cid of s.chapterIds ?? []) {
      assert.ok(
        chapterIds.has(cid),
        `surface ${s.id} references unknown chapter "${cid}"`,
      );
    }
  }

  // flow steps must resolve to real chapters.
  for (const step of bundle.flow ?? []) {
    assert.ok(
      chapterIds.has(step.chapterId),
      `flow step ${step.id} chapterId "${step.chapterId}" must exist in chapters`,
    );
  }

  // outline must reference real chapters.
  const walkOutline = (
    nodes: { chapterId?: string; children?: unknown[] }[],
  ): void => {
    for (const node of nodes) {
      if (node.chapterId) {
        assert.ok(
          chapterIds.has(node.chapterId),
          `outline references unknown chapter "${node.chapterId}"`,
        );
      }
      if (Array.isArray(node.children)) {
        walkOutline(
          node.children as { chapterId?: string; children?: unknown[] }[],
        );
      }
    }
  };
  walkOutline(bundle.outline ?? []);
}

// ── Core flow-spine behaviour ─────────────────────────────────────────────────

test("single-surface project: one flow step, one chapter, bundle validates", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify(
        { name: "fixture", version: "1.0.0", main: "index.ts" },
        null,
        2,
      ),
      "index.ts": 'export { run } from "./code/engine.js";\n',
      "code/engine.ts":
        "export function run(): number {\n" +
        "  let total = 0;\n" +
        "  for (let i = 0; i < 10; i++) total += i;\n" +
        "  return total;\n" +
        "}\n",
    }),
    { projectName: "fixture" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  // One surface → deterministic fallback → one flow step → one chapter.
  assert.equal(bundle.surfaces.length, 1, "one surface");
  assert.ok((bundle.flow?.length ?? 0) >= 1, "at least one flow step");
  assert.equal(bundle.book.chapters.length, bundle.flow!.length, "chapters == flow steps");

  // chapter.order must be contiguous 0..N-1.
  const orders = bundle.book.chapters.map((c) => c.order).sort((a, b) => a - b);
  assert.deepEqual(
    orders,
    orders.map((_, i) => i),
    `chapter.order must be contiguous 0..N-1, got: ${orders.join(", ")}`,
  );

  assertNoDanglingChapterRefs(bundle);
});

test("no 'why' callouts in the deterministic pass", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "nowhy", version: "1.0.0" }),
      "index.ts": "export const x = 1;\n",
    }),
    { projectName: "nowhy" },
  );

  for (const ch of bundle.book.chapters) {
    for (const b of ch.blocks) {
      assert.notEqual(
        b.kind,
        "why",
        `chapter ${ch.id} must not contain a why callout in the deterministic pass`,
      );
    }
  }
});

test("flow spine: step ids are fs-00, fs-01… and orders are 0-based contiguous", async () => {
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

  const flow = bundle.flow ?? [];
  assert.ok(flow.length >= 1, "flow must have at least one step");

  // ids must be fs-NN.
  for (const step of flow) {
    assert.match(step.id, /^fs-\d{2}$/, `step id "${step.id}" must match fs-NN`);
  }

  // orders must be contiguous 0..N-1 and unique.
  const flowOrders = flow.map((s) => s.order).sort((a, b) => a - b);
  assert.deepEqual(
    flowOrders,
    flowOrders.map((_, i) => i),
    `flow step orders must be contiguous 0..N-1, got: ${flowOrders.join(", ")}`,
  );

  // The number of flow steps must equal the number of chapters.
  assert.equal(
    bundle.book.chapters.length,
    flow.length,
    "chapters count must equal flow steps count",
  );

  assertNoDanglingChapterRefs(bundle);
});

test("opening chapter (order=0) has businessTitle 'Opening for Business'", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "opener", version: "1.0.0" }),
      "index.ts": "export const x = 1;\n",
    }),
    { projectName: "opener" },
  );

  const opening = bundle.book.chapters.find((c) => c.order === 0);
  assert.ok(opening, "chapter at order=0 must exist");
  assert.equal(
    opening!.businessTitle,
    "Opening for Business",
    "order-0 chapter must have the canonical opening title",
  );
});

test("opening chapter (order=0) carries a real code citation from its entry file", async () => {
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify(
        { name: "cite-test", version: "1.0.0", main: "index.ts" },
        null,
        2,
      ),
      "index.ts": "export const x = 1;\nexport const y = 2;\n",
    }),
    { projectName: "cite-test" },
  );

  const opening = bundle.book.chapters.find((c) => c.order === 0);
  assert.ok(opening, "opening chapter must exist");

  const codeBlocks = opening!.blocks.filter((b) => b.type === "code");
  assert.ok(codeBlocks.length >= 1, "opening chapter must have at least one code block");

  // The citation must exist and have a real snippet.
  const cit = bundle.citations[codeBlocks[0]!.citationId!];
  assert.ok(cit, "opening chapter code block must have a real citation");
  assert.ok(cit!.snippet.length > 0, "citation snippet must be non-empty");
  assert.ok(cit!.file, "citation must have a file");
});

test("multi-surface: deterministic fallback produces one step per surface", async () => {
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

  // Two surfaces → two flow steps → two chapters.
  assert.equal(bundle.surfaces.length, 2, "two surfaces");
  assert.equal((bundle.flow?.length ?? 0), 2, "two flow steps (one per surface)");
  assert.equal(bundle.book.chapters.length, 2, "two chapters");

  assertNoDanglingChapterRefs(bundle);
});
