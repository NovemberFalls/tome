/**
 * Tests for bundleToMarkdown — the deterministic Markdown vault emitter.
 *
 * Covers:
 *   - Real bundle: load examples/tome.tome.json and assert correct file set.
 *   - Hand-built bundle: heading→#, prose passthrough, cite marker rewriting,
 *     mermaid fence, callout > [!, code block rendering.
 *   - Cite marker guarantee: no raw `tome:cite/` substring survives in any output.
 *   - Footnote structure: [^id]: annotation appears after the chapter content.
 *   - Determinism: two calls on the same bundle yield byte-identical output.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { bundleToMarkdown } from "./markdown.js";
import type { VaultFile } from "./markdown.js";
import type { TomeBundle } from "@tome/shared";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Deep-clone via JSON round-trip (bundles are pure JSON). */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Find a VaultFile by its path, asserting it exists. */
function getFile(files: VaultFile[], path: string): VaultFile {
  const f = files.find((v) => v.path === path);
  assert.ok(f, `expected a VaultFile at path "${path}"; got: ${files.map((v) => v.path).join(", ")}`);
  return f;
}

// ── Minimal hand-built bundle ─────────────────────────────────────────────────

/** Build a minimal but rich TomeBundle for unit assertions. */
function minimalBundle(): TomeBundle {
  return {
    schemaVersion: "1.0",
    generator: {
      name: "tome",
      version: "0.0.0-test",
      generatedAt: "2026-06-01T00:00:00Z",
    },
    model: {
      provider: "test-provider",
      name: "test-model",
      qualityTier: "sketch",
    },
    source: {
      type: "folder",
      ref: "/tmp/test-project",
      commit: null,
      branch: null,
      dirty: false,
    },
    project: {
      name: "test-project",
      analogy: "business",
      primaryLanguage: "typescript",
      languages: ["typescript"],
      surfaceCount: 1,
    },
    surfaces: [
      {
        id: "s1",
        name: "Main",
        entryPoints: [{ file: "src/index.ts", symbol: null }],
        chapterIds: ["ch-01"],
      },
    ],
    book: {
      cover: {
        title: "Test Project, the Business",
        blurb: "A test blurb.",
      },
      chapters: [
        {
          id: "ch-01",
          surfaceId: "s1",
          order: 1,
          businessTitle: "Opening for Business",
          status: "complete",
          citationIds: ["c1"],
          blocks: [
            {
              id: "ch-01/b00",
              type: "heading",
              level: "exec",
              text: "Opening for Business",
              depth: 1,
            },
            {
              id: "ch-01/b01",
              type: "prose",
              level: "exec",
              markdown:
                "The front door is at [index.ts:1](tome:cite/c1).",
            },
            {
              id: "ch-01/b02",
              type: "mermaid",
              level: "exec",
              diagram: "flowchart TD\n  A --> B",
            },
            {
              id: "ch-01/b03",
              type: "callout",
              level: "contributor",
              kind: "why",
              title: "Why a front door?",
              markdown: "Because every business needs an entrance.",
              provenance: {
                type: "comment",
                ref: "src/index.ts:1",
              },
            },
            {
              id: "ch-01/b04",
              type: "code",
              level: "deep",
              citationId: "c1",
              language: "typescript",
              caption: "The entry point.",
            },
          ],
        },
      ],
    },
    citations: {
      c1: {
        file: "src/index.ts",
        startLine: 1,
        endLine: 3,
        symbol: "open",
        language: "typescript",
        snippetStartLine: 1,
        snippet: "export const open = true;\nexport const x = 1;\nexport const y = 2;",
        commit: null,
      },
    },
    graph: { nodes: [], edges: [] },
    manifests: [],
    flow: [
      {
        id: "fs-00",
        order: 0,
        title: "Open the app",
        summary: "The user launches the app.",
        chapterId: "ch-01",
        surfaceId: "s1",
      },
    ],
    glossary: [
      {
        term: "Front Door",
        businessTerm: "Entry Point",
        definition: "The primary surface exposed to end users.",
      },
    ],
  };
}

// ── Tests: Real bundle (examples/tome.tome.json) ──────────────────────────────

test("real bundle: bundleToMarkdown returns index.md and one chapter file per chapter", () => {
  const examplePath = resolve(__dirname, "../../../../examples/tome.tome.json");
  const bundle = JSON.parse(readFileSync(examplePath, "utf8")) as TomeBundle;

  const files = bundleToMarkdown(bundle);

  // Must have an index.md
  const indexFile = files.find((f) => f.path === "index.md");
  assert.ok(indexFile, "should produce index.md");

  // Must have exactly one chapter file per chapter
  const chapterFiles = files.filter((f) => f.path.startsWith("chapters/"));
  assert.equal(
    chapterFiles.length,
    bundle.book.chapters.length,
    `expected ${bundle.book.chapters.length} chapter files, got ${chapterFiles.length}`,
  );

  // Every chapter must have a corresponding file
  const chapterFilePaths = new Set(chapterFiles.map((f) => f.path));
  const orders = bundle.book.chapters.map((c) => c.order).sort((a, b) => a - b);
  // Check that each order has a corresponding chapters/ file with the right NN prefix
  for (const order of orders) {
    const nn = String(order).padStart(2, "0");
    const hasFile = [...chapterFilePaths].some((p) => p.startsWith(`chapters/${nn}-`));
    assert.ok(hasFile, `should have a chapters/${nn}-*.md file for chapter order ${order}`);
  }
});

test("real bundle: no raw tome:cite/ substring in any output file", () => {
  const examplePath = resolve(__dirname, "../../../../examples/tome.tome.json");
  const bundle = JSON.parse(readFileSync(examplePath, "utf8")) as TomeBundle;

  const files = bundleToMarkdown(bundle);
  for (const f of files) {
    assert.ok(
      !f.content.includes("tome:cite/"),
      `file "${f.path}" must not contain raw tome:cite/ substring`,
    );
  }
});

// ── Tests: Hand-built bundle assertions ──────────────────────────────────────

test("heading block renders as # × depth", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);

  // Find the chapter file (order=1 → "01-opening-for-business.md")
  const ch = getFile(files, "chapters/01-opening-for-business.md");
  assert.ok(
    ch.content.includes("# Opening for Business"),
    `heading depth=1 should render as '# ...'; got:\n${ch.content}`,
  );
});

test("prose markdown passes through verbatim (modulo cite rewrite)", () => {
  const bundle = minimalBundle();
  // Use prose with no cite markers to test plain passthrough
  bundle.book.chapters[0]!.blocks[1]!.markdown = "Plain prose text, no markers.";
  const files = bundleToMarkdown(bundle);
  const ch = getFile(files, "chapters/01-opening-for-business.md");
  assert.ok(
    ch.content.includes("Plain prose text, no markers."),
    "plain prose should pass through unchanged",
  );
});

test("cite marker [x](tome:cite/c1) becomes x[^c1] with [^c1]: footnote", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const ch = getFile(files, "chapters/01-opening-for-business.md");

  // The prose block has: "The front door is at [index.ts:1](tome:cite/c1)."
  assert.ok(
    ch.content.includes("index.ts:1[^c1]"),
    `cite marker should become label[^id]; got:\n${ch.content}`,
  );
  // Should have a footnote line
  assert.ok(
    ch.content.includes("[^c1]: `src/index.ts:1-3`"),
    `footnote should reference file:startLine-endLine; got:\n${ch.content}`,
  );
  // No raw tome:cite/ left
  assert.ok(
    !ch.content.includes("tome:cite/"),
    "no raw tome:cite/ substring should remain",
  );
});

test("mermaid block renders as ```mermaid fence", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const ch = getFile(files, "chapters/01-opening-for-business.md");

  assert.ok(
    ch.content.includes("```mermaid\nflowchart TD\n  A --> B\n```"),
    `mermaid should render as fenced mermaid block; got:\n${ch.content}`,
  );
});

test("callout block renders with > [! prefix", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const ch = getFile(files, "chapters/01-opening-for-business.md");

  // kind=why → type=question
  assert.ok(
    ch.content.includes("> [!question]"),
    `callout should render as > [!type]; got:\n${ch.content}`,
  );
  assert.ok(
    ch.content.includes("> [!question] Why a front door?"),
    "callout title should appear after the type",
  );
});

test("no output file contains the substring tome:cite/", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  for (const f of files) {
    assert.ok(
      !f.content.includes("tome:cite/"),
      `file "${f.path}" must not contain raw tome:cite/ substring`,
    );
  }
});

test("index.md contains the cover title as H1", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const index = getFile(files, "index.md");
  assert.ok(
    index.content.startsWith("# Test Project, the Business\n"),
    `index.md should start with '# <cover.title>'; got:\n${index.content.slice(0, 200)}`,
  );
});

test("index.md journey section links to chapter files via wikilinks", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const index = getFile(files, "index.md");
  // Flow step title is "Open the app", pointing to ch-01 (01-opening-for-business)
  assert.ok(
    index.content.includes("[[01-opening-for-business|Open the app]]"),
    `index.md should have a wikilink for the flow step; got:\n${index.content}`,
  );
});

test("Glossary.md is produced when glossary entries exist", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const glossary = getFile(files, "Glossary.md");
  assert.ok(
    glossary.content.includes("# Glossary"),
    "Glossary.md should have an H1",
  );
  assert.ok(
    glossary.content.includes("**Front Door** (Entry Point)"),
    "Glossary.md should include term and businessTerm",
  );
});

test("Glossary.md is NOT produced when glossary is absent", () => {
  const bundle = minimalBundle();
  bundle.glossary = undefined;
  const files = bundleToMarkdown(bundle);
  assert.ok(
    !files.some((f) => f.path === "Glossary.md"),
    "Glossary.md should not be produced when glossary is absent",
  );
});

test("chapter frontmatter contains title and chapter number", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const ch = getFile(files, "chapters/01-opening-for-business.md");
  assert.ok(ch.content.startsWith("---\n"), "chapter file should start with YAML frontmatter");
  assert.ok(ch.content.includes('title: "Opening for Business"'), "frontmatter should include title");
  assert.ok(ch.content.includes("chapter: 1"), "frontmatter should include chapter order");
  assert.ok(ch.content.includes('surface: "Main"'), "frontmatter should include surface name");
});

test("determinism: two calls on same bundle produce identical output", () => {
  const bundle = minimalBundle();
  const first = bundleToMarkdown(bundle);
  const second = bundleToMarkdown(clone(bundle));

  assert.equal(first.length, second.length, "same number of files");
  for (let i = 0; i < first.length; i++) {
    const a = first[i]!;
    const b = second[i]!;
    assert.equal(a.path, b.path, `file ${i} path should match`);
    assert.equal(a.content, b.content, `file ${i} content should be byte-identical`);
  }
});

test("code block without block.code uses citation snippet", () => {
  const bundle = minimalBundle();
  // The code block (b04) has citationId=c1 but no block.code
  const files = bundleToMarkdown(bundle);
  const ch = getFile(files, "chapters/01-opening-for-business.md");
  // Should contain the snippet from citation c1
  assert.ok(
    ch.content.includes("export const open = true;"),
    "code block should render citation snippet when block.code is absent",
  );
  // Should have a trailing citation reference line
  assert.ok(
    ch.content.includes("*src/index.ts:1-3*"),
    "code block from citation should include file:startLine-endLine reference",
  );
});

test("chapter NN padding: order >= 10 pads correctly", () => {
  const bundle = minimalBundle();
  // Change the chapter order to 10
  bundle.book.chapters[0]!.order = 10;
  bundle.flow![0]!.order = 10;
  const files = bundleToMarkdown(bundle);
  const ch = files.find((f) => f.path.startsWith("chapters/10-"));
  assert.ok(ch, "chapter with order=10 should produce a '10-...' file");
});

test("index.md footer contains model and source info", () => {
  const bundle = minimalBundle();
  const files = bundleToMarkdown(bundle);
  const index = getFile(files, "index.md");
  assert.ok(
    index.content.includes("test-provider/test-model (sketch)"),
    "footer should include provider/name (qualityTier)",
  );
  assert.ok(
    index.content.includes("/tmp/test-project"),
    "footer should include source ref",
  );
});
