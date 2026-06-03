/**
 * Narration core tests — ZERO model spend. A `MockModelClient` returns canned
 * JSON; we assert the honesty mechanisms hold:
 *   - a citation whose snippet MATCHES the real source survives,
 *   - a citation whose snippet does NOT match is DROPPED (and its inline marker
 *     is rewritten out of the prose),
 *   - a `why` callout with no provenance is downgraded to `unknown`,
 *   - `parseNarration` tolerates ```json fences,
 *   - `narrateChapter` retries up to 3 times on malformed JSON or a thrown call,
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

test("narrateChapter retries on malformed JSON and succeeds on the second attempt", async () => {
  // Supply a zero-backoff override so this test doesn't wait 600ms.
  const client = new MockModelClient(["this is not json at all", cannedNarration()]);
  const result = await narrateChapter(CTX, client, "opus");
  assert.equal(client.calls, 2, "client called exactly twice (one retry)");
  assert.ok(result.blocks.length > 0, "second attempt produced blocks");
  // The retry prompt must carry the parse-error feedback.
  assert.match(client.prompts[1]!, /NOT VALID JSON/);
});

test("narrateChapter throws NarrationError after all 3 attempts fail (chapter stays pending)", async () => {
  const client = new MockModelClient(["garbage", "still garbage", "still garbage"]);
  await assert.rejects(() => narrateChapter(CTX, client, "opus"), /narration failed/);
  assert.equal(client.calls, 3, "exactly three attempts, then give up");
});

test("narrateChapter retries a thrown call error and succeeds on the next attempt", async () => {
  // A client that throws on the first call, then returns valid narration.
  let calls = 0;
  const throwingClient: ModelClient = {
    async complete(req) {
      calls++;
      if (calls === 1) {
        throw new Error("Claude CLI call timed out after 300000ms (model was still running).");
      }
      return { text: cannedNarration(), usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.01 } };
    },
  };
  const result = await narrateChapter(CTX, throwingClient, "opus");
  assert.equal(calls, 2, "client called twice (one throw, one success)");
  assert.ok(result.blocks.length > 0, "second attempt produced blocks after a thrown call");
  // Usage from the successful second call must be present.
  assert.ok(result.usage?.inputTokens === 100);
});

test("narrateChapter accumulates usage across retries (all calls return a response)", async () => {
  // Three calls each return a response + usage; all three responses are received
  // (even the bad-JSON ones) so all three usage chunks are merged.
  let calls = 0;
  const multiClient: ModelClient = {
    async complete() {
      calls++;
      const text = calls < 3 ? "bad json" : cannedNarration();
      return { text, usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 } };
    },
  };
  const result = await narrateChapter(CTX, multiClient, "opus");
  assert.equal(calls, 3);
  // All three responses were received, so all usage chunks accumulate.
  assert.equal(result.usage?.inputTokens, 30, "input tokens from all 3 calls merged");
  assert.equal(result.usage?.outputTokens, 15, "output tokens from all 3 calls merged");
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
    // The model is called once for LLM flow discovery (which falls back to
    // deterministic because PipelineMock returns narration JSON, not a flow
    // array) plus once per narrated chapter. With maxChapters=1 and a single
    // surface (1 chapter), total calls = 2 (flow + narration).
    assert.ok(mock.calls >= 1, "model client was invoked");
    const complete = bundle.book.chapters.filter((c) => c.status === "complete");
    assert.equal(complete.length, 1, "exactly one chapter complete");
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

    // The narrate progress events only cover the narration stage (not the
    // flow discovery call). So starts/dones count the chapters, not total calls.
    const starts = events.filter((e) => e.type === "chapter_start");
    const dones = events.filter((e) => e.type === "chapter_done");
    assert.equal(starts.length, 1, "exactly one chapter_start under maxChapters=1");
    assert.equal(dones.length, 1, "exactly one chapter_done (so done never exceeds total)");
    // mock.calls includes flow-discovery call + narration call(s).
    assert.ok(mock.calls >= 1, "model invoked at least once");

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

test("narrator progress: maxChapters=2 emits chapter_starts with total≤2 and 0-based indices", async () => {
  // The fixture has one surface → one flow step → one chapter under the new
  // flow-driven spine. maxChapters=2 caps at 1 (only 1 chapter available).
  // The model is also called once for LLM flow discovery (which falls back to
  // deterministic since PipelineMock returns narration JSON, not a flow array).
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

    // One chapter was narrated (the cap of 2 is higher than the 1 available).
    assert.ok(starts.length >= 1, "at least one chapter_start emitted");
    assert.equal(starts.length, dones.length, "chapter_start and chapter_done must be balanced");

    // model was invoked for flow discovery + narration chapter(s).
    assert.ok(mock.calls >= 1, "model invoked at least once");

    // Indices must be 0-based and total must equal the actual narrated count.
    for (let i = 0; i < starts.length; i++) {
      assert.equal(starts[i]!.index, i, `chapter_start index must be ${i}`);
      assert.equal(starts[i]!.total, starts.length, "total must equal the actual narrated chapter count");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ── New robustness tests (added by Sam for the 3-attempt retry fix) ─────────

test("narrateChapter throws on attempts 1+2, succeeds on attempt 3 (full-exhaust-then-recover)", async () => {
  // Guards: the retry loop goes the full distance before returning a result.
  // Any regression that short-circuits to 2 attempts would either succeed on
  // the wrong attempt or surface a NarrationError instead.
  let calls = 0;
  const client: ModelClient = {
    async complete() {
      calls++;
      if (calls <= 2) throw new Error(`transient failure on call ${calls}`);
      return { text: cannedNarration(), usage: { inputTokens: 20, outputTokens: 10, costUsd: 0.002 } };
    },
  };
  const result = await narrateChapter(CTX, client, "opus");
  assert.equal(calls, 3, "exactly 3 calls — both throw attempts + the successful one");
  assert.ok(result.blocks.length > 0, "blocks produced on the third attempt");
  // A thrown call carries no usage; only the successful 3rd call contributes.
  assert.equal(result.usage?.inputTokens, 20, "only the successful call's usage is present");
  assert.equal(result.usage?.outputTokens, 10);
});

test("narrateChapter recovers from alternating throw → parse-error → success", async () => {
  // Guards: the client and parse-error retry paths can both fire in the same
  // narration run and the result is still valid. The lastWasParseError flag
  // must switch correctly between calls so the prompts are right.
  let calls = 0;
  const client: ModelClient = {
    async complete(req) {
      calls++;
      if (calls === 1) {
        // First attempt: client throws — lastWasParseError must be cleared.
        throw new Error("connection refused on attempt 1");
      }
      if (calls === 2) {
        // Second attempt: returned but unparseable — lastWasParseError must be set.
        // The prompt for this retry should be the BASE prompt (not error-hint),
        // because the previous failure was a call-throw (not a parse error).
        assert.doesNotMatch(
          req.prompt,
          /NOT VALID JSON/,
          "after a call-throw the retry prompt must NOT carry the JSON-error hint",
        );
        return { text: "this is not json at all", usage: { inputTokens: 5, outputTokens: 2, costUsd: 0.0005 } };
      }
      // Third attempt: valid narration. The prompt MUST carry the JSON-error hint
      // because the previous failure WAS a parse error.
      assert.match(
        req.prompt,
        /NOT VALID JSON/,
        "after a parse failure the retry prompt must carry the JSON-error hint",
      );
      return { text: cannedNarration(), usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.01 } };
    },
  };
  const result = await narrateChapter(CTX, client, "opus");
  assert.equal(calls, 3, "exactly 3 calls to complete the sequence");
  assert.ok(result.blocks.length > 0, "valid blocks produced after throw→parse-error→success");
  // Usage from call 2 (parse error — response received) + call 3 (success) merged.
  // Call 1 threw so no usage from it.
  assert.equal(result.usage?.inputTokens, 105, "usage from calls 2+3 accumulated (call 1 threw)");
});

test("end-to-end: always-throwing narrator leaves chapters pending with 'Narration failed' notes; bundle validates", async () => {
  // Guards: the rewriteFailedChapterNote path that runs on a caught NarrationError
  // inside narrateAllChapters. The always-throwing client exhausts all 3 retry
  // attempts for EVERY chapter, so every chapter stays pending. The bundle must:
  //   1. still pass validateBundle (pending chapters are valid),
  //   2. carry a "Narration failed" callout (not the original "Narration pending"),
  //   3. that callout's markdown must mention "Re-narrate".
  // This also covers the case where the chapter stub DOES have the "Narration
  // pending" callout (the normal path in chapters.ts), confirming it is REWRITTEN
  // (not duplicated) and that the rewrite produces a schema-valid block.
  const dir = await makeProject();
  try {
    const throwingClient: ModelClient = {
      async complete() {
        throw new Error("upstream timeout: no response after 300000ms");
      },
    };
    const errorIds: string[] = [];
    const bundle = await scanWithPlatform(new NodePlatform(dir), {
      projectName: "fix",
      narrator: {
        client: throwingClient,
        model: "opus",
        provider: "claude-cli",
        onError: (id) => errorIds.push(id),
      },
    });

    // Every chapter must remain pending (nothing fabricated).
    assert.ok(
      bundle.book.chapters.every((c) => c.status === "pending"),
      "all chapters remain pending — nothing was fabricated",
    );

    // At least one failure was reported through onError.
    assert.ok(errorIds.length >= 1, "onError called for at least one chapter");

    // The original "Narration pending" stub note must have been REPLACED by
    // a "Narration failed" note for every pending chapter.
    for (const ch of bundle.book.chapters) {
      const pendingNote = ch.blocks.find(
        (b) => b.type === "callout" && b.title === "Narration pending",
      );
      assert.ok(
        !pendingNote,
        `chapter ${ch.id} must NOT still carry the original "Narration pending" stub`,
      );

      const failedNote = ch.blocks.find(
        (b) => b.type === "callout" && b.title === "Narration failed",
      );
      assert.ok(
        failedNote,
        `chapter ${ch.id} must have a "Narration failed" callout`,
      );
      assert.match(
        failedNote!.markdown ?? "",
        /Re-narrate/,
        `chapter ${ch.id}'s failure note must mention Re-narrate`,
      );
      // The failure reason must appear in the markdown (first line of the error, ≤200 chars).
      assert.match(
        failedNote!.markdown ?? "",
        /upstream timeout/,
        `chapter ${ch.id}'s failure note must embed the failure reason`,
      );
    }

    // The bundle with pending chapters passes schema validation.
    const { ok, errors } = validateBundle(bundle);
    assert.ok(ok, `pending-chapters bundle must validate; got:\n${errors.join("\n")}`);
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

    // The pending stub note must be HONEST — "Narration failed", not "Run Tome".
    for (const ch of bundle.book.chapters) {
      const failedNote = ch.blocks.find(
        (b) => b.type === "callout" && b.title === "Narration failed",
      );
      assert.ok(
        failedNote,
        `chapter ${ch.id} must have a "Narration failed" note block`,
      );
      assert.match(
        failedNote!.markdown ?? "",
        /Re-narrate/,
        "failed note must mention Re-narrate",
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
