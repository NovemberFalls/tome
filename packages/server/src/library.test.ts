/**
 * Library store tests — pure disk I/O against a temp dir, ZERO model spend.
 *
 * Covers slugify, the sourcePath-keyed upsert (dedup vs. update-in-place),
 * createdAt preservation, the narrated flip, listing order, round-tripping the
 * bundle, deletion, and rejection of unsafe slugs on load/delete.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { TomeBundle } from "@tome/shared";
import {
  slugify,
  isSafeSlug,
  sanitizeTags,
  saveBook,
  setTags,
  listBooks,
  loadBook,
  loadMeta,
  deleteBook,
  type BookMeta,
  type LibraryDeps,
} from "./library.js";

/** Build a minimal-but-valid-enough TomeBundle for store tests. */
function makeBundle(
  name: string,
  opts: { ref?: string; narrated?: boolean; chapters?: number; model?: string } = {},
): TomeBundle {
  const chapterCount = opts.chapters ?? 2;
  const chapters = Array.from({ length: chapterCount }, (_, i) => ({
    id: `ch-${i + 1}`,
    order: i,
    businessTitle: `Department ${i + 1}`,
    status: (opts.narrated ? "complete" : "pending") as "complete" | "pending",
    blocks: [],
  }));
  return {
    schemaVersion: "1.0",
    generator: { name: "tome", version: "0.1.0", generatedAt: new Date().toISOString() },
    model: { provider: "claude-cli", name: opts.model ?? "opus", qualityTier: "opus-grade" },
    source: { type: "folder", ref: opts.ref ?? `/abs/${name}` },
    project: { name, analogy: "business", primaryLanguage: "TypeScript" },
    surfaces: [],
    book: { cover: { title: `${name} — The Business` }, chapters },
    citations: {},
  };
}

/** A fresh isolated library base dir per test. */
async function freshDeps(): Promise<{ deps: LibraryDeps; cleanup: () => Promise<void> }> {
  const baseDir = await mkdtemp(join(tmpdir(), "tome-lib-"));
  return {
    deps: { baseDir },
    cleanup: () => rm(baseDir, { recursive: true, force: true }),
  };
}

test("slugify: kebab-cases, strips unsafe chars, never empty", () => {
  assert.equal(slugify("Klikor, the Business"), "klikor-the-business");
  assert.equal(slugify("  Hello   World  "), "hello-world");
  assert.equal(slugify("my_project.v2"), "my-project-v2");
  assert.equal(slugify("../../etc/passwd"), "etc-passwd");
  assert.equal(slugify("a/b\\c"), "a-b-c");
  assert.equal(slugify("UPPER_snake"), "upper-snake");
  assert.equal(slugify("café société"), "cafe-societe");
  assert.equal(slugify("!!!"), "book", "all-unsafe falls back to 'book'");
  assert.equal(slugify(""), "book", "empty falls back to 'book'");
});

test("isSafeSlug: accepts kebab, rejects traversal/separators", () => {
  assert.equal(isSafeSlug("klikor"), true);
  assert.equal(isSafeSlug("klikor-2"), true);
  assert.equal(isSafeSlug("my-project-v2"), true);
  assert.equal(isSafeSlug(".."), false);
  assert.equal(isSafeSlug("a/b"), false);
  assert.equal(isSafeSlug("a\\b"), false);
  assert.equal(isSafeSlug("../x"), false);
  assert.equal(isSafeSlug(""), false);
  assert.equal(isSafeSlug("UPPER"), false);
  assert.equal(isSafeSlug("trailing-"), false);
});

test("saveBook: distinct sourcePaths, same name → slug then slug-2", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const metaA = await saveBook(makeBundle("Klikor"), { sourcePath: "/projects/alpha" }, deps);
    const metaB = await saveBook(makeBundle("Klikor"), { sourcePath: "/projects/beta" }, deps);

    assert.equal(metaA.slug, "klikor");
    assert.equal(metaB.slug, "klikor-2", "second distinct path dedups to klikor-2");

    const books = await listBooks(deps);
    assert.equal(books.length, 2, "two distinct entries");
    const slugs = books.map((b) => b.slug).sort();
    assert.deepEqual(slugs, ["klikor", "klikor-2"]);
  } finally {
    await cleanup();
  }
});

test("saveBook: SAME sourcePath upserts ONE entry, preserves createdAt", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const sourcePath = "/projects/klikor";
    // First save: a scan (not narrated).
    const first = await saveBook(makeBundle("Klikor", { narrated: false }), { sourcePath }, deps);
    assert.equal(first.narrated, false);
    assert.equal(first.slug, "klikor");

    // Force a clock tick so updatedAt strictly differs.
    await new Promise((r) => setTimeout(r, 5));

    // Second save of the SAME folder: a narration (now has a complete chapter).
    const second = await saveBook(makeBundle("Klikor", { narrated: true }), { sourcePath }, deps);

    // Still exactly one entry.
    const books = await listBooks(deps);
    assert.equal(books.length, 1, "same sourcePath updates one entry, not two");

    // Same slug, createdAt preserved, updatedAt advanced, narrated flipped.
    assert.equal(second.slug, first.slug);
    assert.equal(second.createdAt, first.createdAt, "createdAt preserved across update");
    assert.notEqual(second.updatedAt, first.updatedAt, "updatedAt advances");
    assert.ok(second.updatedAt > first.updatedAt, "updatedAt is newer");
    assert.equal(second.narrated, true, "narrated flips true on a complete chapter");
  } finally {
    await cleanup();
  }
});

test("saveBook: meta shape carries the documented fields", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const meta = await saveBook(
      makeBundle("Acme", { ref: "github:acme/repo", narrated: true, chapters: 3, model: "sonnet" }),
      { sourcePath: "/projects/acme" },
      deps,
    );
    assert.equal(meta.slug, "acme");
    assert.equal(meta.title, "Acme");
    assert.equal(meta.source, "github:acme/repo");
    // sourcePath is stored absolute/resolved (so dedup is path-canonical).
    assert.equal(meta.sourcePath, resolve("/projects/acme"));
    assert.equal(meta.primaryLanguage, "TypeScript");
    assert.equal(meta.chapters, 3);
    assert.equal(meta.narrated, true);
    assert.equal(meta.model, "sonnet");
    assert.equal(meta.provider, "claude-cli");
    assert.equal(meta.qualityTier, "opus-grade");
    assert.ok(meta.createdAt && meta.updatedAt);
  } finally {
    await cleanup();
  }
});

test("listBooks: returns metas sorted by updatedAt desc", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    await saveBook(makeBundle("First"), { sourcePath: "/p/first" }, deps);
    await new Promise((r) => setTimeout(r, 5));
    await saveBook(makeBundle("Second"), { sourcePath: "/p/second" }, deps);
    await new Promise((r) => setTimeout(r, 5));
    await saveBook(makeBundle("Third"), { sourcePath: "/p/third" }, deps);

    const books = await listBooks(deps);
    assert.deepEqual(
      books.map((b) => b.title),
      ["Third", "Second", "First"],
      "newest updated first",
    );
  } finally {
    await cleanup();
  }
});

test("listBooks: tolerates a malformed/partial slug dir (skips it)", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    await saveBook(makeBundle("Good"), { sourcePath: "/p/good" }, deps);

    // A partial dir with no meta.json, and one with malformed JSON.
    const libDir = join(deps.baseDir!, "library");
    await mkdir(join(libDir, "partial"), { recursive: true });
    await writeFile(join(libDir, "partial", "book.tome.json"), "{}", "utf8");
    await mkdir(join(libDir, "broken"), { recursive: true });
    await writeFile(join(libDir, "broken", "meta.json"), "{ not json", "utf8");

    const books = await listBooks(deps);
    assert.equal(books.length, 1, "only the well-formed book is listed");
    assert.equal(books[0]?.title, "Good");
  } finally {
    await cleanup();
  }
});

test("listBooks: empty / missing library dir → []", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    // Nothing saved yet — the library dir does not even exist.
    assert.deepEqual(await listBooks(deps), []);
  } finally {
    await cleanup();
  }
});

test("loadBook: round-trips the full bundle; loadMeta returns the card", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const bundle = makeBundle("RoundTrip", { chapters: 4 });
    const meta = await saveBook(bundle, { sourcePath: "/p/roundtrip" }, deps);

    const loaded = await loadBook(meta.slug, deps);
    assert.ok(loaded, "bundle loads");
    assert.deepEqual(loaded, bundle, "bundle round-trips byte-for-byte (post-JSON)");

    const loadedMeta = await loadMeta(meta.slug, deps);
    assert.deepEqual(loadedMeta, meta);

    assert.equal(await loadBook("does-not-exist", deps), null, "missing slug → null");
  } finally {
    await cleanup();
  }
});

test("deleteBook: removes the entry; returns true once, false after", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const meta = await saveBook(makeBundle("Doomed"), { sourcePath: "/p/doomed" }, deps);
    assert.equal((await listBooks(deps)).length, 1);

    assert.equal(await deleteBook(meta.slug, deps), true, "first delete removes it");
    assert.equal((await listBooks(deps)).length, 0, "shelf is empty after delete");
    assert.equal(await deleteBook(meta.slug, deps), false, "second delete → false (gone)");

    // The slug dir is actually gone.
    const libDir = join(deps.baseDir!, "library");
    const entries = await readdir(libDir).catch(() => [] as string[]);
    assert.equal(entries.includes(meta.slug), false);
  } finally {
    await cleanup();
  }
});

test("loadBook/deleteBook: reject unsafe slugs (traversal)", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    // Plant a real book so the dir exists and a traversal could matter.
    await saveBook(makeBundle("Safe"), { sourcePath: "/p/safe" }, deps);

    for (const bad of ["../x", "a/b", "..", "a\\b", ""]) {
      assert.equal(await loadBook(bad, deps), null, `loadBook rejects ${JSON.stringify(bad)}`);
      assert.equal(await deleteBook(bad, deps), false, `deleteBook rejects ${JSON.stringify(bad)}`);
    }

    // The legit book is untouched by the rejected ops.
    assert.equal((await listBooks(deps)).length, 1);
  } finally {
    await cleanup();
  }
});

// ── tags ─────────────────────────────────────────────────────────────────────

test("sanitizeTags: trims, drops empties, dedupes (case-insensitive), caps", () => {
  assert.deepEqual(sanitizeTags(["  backend ", "wip", "backend"]), ["backend", "wip"]);
  assert.deepEqual(sanitizeTags(["Backend", "backend"]), ["Backend"], "first spelling wins");
  assert.deepEqual(sanitizeTags(["", "   ", "ok"]), ["ok"], "empties/whitespace dropped");
  assert.deepEqual(sanitizeTags([1, true, null, "real", { x: 1 }] as unknown[]), ["real"]);
  assert.deepEqual(sanitizeTags("nope" as unknown), [], "non-array → []");
  assert.deepEqual(sanitizeTags(undefined), [], "nullish → []");

  // Over-long tag is truncated to <= 50 chars.
  const long = sanitizeTags(["x".repeat(80)]);
  assert.equal(long.length, 1);
  assert.equal(long[0]!.length, 50, "tag truncated to the cap");

  // Count is capped at 50.
  const many = sanitizeTags(Array.from({ length: 120 }, (_, i) => `t${i}`));
  assert.equal(many.length, 50, "tag count capped");
});

test("saveBook: a new book starts with tags === []", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const meta = await saveBook(makeBundle("Tagless"), { sourcePath: "/p/tagless" }, deps);
    assert.deepEqual(meta.tags, [], "fresh book has empty tags");
  } finally {
    await cleanup();
  }
});

test("setTags: sanitizes, dedupes, persists, and bumps updatedAt", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const saved = await saveBook(makeBundle("Tagged"), { sourcePath: "/p/tagged" }, deps);
    assert.deepEqual(saved.tags, []);

    await new Promise((r) => setTimeout(r, 5)); // force a clock tick

    const updated = await setTags(
      saved.slug,
      ["  backend ", "WIP", "wip", "", "backend"],
      deps,
    );
    assert.ok(updated, "setTags returns the updated meta");
    assert.deepEqual(updated!.tags, ["backend", "WIP"], "trimmed, deduped, empties dropped");
    assert.ok(updated!.updatedAt > saved.updatedAt, "updatedAt advanced");
    assert.equal(updated!.createdAt, saved.createdAt, "createdAt preserved");

    // Persisted to disk — a fresh load sees the same tags.
    const reloaded = await loadMeta(saved.slug, deps);
    assert.deepEqual(reloaded!.tags, ["backend", "WIP"]);

    // listBooks reflects it too.
    const [listed] = await listBooks(deps);
    assert.deepEqual(listed!.tags, ["backend", "WIP"]);
  } finally {
    await cleanup();
  }
});

test("setTags: missing book → null; unsafe slug → null", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    assert.equal(await setTags("no-such-book", ["x"], deps), null, "missing → null");
    for (const bad of ["../x", "a/b", "..", "a\\b", ""]) {
      assert.equal(await setTags(bad, ["x"], deps), null, `unsafe slug ${JSON.stringify(bad)} → null`);
    }
  } finally {
    await cleanup();
  }
});

test("saveBook: PRESERVES tags across a re-scan/narrate of the same book", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    const sourcePath = "/p/persist";
    const first = await saveBook(makeBundle("Persist", { narrated: false }), { sourcePath }, deps);

    // User tags the book.
    const tagged = await setTags(first.slug, ["backend", "wip"], deps);
    assert.deepEqual(tagged!.tags, ["backend", "wip"]);

    // Re-scan / narrate the SAME folder — must not clobber the tags.
    const second = await saveBook(makeBundle("Persist", { narrated: true }), { sourcePath }, deps);
    assert.equal(second.slug, first.slug, "same entry");
    assert.equal(second.narrated, true, "narration flip applied");
    assert.deepEqual(second.tags, ["backend", "wip"], "tags survive the update");

    const reloaded = await loadMeta(first.slug, deps);
    assert.deepEqual(reloaded!.tags, ["backend", "wip"]);
  } finally {
    await cleanup();
  }
});

test("listBooks/setTags: a legacy meta WITHOUT tags loads as []", async () => {
  const { deps, cleanup } = await freshDeps();
  try {
    // Plant a pre-tags meta on disk by hand (no `tags` field at all).
    const slug = "legacy";
    const libDir = join(deps.baseDir!, "library", slug);
    await mkdir(libDir, { recursive: true });
    const legacy: Omit<BookMeta, "tags"> = {
      slug,
      title: "Legacy",
      source: "/abs/legacy",
      sourcePath: resolve("/abs/legacy"),
      primaryLanguage: "TypeScript",
      chapters: 2,
      narrated: false,
      model: "opus",
      provider: "claude-cli",
      qualityTier: "opus-grade",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await writeFile(join(libDir, "meta.json"), JSON.stringify(legacy, null, 2), "utf8");

    const [listed] = await listBooks(deps);
    assert.deepEqual(listed!.tags, [], "old meta presents tags as []");

    // And setTags upgrades it in place.
    const updated = await setTags(slug, ["new"], deps);
    assert.deepEqual(updated!.tags, ["new"]);
  } finally {
    await cleanup();
  }
});
