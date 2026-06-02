/**
 * Narration core tests — ZERO model spend. A `MockModelClient` returns canned
 * JSON; we assert the honesty mechanisms hold:
 *   - a citation whose snippet MATCHES the real source survives,
 *   - a citation whose snippet does NOT match is DROPPED (and its inline marker
 *     is rewritten out of the prose),
 *   - a `why` callout with no provenance is downgraded to `unknown`,
 *   - `parseNarration` tolerates ```json fences,
 *   - `narrateChapter` retries ONCE on malformed JSON,
 *   - the narrated blocks/citations pass validateBundle when assembled,
 *   - the full pipeline (scanWithPlatform + narrator) marks chapters complete
 *     and stamps the real model.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { validateBundle, type TomeBundle } from "@tome/shared";
import {
  narrateChapter,
  parseNarration,
  qualityTierFor,
  type ModelClient,
  type ChapterContext,
} from "./core/narrate.js";
import { scanWithPlatform } from "./core/scan.js";
import { NodePlatform } from "./platform/node.js";

// ── The fixture source the citations are verified against ────────────────────
// Line numbers (1-based) matter: the "matching" citation cites lines 2-3.

const FIXTURE_SOURCE = [
  'const PORT = process.env.PORT || 3000;', // line 1
  'export function start() {', // line 2
  '  return server.listen(PORT);', // line 3
  '}', // line 4
].join("\n");

const CTX: ChapterContext = {
  chapterId: "ch-00",
  businessTitle: "Opening for Business",
  technicalTitle: "Startup",
  location: "src",
  files: [
    {
      path: "src/server.js",
      content: FIXTURE_SOURCE,
      language: "javascript",
      loc: 4,
    },
  ],
  facts: {
    fileCount: 1,
    totalLoc: 4,
    primaryLanguage: "javascript",
    dependencies: ["express"],
    entryPoints: ["src/server.js"],
  },
};

// ── Canned model output: one MATCHING cite (c1), one HALLUCINATED cite (c2) ──
// c1 snippet == real lines 2-3 of server.js → must survive.
// c2 snippet does NOT occur at server.js:1 → must be dropped, marker stripped.

function cannedNarration(): string {
  return JSON.stringify({
    blocks: [
      { type: "heading", level: "exec", text: "Opening for Business", depth: 1 },
      {
        type: "prose",
        level: "exec",
        markdown:
          "The shop opens when [server.js:2](tome:cite/c1) runs, and a phantom line [server.js:1](tome:cite/c2) that was never written.",
      },
      {
        type: "callout",
        level: "contributor",
        kind: "why",
        title: "Why bind a fixed port",
        markdown: "Documented choice.",
        provenance: { type: "comment", ref: "src/server.js:1" },
      },
      {
        // A second `why` with NO provenance — must be downgraded to unknown.
        type: "callout",
        level: "contributor",
        kind: "why",
        title: "Why this design",
        markdown: "No source for this — should become unknown.",
      },
      { type: "code", level: "deep", citationId: "c1", language: "js", caption: "The opener." },
      // A code block pointing at the dropped cite c2 — must be dropped.
      { type: "code", level: "deep", citationId: "c2", language: "js", caption: "Phantom." },
    ],
    citations: [
      {
        id: "c1",
        file: "src/server.js",
        startLine: 2,
        endLine: 3,
        symbol: "start",
        snippetStartLine: 2,
        snippet: "export function start() {\n  return server.listen(PORT);",
        language: "javascript",
      },
      {
        id: "c2",
        file: "src/server.js",
        startLine: 1,
        endLine: 1,
        symbol: "PHANTOM",
        snippetStartLine: 1,
        // This text does NOT appear at line 1 (real line 1 is the PORT const).
        snippet: "const SECRET_BACKDOOR = true;",
        language: "javascript",
      },
    ],
  });
}

/** A ModelClient returning canned text; records the prompts it was given. */
class MockModelClient implements ModelClient {
  calls = 0;
  prompts: string[] = [];
  constructor(private readonly replies: string[]) {}
  async complete(req: { system: string; prompt: string; model: string }) {
    this.prompts.push(req.prompt);
    const reply = this.replies[Math.min(this.calls, this.replies.length - 1)]!;
    this.calls++;
    return { text: reply, usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.01 } };
  }
}

// ── narrateChapter: verification + honesty ──────────────────────────────────

test("narrateChapter keeps the matching citation and DROPS the hallucinated one", async () => {
  const client = new MockModelClient([cannedNarration()]);
  const result = await narrateChapter(CTX, client, "opus");

  // Exactly one citation survived (c1); the hallucinated c2 was dropped.
  const ids = Object.keys(result.citations);
  assert.equal(ids.length, 1, "only the verified citation survives");
  assert.equal(result.droppedCitations, 1, "one citation dropped");

  const survivor = result.citations[ids[0]!]!;
  assert.equal(survivor.file, "src/server.js");
  assert.equal(survivor.startLine, 2);
  assert.equal(survivor.endLine, 3);
  assert.match(survivor.snippet, /export function start/);

  // The surviving citation's id is global+stable (prefixed by the chapter id).
  assert.match(ids[0]!, /^ch-00-c\d+$/);
});

test("narrateChapter strips the inline marker of a dropped citation from prose", async () => {
  const client = new MockModelClient([cannedNarration()]);
  const result = await narrateChapter(CTX, client, "opus");

  const prose = result.blocks.find((b) => b.type === "prose");
  assert.ok(prose?.markdown, "prose block present");
  // The surviving cite (c1→global) keeps a tome:cite link; the dropped one (c2)
  // must NOT leave any tome:cite marker behind.
  const markers = [...prose!.markdown!.matchAll(/tome:cite\/([^)]+)/g)];
  assert.equal(markers.length, 1, "exactly one inline citation marker remains");
  assert.ok(
    result.citations[markers[0]![1]!],
    "the remaining marker points at a real surviving citation",
  );
  assert.doesNotMatch(prose!.markdown!, /phantom line \[server\.js:1\]\(tome:cite/i);
});

test("narrateChapter downgrades a why callout with no provenance to unknown", async () => {
  const client = new MockModelClient([cannedNarration()]);
  const result = await narrateChapter(CTX, client, "opus");

  const whys = result.blocks.filter((b) => b.type === "callout" && b.kind === "why");
  assert.equal(whys.length, 2, "both why callouts present");
  // First why has real comment provenance.
  const documented = whys.find((b) => b.title === "Why bind a fixed port");
  assert.equal(documented?.provenance?.type, "comment");
  assert.equal(documented?.provenance?.ref, "src/server.js:1");
  // Second why had no provenance → must be unknown (never invented).
  const undocumented = whys.find((b) => b.title === "Why this design");
  assert.equal(undocumented?.provenance?.type, "unknown");
  assert.equal(result.downgradedWhys, 1);
});

test("narrateChapter drops a code block whose citation was hallucinated", async () => {
  const client = new MockModelClient([cannedNarration()]);
  const result = await narrateChapter(CTX, client, "opus");

  const codeBlocks = result.blocks.filter((b) => b.type === "code");
  assert.equal(codeBlocks.length, 1, "only the code block backed by a real cite survives");
  assert.ok(
    result.citations[codeBlocks[0]!.citationId!],
    "the surviving code block points at a real citation",
  );
});

test("narrated blocks + citations pass validateBundle when assembled", async () => {
  const client = new MockModelClient([cannedNarration()]);
  const result = await narrateChapter(CTX, client, "opus");

  const bundle: TomeBundle = {
    schemaVersion: "1.0",
    generator: { name: "tome", version: "0.1.0", generatedAt: new Date().toISOString() },
    model: { provider: "claude-cli", name: "opus", qualityTier: "opus-grade" },
    source: { type: "folder", ref: "/tmp/x", commit: null, branch: null, dirty: false },
    project: { name: "x", analogy: "business", primaryLanguage: "javascript" },
    surfaces: [],
    book: {
      cover: { title: "x" },
      chapters: [
        {
          id: "ch-00",
          order: 0,
          businessTitle: "Opening for Business",
          status: "complete",
          blocks: result.blocks,
          citationIds: Object.keys(result.citations),
        },
      ],
    },
    citations: result.citations,
  };

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `narrated bundle should validate, got:\n${errors.join("\n")}`);
});

// ── parseNarration: fences + retry ──────────────────────────────────────────

test("parseNarration extracts JSON from a ```json fenced block with preamble", () => {
  const text =
    "Sure, here is the chapter:\n```json\n" +
    JSON.stringify({ blocks: [{ type: "prose", level: "exec", markdown: "hi" }] }) +
    "\n```\nHope that helps!";
  const parsed = parseNarration(text);
  assert.equal(parsed.blocks.length, 1);
  assert.equal(parsed.blocks[0]!.markdown, "hi");
});

test("parseNarration finds the balanced object even with braces inside strings", () => {
  const text =
    'preamble {ignored not json} ' +
    JSON.stringify({ blocks: [{ type: "prose", level: "exec", markdown: "a } b { c" }] });
  const parsed = parseNarration(text);
  assert.equal(parsed.blocks[0]!.markdown, "a } b { c");
});

test("narrateChapter retries ONCE on malformed JSON, then succeeds", async () => {
  const client = new MockModelClient(["this is not json at all", cannedNarration()]);
  const result = await narrateChapter(CTX, client, "opus");
  assert.equal(client.calls, 2, "client called exactly twice (one retry)");
  assert.ok(result.blocks.length > 0, "second attempt produced blocks");
  // The retry prompt must carry the parse-error feedback.
  assert.match(client.prompts[1]!, /NOT VALID JSON/);
});

test("narrateChapter throws NarrationError after a failed retry (chapter stays pending)", async () => {
  const client = new MockModelClient(["garbage", "still garbage"]);
  await assert.rejects(() => narrateChapter(CTX, client, "opus"), /narration failed/);
  assert.equal(client.calls, 2, "exactly two attempts, then give up");
});

test("qualityTierFor maps models to honest tiers", () => {
  assert.equal(qualityTierFor("opus"), "opus-grade");
  assert.equal(qualityTierFor("claude-opus-4-8"), "opus-grade");
  assert.equal(qualityTierFor("sonnet"), "high");
  assert.equal(qualityTierFor("haiku"), "standard");
  assert.equal(qualityTierFor("llama3"), "sketch");
});

// ── Full pipeline: scanWithPlatform + narrator (mock) ────────────────────────

/** A narrator mock that narrates ANY chapter by citing the entry file's line 2. */
class PipelineMock implements ModelClient {
  calls = 0;
  async complete(req: { system: string; prompt: string; model: string }) {
    this.calls++;
    // Pull the first cited file path + its real line 2 out of the prompt so the
    // citation verifies against whatever chapter we're narrating.
    const fileMatch = req.prompt.match(/=== FILE: (\S+) /);
    const file = fileMatch?.[1] ?? "unknown";
    // Find line "2  <text>" in the rendered file (gutter is right-padded).
    const lineMatch = req.prompt.match(/\n\s*2  (.*)/);
    const line2 = lineMatch?.[1] ?? "";
    const reply = {
      blocks: [
        { type: "heading", level: "exec", text: "Narrated", depth: 1 },
        {
          type: "prose",
          level: "exec",
          markdown: `Opens at [${file}:2](tome:cite/c1).`,
        },
        { type: "code", level: "deep", citationId: "c1", language: "js" },
      ],
      citations: [
        {
          id: "c1",
          file,
          startLine: 2,
          endLine: 2,
          snippet: line2,
          language: "js",
        },
      ],
    };
    return { text: JSON.stringify(reply), usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 } };
  }
}

async function makeProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tome-narrate-"));
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "fix", version: "1.0.0", main: "src/index.js" }, null, 2),
  );
  await mkdir(join(dir, "src", "auth"), { recursive: true });
  await writeFile(
    join(dir, "src", "index.js"),
    ["import { check } from './auth/guard.js';", "export function start() {", "  return check();", "}"].join("\n") + "\n",
  );
  await writeFile(
    join(dir, "src", "auth", "guard.js"),
    ["// the bouncer", "export function check() {", "  return true;", "}"].join("\n") + "\n",
  );
  return dir;
}

test("scanWithPlatform + narrator marks chapters complete, stamps the real model, validates", async () => {
  const dir = await makeProject();
  try {
    const mock = new PipelineMock();
    const bundle = await scanWithPlatform(new NodePlatform(dir), {
      projectName: "fix",
      narrator: { client: mock, model: "opus", provider: "claude-cli" },
    });

    // Every chapter that had readable source is now complete.
    const complete = bundle.book.chapters.filter((c) => c.status === "complete");
    assert.ok(complete.length >= 1, "at least one chapter narrated");
    assert.ok(mock.calls >= 1, "model client was invoked");

    // The real model stamp replaced the deterministic one.
    assert.equal(bundle.model.provider, "claude-cli");
    assert.equal(bundle.model.name, "opus");
    assert.equal(bundle.model.qualityTier, "opus-grade");

    // Narrated chapters carry real, verified citations.
    for (const ch of complete) {
      for (const cid of ch.citationIds ?? []) {
        assert.ok(bundle.citations[cid], `citation ${cid} exists`);
      }
    }

    const { ok, errors } = validateBundle(bundle);
    assert.ok(ok, `narrated bundle validates, got:\n${errors.join("\n")}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scanWithPlatform narrator respects maxChapters (sample-first cost control)", async () => {
  const dir = await makeProject();
  try {
    const mock = new PipelineMock();
    const bundle = await scanWithPlatform(new NodePlatform(dir), {
      projectName: "fix",
      narrator: { client: mock, model: "sonnet", provider: "claude-cli", maxChapters: 1 },
    });
    assert.equal(mock.calls, 1, "only one chapter narrated under maxChapters=1");
    const complete = bundle.book.chapters.filter((c) => c.status === "complete");
    assert.equal(complete.length, 1, "exactly one chapter complete");
    // Some chapters remain pending — honest, not fabricated.
    assert.ok(
      bundle.book.chapters.some((c) => c.status === "pending"),
      "remaining chapters stay pending",
    );
    // sonnet → high tier.
    assert.equal(bundle.model.qualityTier, "high");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("narrator progress: maxChapters=1 emits exactly one chapter_start{index:0,total:1} + one chapter_done", async () => {
  const dir = await makeProject();
  try {
    const mock = new PipelineMock();
    const events: import("./core/scan.js").NarrateProgress[] = [];
    await scanWithPlatform(new NodePlatform(dir), {
      projectName: "fix",
      narrator: {
        client: mock,
        model: "opus",
        provider: "claude-cli",
        maxChapters: 1,
        onProgress: (ev) => events.push(ev),
      },
    });

    const starts = events.filter((e) => e.type === "chapter_start");
    const dones = events.filter((e) => e.type === "chapter_done");
    assert.equal(starts.length, 1, "exactly one chapter_start under maxChapters=1");
    assert.equal(dones.length, 1, "exactly one chapter_done (so done never exceeds total)");
    assert.equal(mock.calls, 1, "model invoked exactly once (cap strictly enforced)");

    const start = starts[0]!;
    assert.equal(start.type, "chapter_start");
    if (start.type === "chapter_start") {
      assert.equal(start.total, 1, "total is the CAPPED count, not the full chapter count");
      assert.equal(start.index, 0, "index is 0-based within the capped run");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("narrator progress: maxChapters=2 emits two chapter_starts with total=2 and indices 0,1", async () => {
  const dir = await makeProject();
  try {
    const mock = new PipelineMock();
    const events: import("./core/scan.js").NarrateProgress[] = [];
    await scanWithPlatform(new NodePlatform(dir), {
      projectName: "fix",
      narrator: {
        client: mock,
        model: "opus",
        provider: "claude-cli",
        maxChapters: 2,
        onProgress: (ev) => events.push(ev),
      },
    });

    const starts = events.filter(
      (e): e is Extract<typeof e, { type: "chapter_start" }> => e.type === "chapter_start",
    );
    const dones = events.filter((e) => e.type === "chapter_done");
    assert.equal(starts.length, 2, "exactly two chapter_starts under maxChapters=2");
    assert.equal(dones.length, 2, "exactly two chapter_done events");
    assert.equal(mock.calls, 2, "model invoked exactly twice");

    // Both starts carry the capped total (2) and 0-based indices in order.
    assert.deepEqual(starts.map((s) => s.total), [2, 2], "total is the capped count on both");
    assert.deepEqual(starts.map((s) => s.index), [0, 1], "indices are 0-based, in order");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a chapter left pending on model failure does not break the bundle", async () => {
  const dir = await makeProject();
  try {
    // A client that always returns garbage → every chapter fails → all pending.
    const failing: ModelClient = {
      async complete() {
        return { text: "not json", usage: undefined };
      },
    };
    const failures: string[] = [];
    const bundle = await scanWithPlatform(new NodePlatform(dir), {
      projectName: "fix",
      narrator: {
        client: failing,
        model: "opus",
        provider: "claude-cli",
        onError: (id) => failures.push(id),
      },
    });
    assert.ok(failures.length >= 1, "failures reported");
    // No chapter fabricated; all stay pending.
    assert.ok(
      bundle.book.chapters.every((c) => c.status === "pending"),
      "all chapters honestly left pending",
    );
    const { ok } = validateBundle(bundle);
    assert.ok(ok, "bundle still validates with pending chapters");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
