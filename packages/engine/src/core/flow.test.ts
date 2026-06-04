/**
 * Flow discovery tests — ZERO model spend for deterministic cases; a
 * MockModelClient for LLM-mode cases.
 *
 * Covers:
 *   - Deterministic fallback: one step per surface, ids/orders contiguous.
 *   - LLM mode: model returns a valid step array → steps are mapped to chapters.
 *   - Hallucination drop: a graphNodeId not in the real graph is silently dropped;
 *     real ones survive; the resulting bundle validates.
 *   - citationIds on flow steps are validated (only real citation ids survive).
 *   - NDJSON stream ordering: the `flow` event appears BEFORE the first
 *     `chapter_start` event.
 *
 * All tests use the same `ModelClient` interface as `narrate.ts` (the mock
 * pattern is copied from `narrate.test.ts` in the same package).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { validateBundle } from "@tome/shared";
import type { ModelClient } from "./narrate.js";
import {
  discoverFlow,
  assignFlowChapterIds,
  type FlowDiscoveryInput,
} from "./flow.js";
import { toEvents } from "./ndjson.js";
import { scanWithPlatform } from "./scan.js";
import type { DirEntry, FileSource, Platform } from "../platform/types.js";
import type { DependencyGraph } from "@tome/shared";
import type { DetectedSurface } from "./entrypoints.js";

// ── Minimal in-memory helpers ────────────────────────────────────────────────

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
    sourceRef: "flow-test-fixture",
  };
}

/** A minimal DetectedSurface for direct discoverFlow tests. */
function minimalSurface(id: string, name: string, entryFile: string): DetectedSurface {
  return {
    id,
    name,
    dir: "",
    manifestRel: null,
    entryPoints: [{ file: entryFile, symbol: null }],
    files: [entryFile],
  };
}

/** Build a minimal graph with the given node ids. */
function minimalGraph(nodeIds: string[]): DependencyGraph {
  return {
    nodes: nodeIds.map((id) => ({ id, label: id, type: "file" as const })),
    edges: [],
  };
}

/** An empty FileMap (no README, no source samples needed for these unit tests). */
const EMPTY_FILE_MAP = new Map<string, { content: string; size: number; ext: string }>();

// ── MockModelClient matching the ModelClient interface from narrate.ts ───────

/** A ModelClient that records calls and returns canned replies in order. */
class MockModelClient implements ModelClient {
  calls = 0;
  prompts: string[] = [];
  constructor(private readonly replies: string[]) {}

  async complete(req: { system: string; prompt: string; model: string }) {
    this.prompts.push(req.prompt);
    const reply = this.replies[Math.min(this.calls, this.replies.length - 1)]!;
    this.calls++;
    return { text: reply, usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 } };
  }
}

// ── Deterministic fallback ────────────────────────────────────────────────────

test("deterministic fallback: one step per surface, ids are fs-NN, orders contiguous", async () => {
  const surfaces = [
    minimalSurface("backend", "Backend", "src/server.ts"),
    minimalSurface("frontend", "Frontend", "src/app.ts"),
  ];
  const graph = minimalGraph(["src/server.ts", "src/app.ts"]);

  const { steps } = await discoverFlow({
    surfaces,
    graph,
    fileMap: EMPTY_FILE_MAP,
    projectName: "test",
  });

  assert.equal(steps.length, 2, "one step per surface");

  // ids must be fs-NN
  assert.equal(steps[0]!.id, "fs-00");
  assert.equal(steps[1]!.id, "fs-01");

  // orders must be contiguous 0..N-1
  const orders = steps.map((s) => s.order).sort((a, b) => a - b);
  assert.deepEqual(orders, [0, 1], "orders contiguous 0..N-1");

  // chapterId is placeholder (filled in by assignFlowChapterIds later)
  for (const step of steps) {
    assert.equal(step.chapterId, "", "chapterId placeholder before assignment");
  }
});

test("deterministic fallback: graphNodeIds are the entry-point files (validated against graph)", async () => {
  const surfaces = [minimalSurface("backend", "Backend", "server.ts")];
  const graph = minimalGraph(["server.ts", "lib/utils.ts"]);

  const { steps } = await discoverFlow({
    surfaces,
    graph,
    fileMap: EMPTY_FILE_MAP,
    projectName: "test",
  });

  assert.equal(steps.length, 1);
  // The deterministic flow uses the entry-point file as graphNodeId; it must
  // survive validation because it's a real graph node.
  assert.deepEqual(steps[0]!.graphNodeIds, ["server.ts"]);
});

// ── LLM mode ─────────────────────────────────────────────────────────────────

test("LLM mode: model-returned steps are mapped to chapters, orders are contiguous and unique", async () => {
  const surfaces = [minimalSurface("backend", "Backend", "server.ts")];
  const graph = minimalGraph(["server.ts", "auth.ts", "handler.ts"]);

  // The model returns a valid three-step flow array.
  const modelFlow = JSON.stringify([
    { title: "Launch the app", summary: "Server starts up.", surfaceId: "backend", graphNodeIds: ["server.ts"] },
    { title: "Sign in", summary: "User authenticates.", surfaceId: "backend", graphNodeIds: ["auth.ts"] },
    { title: "Run a command", summary: "User triggers an action.", surfaceId: "backend", graphNodeIds: ["handler.ts"] },
  ]);
  const client = new MockModelClient([modelFlow]);

  const { steps } = await discoverFlow({
    surfaces,
    graph,
    fileMap: EMPTY_FILE_MAP,
    projectName: "test",
    client,
    model: "opus",
  });

  // Model was called exactly once (flow discovery).
  assert.equal(client.calls, 1);

  assert.equal(steps.length, 3, "three steps from the model");

  // ids must be fs-NN
  for (let i = 0; i < steps.length; i++) {
    assert.equal(steps[i]!.id, `fs-0${i}`);
    assert.equal(steps[i]!.order, i, `order must be ${i}`);
  }

  // Orders unique.
  const orders = steps.map((s) => s.order);
  assert.equal(new Set(orders).size, orders.length, "orders must be unique");

  // Titles match the model's output.
  assert.equal(steps[0]!.title, "Launch the app");
  assert.equal(steps[1]!.title, "Sign in");
  assert.equal(steps[2]!.title, "Run a command");
});

test("LLM mode: model steps are wired to chapter ids by assignFlowChapterIds", async () => {
  const surfaces = [
    minimalSurface("backend", "Backend", "server.ts"),
    minimalSurface("frontend", "Frontend", "app.ts"),
  ];
  const graph = minimalGraph(["server.ts", "app.ts"]);

  const modelFlow = JSON.stringify([
    { title: "Open the app", graphNodeIds: ["app.ts"] },
    { title: "Connect to server", graphNodeIds: ["server.ts"] },
  ]);
  const client = new MockModelClient([modelFlow]);

  const { steps } = await discoverFlow({
    surfaces,
    graph,
    fileMap: EMPTY_FILE_MAP,
    projectName: "test",
    client,
    model: "opus",
  });

  // Simulate chapter-building result: one chapter per step in order.
  const chaptersByOrder = new Map([
    [0, "ch-00"],
    [1, "ch-01"],
  ]);
  const flow = assignFlowChapterIds(steps, chaptersByOrder);

  assert.equal(flow.length, 2, "two steps survive");
  assert.equal(flow[0]!.chapterId, "ch-00", "step 0 gets chapter ch-00");
  assert.equal(flow[1]!.chapterId, "ch-01", "step 1 gets chapter ch-01");
});

// ── Hallucination drop ────────────────────────────────────────────────────────

test("hallucination drop: graphNodeId not in graph is silently dropped, real ones survive", async () => {
  const surfaces = [minimalSurface("backend", "Backend", "server.ts")];
  const graph = minimalGraph(["server.ts", "real-module.ts"]);

  // Model proposes one real node and one hallucinated node.
  const modelFlow = JSON.stringify([
    {
      title: "Start the service",
      graphNodeIds: ["server.ts", "hallucinated/phantom.ts", "real-module.ts"],
    },
  ]);
  const client = new MockModelClient([modelFlow]);

  const { steps } = await discoverFlow({
    surfaces,
    graph,
    fileMap: EMPTY_FILE_MAP,
    projectName: "test",
    client,
    model: "opus",
  });

  assert.equal(steps.length, 1);
  const gids = steps[0]!.graphNodeIds ?? [];

  // Real nodes survive.
  assert.ok(gids.includes("server.ts"), "real node server.ts must survive");
  assert.ok(gids.includes("real-module.ts"), "real node real-module.ts must survive");

  // Hallucinated node must be dropped.
  assert.ok(
    !gids.includes("hallucinated/phantom.ts"),
    "hallucinated graphNodeId must be dropped",
  );
});

test("hallucination drop: bundle still validates when hallucinated graphNodeIds are dropped", async () => {
  // This test drives through the full pipeline to confirm the resulting bundle
  // validates (no dangling graph node refs in flow steps).
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "halluc-test", version: "1.0.0", main: "index.ts" }),
      "index.ts": "export const x = 1;\n",
    }),
    {
      projectName: "halluc-test",
      // Mock client: LLM mode; returns a flow step that proposes a real node
      // (index.ts) AND a phantom node. Only index.ts should survive.
      narrator: {
        client: new MockModelClient([
          // First call = flow discovery. Return a step with a phantom graphNodeId.
          JSON.stringify([
            { title: "Start the app", graphNodeIds: ["index.ts", "phantom/does-not-exist.ts"] },
          ]),
          // Subsequent calls = chapter narration. Return honest narration.
          JSON.stringify({
            blocks: [
              { type: "heading", level: "exec", text: "Opening for Business", depth: 1 },
            ],
            citations: [],
          }),
        ]),
        model: "opus",
        provider: "test",
      },
    },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle must validate after hallucination drop:\n${errors.join("\n")}`);

  // No graphNodeId in any flow step points at a node that doesn't exist.
  const graphNodeIds = new Set((bundle.graph?.nodes ?? []).map((n) => n.id));
  for (const step of bundle.flow ?? []) {
    for (const gid of step.graphNodeIds ?? []) {
      assert.ok(
        graphNodeIds.has(gid),
        `flow step ${step.id}: graphNodeId "${gid}" must resolve to a real graph node`,
      );
    }
  }
});

// ── citationIds validation ───────────────────────────────────────────────────

test("citationIds on flow steps: only real citation ids survive in the bundle", async () => {
  // discoverFlow never carries citationIds (they are verified and attached
  // only during chapter narration). So we verify the contract at the bundle
  // level: every citationId on a flow step in the final bundle resolves to
  // a key in bundle.citations.
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify({ name: "cite-flow-test", version: "1.0.0" }),
      "index.ts": "export const y = 2;\nexport const z = 3;\n",
    }),
    { projectName: "cite-flow-test" },
  );

  // For every flow step, every citationId must resolve.
  for (const step of bundle.flow ?? []) {
    for (const cid of step.citationIds ?? []) {
      assert.ok(
        bundle.citations[cid] !== undefined,
        `flow step ${step.id}: citationId "${cid}" must resolve to a real citation`,
      );
    }
  }

  // The bundle itself must validate (which applies the same referential check).
  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle must validate:\n${errors.join("\n")}`);
});

// ── NDJSON stream ordering ────────────────────────────────────────────────────

test("NDJSON stream: 'flow' event appears BEFORE the first 'chapter_start' event", () => {
  // Build a minimal but valid bundle with a flow spine and two chapters.
  const bundle = {
    schemaVersion: "1.0" as const,
    generator: { name: "tome", version: "0.1.0", generatedAt: new Date().toISOString() },
    model: { provider: "test", name: "opus", qualityTier: "opus-grade" as const },
    source: { type: "folder" as const, ref: "test" },
    project: { name: "test", analogy: "business" as const, primaryLanguage: "ts" },
    surfaces: [],
    book: {
      cover: { title: "Test" },
      chapters: [
        {
          id: "ch-00",
          order: 0,
          businessTitle: "Opening for Business",
          status: "pending" as const,
          blocks: [],
        },
        {
          id: "ch-01",
          order: 1,
          businessTitle: "Serving a Customer",
          status: "pending" as const,
          blocks: [],
        },
      ],
    },
    citations: {},
    flow: [
      { id: "fs-00", order: 0, title: "Launch", chapterId: "ch-00" },
      { id: "fs-01", order: 1, title: "Use", chapterId: "ch-01" },
    ],
  };

  const events = toEvents(bundle);

  const flowIndex = events.findIndex((e) => e.type === "flow");
  const firstChapterStartIndex = events.findIndex((e) => e.type === "chapter_start");

  assert.ok(flowIndex !== -1, "a 'flow' event must be present in the stream");
  assert.ok(firstChapterStartIndex !== -1, "at least one 'chapter_start' event must be present");
  assert.ok(
    flowIndex < firstChapterStartIndex,
    `'flow' event (index ${flowIndex}) must come BEFORE first 'chapter_start' (index ${firstChapterStartIndex})`,
  );
});

test("NDJSON stream: 'flow' event is NOT emitted when bundle.flow is absent", () => {
  const bundle = {
    schemaVersion: "1.0" as const,
    generator: { name: "tome", version: "0.1.0", generatedAt: new Date().toISOString() },
    model: { provider: "test", name: "opus", qualityTier: "opus-grade" as const },
    source: { type: "folder" as const, ref: "test" },
    project: { name: "test", analogy: "business" as const, primaryLanguage: "ts" },
    surfaces: [],
    book: {
      cover: { title: "Test" },
      chapters: [
        { id: "ch-00", order: 0, businessTitle: "Opening for Business", status: "pending" as const, blocks: [] },
      ],
    },
    citations: {},
    // No `flow` field at all.
  };

  const events = toEvents(bundle);
  const flowEvents = events.filter((e) => e.type === "flow");
  assert.equal(flowEvents.length, 0, "no 'flow' event when bundle.flow is absent/empty");
});

// ── assignFlowChapterIds edge case ───────────────────────────────────────────

test("assignFlowChapterIds: steps whose order has no chapter are honestly dropped", () => {
  const steps = [
    { id: "fs-00", order: 0, title: "A", chapterId: "" },
    { id: "fs-01", order: 1, title: "B", chapterId: "" }, // no chapter at order 1
    { id: "fs-02", order: 2, title: "C", chapterId: "" },
  ];
  // Chapter map only has order 0 and 2 — order 1 was truncated.
  const chaptersByOrder = new Map([
    [0, "ch-00"],
    [2, "ch-02"],
  ]);

  const flow = assignFlowChapterIds(steps, chaptersByOrder);

  // Step at order 1 must be dropped (no chapter for it).
  assert.equal(flow.length, 2, "step with no chapter is dropped");
  assert.ok(flow.some((s) => s.id === "fs-00"), "fs-00 survives");
  assert.ok(flow.some((s) => s.id === "fs-02"), "fs-02 survives");
  assert.ok(!flow.some((s) => s.id === "fs-01"), "fs-01 is dropped (no chapter at order 1)");

  // The surviving steps carry real chapterIds.
  assert.equal(flow.find((s) => s.id === "fs-00")!.chapterId, "ch-00");
  assert.equal(flow.find((s) => s.id === "fs-02")!.chapterId, "ch-02");
});

// ── LLM fallback on model failure ─────────────────────────────────────────────

test("LLM mode falls back to deterministic when model returns malformed JSON", async () => {
  const surfaces = [minimalSurface("backend", "Backend", "server.ts")];
  const graph = minimalGraph(["server.ts"]);

  // Model returns garbage — flow.ts must fall back to deterministic.
  const client = new MockModelClient(["this is definitely not a JSON array"]);

  const { steps } = await discoverFlow({
    surfaces,
    graph,
    fileMap: EMPTY_FILE_MAP,
    projectName: "test",
    client,
    model: "opus",
  });

  // Deterministic fallback: one step per surface.
  assert.equal(steps.length, 1, "deterministic fallback: one step per surface");
  assert.equal(steps[0]!.id, "fs-00");
  assert.equal(steps[0]!.title, "Use Backend", "fallback title pattern: 'Use <Name>'");
});
