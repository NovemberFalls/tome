/**
 * Empty/trivial-subsystem dropping in the chapter-build stage.
 *
 * A subsystem dir with no narratable content (no recognised source file, or 0
 * LOC -- e.g. a `.wrangler`-style dir of build-state blobs, or a folder of only
 * gitignored / binary files) must NOT produce a chapter. The real subsystem
 * still gets one, the surface's opening chapter is always kept (even when tiny),
 * and the emitted bundle stays referentially intact: no dangling chapterId in
 * `surface.chapterIds`, the business map, or the outline, and `chapter.order` is
 * contiguous (0..N-1).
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
    sourceRef: "drop-empties-fixture",
  };
}

/** Assert the bundle has no reference to a chapter id that isn't in the book. */
function assertNoDanglingChapterRefs(bundle: TomeBundle): void {
  const chapterIds = new Set(bundle.book.chapters.map((c) => c.id));

  for (const s of bundle.surfaces) {
    for (const cid of s.chapterIds ?? []) {
      assert.ok(
        chapterIds.has(cid),
        `surface ${s.id} references dropped/unknown chapter "${cid}"`,
      );
    }
  }

  for (const map of bundle.maps ?? []) {
    const nodeIds = new Set(map.nodes.map((n) => n.id));
    for (const n of map.nodes) {
      if (n.chapterId) {
        assert.ok(
          chapterIds.has(n.chapterId),
          `map ${map.id} node ${n.id} -> dropped/unknown chapter "${n.chapterId}"`,
        );
      }
    }
    for (const e of map.edges) {
      assert.ok(nodeIds.has(e.from), `map ${map.id} edge ${e.id} "from" dangles`);
      assert.ok(nodeIds.has(e.to), `map ${map.id} edge ${e.id} "to" dangles`);
    }
  }

  const walkOutline = (
    nodes: { chapterId?: string; children?: unknown[] }[],
  ): void => {
    for (const node of nodes) {
      if (node.chapterId) {
        assert.ok(
          chapterIds.has(node.chapterId),
          `outline references dropped/unknown chapter "${node.chapterId}"`,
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

/** The titles of subsystem (non-opening) chapters in the bundle. */
function subsystemTitles(bundle: TomeBundle): string[] {
  return bundle.book.chapters
    .filter((c) => c.businessTitle !== "Opening for Business")
    .map((c) => c.title ?? c.businessTitle);
}

test("a subsystem of only a binary file produces NO chapter; the real one does", async () => {
  // Top-level dirs under the surface root are the subsystems. `code/` carries
  // real source so it is kept; `assets/` holds only a .wasm blob (the walk
  // records it binary with empty content -> 0 source files, 0 LOC) so it is
  // dropped. `index.ts` at the root is the tiny entry point -> opening kept.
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
      // Empty/trivial subsystem: a single binary blob, no narratable source.
      "assets/model.wasm": "  binary-bytes ",
    }),
    { projectName: "fixture" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const titles = subsystemTitles(bundle);
  assert.ok(
    titles.includes("code"),
    `the real "code" subsystem should have a chapter, got: ${titles.join(", ")}`,
  );
  assert.ok(
    !titles.includes("assets"),
    `the empty "assets" subsystem must have NO chapter, got: ${titles.join(", ")}`,
  );

  assertNoDanglingChapterRefs(bundle);

  // `order` is contiguous 0..N-1 after the drop.
  const orders = bundle.book.chapters.map((c) => c.order).sort((a, b) => a - b);
  assert.deepEqual(
    orders,
    orders.map((_, i) => i),
    `chapter.order must be contiguous 0..N-1, got: ${orders.join(", ")}`,
  );
});

test("the opening / entry-point chapter is kept even when its file is tiny", async () => {
  // The whole surface is a one-line entry point plus a single binary-only dir.
  // The opening chapter (the front door) must survive regardless of size.
  const bundle = await scanWithPlatform(
    memoryPlatform({
      "package.json": JSON.stringify(
        { name: "tiny", version: "1.0.0", main: "index.ts" },
        null,
        2,
      ),
      "index.ts": "export const x = 1;\n",
      // A subsystem dir of only a binary blob -> dropped, but it must not take
      // the opening chapter with it.
      "blobs/data.bin": "   ",
    }),
    { projectName: "tiny" },
  );

  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  const opening = bundle.book.chapters.find(
    (c) => c.businessTitle === "Opening for Business",
  );
  assert.ok(opening, "the opening chapter must always be present");
  assert.equal(opening!.order, 0, "the opening chapter heads the book at order 0");

  assert.ok(
    !subsystemTitles(bundle).includes("blobs"),
    "the binary-only blobs/ subsystem must be dropped",
  );

  assertNoDanglingChapterRefs(bundle);
});
