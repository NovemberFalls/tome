/**
 * Machine coverage for `BrowserPlatform` — the File System Access API adapter
 * (`platform/browser.ts`). The real FSA only exists in a browser, so this test
 * feeds the adapter a MOCK `FileSystemDirectoryHandle` built in memory and runs
 * it under `node:test`. `BrowserPlatform` has no `node:` imports, so it executes
 * unchanged here.
 *
 * This is NOT the in-memory parity test (`parity.test.ts`): that exercises a
 * generic flat-map FileSource. This one exercises the FSA-shaped adapter
 * specifically — handle walking, `entries()` iteration, kind→DirEntry mapping,
 * the all-or-nothing readdir contract, and the full in-browser scan path.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { validateBundle } from "@tome/shared";
import { BrowserPlatform } from "./platform/browser.js";
import { scanWithPlatform } from "./core/scan.js";
import type { FileSystemDirectoryHandle } from "./platform/fsa-types.js";

// ── Mock FSA tree ──────────────────────────────────────────────────────────
//
// A tree object: string value → file content; object value → subdirectory.
type Tree = { [name: string]: string | Tree };

/** UTF-8 byte length (matches the size the real `File.size` would report). */
function byteLength(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

/** Build a mock file handle shaped like `FileSystemFileHandle`. */
function makeFileHandle(name: string, content: string) {
  return {
    kind: "file" as const,
    name,
    async getFile() {
      return {
        size: byteLength(content),
        async text() {
          return content;
        },
      };
    },
  };
}

/**
 * Build a mock directory handle shaped like `FileSystemDirectoryHandle`. The
 * lookups REJECT on a missing name and reject when the name exists but is the
 * wrong kind — mirroring the real API, on which `BrowserFileSource.exists`
 * relies (it tries `getFileHandle` then `getDirectoryHandle`).
 */
function makeDirHandle(name: string, tree: Tree) {
  const childHandle = (childName: string): unknown => {
    const value = tree[childName];
    if (value === undefined) return undefined;
    return typeof value === "string"
      ? makeFileHandle(childName, value)
      : makeDirHandle(childName, value);
  };

  return {
    kind: "directory" as const,
    name,
    async *entries(): AsyncIterableIterator<[string, unknown]> {
      for (const childName of Object.keys(tree)) {
        yield [childName, childHandle(childName)];
      }
    },
    async getFileHandle(childName: string) {
      const value = tree[childName];
      if (typeof value !== "string") {
        throw new Error(`NotFoundError: file "${childName}"`);
      }
      return makeFileHandle(childName, value);
    },
    async getDirectoryHandle(childName: string) {
      const value = tree[childName];
      if (value === undefined || typeof value === "string") {
        throw new Error(`NotFoundError: directory "${childName}"`);
      }
      return makeDirHandle(childName, value);
    },
  };
}

/** A directory whose `entries()` yields one entry, then throws mid-iteration. */
function makeFlakyDirHandle(name: string, goodEntry: string, content: string) {
  return {
    kind: "directory" as const,
    name,
    async *entries(): AsyncIterableIterator<[string, unknown]> {
      yield [goodEntry, makeFileHandle(goodEntry, content)];
      throw new Error("permission revoked mid-iteration");
    },
    async getFileHandle() {
      throw new Error("NotFoundError");
    },
    async getDirectoryHandle() {
      throw new Error("NotFoundError");
    },
  };
}

function asRoot(handle: unknown): FileSystemDirectoryHandle {
  return handle as unknown as FileSystemDirectoryHandle;
}

// ── FileSource contract tests ────────────────────────────────────────────

test("readdir('') maps root entry kinds to isDirectory/isFile", async () => {
  const root = makeDirHandle("my-project", {
    "README.md": "# hi\n",
    "package.json": "{}\n",
    src: { "index.ts": "export const x = 1;\n" },
  });
  const platform = new BrowserPlatform(asRoot(root));

  const entries = await platform.fs.readdir("");
  const byName = new Map(entries.map((e) => [e.name, e]));

  assert.equal(entries.length, 3);
  assert.deepEqual(byName.get("README.md"), {
    name: "README.md",
    isDirectory: false,
    isFile: true,
  });
  assert.deepEqual(byName.get("src"), {
    name: "src",
    isDirectory: true,
    isFile: false,
  });
});

test("readdir('sub') lists a nested directory's entries", async () => {
  const root = makeDirHandle("my-project", {
    src: {
      "index.ts": "export const x = 1;\n",
      lib: { "helper.ts": "export const helper = 1;\n" },
    },
  });
  const platform = new BrowserPlatform(asRoot(root));

  const entries = await platform.fs.readdir("src");
  const names = entries.map((e) => e.name).sort();
  assert.deepEqual(names, ["index.ts", "lib"]);

  const lib = entries.find((e) => e.name === "lib");
  assert.ok(lib?.isDirectory && !lib.isFile, "lib is a directory");
});

test("readText / stat resolve a nested file's content and byte size", async () => {
  const content = "line one\nline two\n";
  const root = makeDirHandle("my-project", {
    a: { "b.txt": content },
  });
  const platform = new BrowserPlatform(asRoot(root));

  assert.equal(await platform.fs.readText("a/b.txt"), content);
  assert.deepEqual(await platform.fs.stat("a/b.txt"), {
    size: byteLength(content),
  });
});

test("exists: true for a real file, true for a real dir, false for a missing path", async () => {
  const root = makeDirHandle("my-project", {
    src: { "index.ts": "export const x = 1;\n" },
  });
  const platform = new BrowserPlatform(asRoot(root));

  assert.equal(await platform.fs.exists("src/index.ts"), true, "real file");
  assert.equal(await platform.fs.exists("src"), true, "real dir");
  assert.equal(await platform.fs.exists(""), true, "root always exists");
  assert.equal(await platform.fs.exists("src/missing.ts"), false, "missing file");
  assert.equal(await platform.fs.exists("nope/deep.ts"), false, "missing dir on the path");
});

test("readdir is all-or-nothing: a mid-iteration throw yields [] not a partial list", async () => {
  // The fix under test: a directory that surfaces one entry and THEN fails (the
  // real FSA can revoke permission mid-walk) must NOT hand back the single
  // partial entry — that would feed walk.ts a silently-incomplete directory.
  const root = makeFlakyDirHandle("my-project", "first.ts", "export const x = 1;\n");
  const platform = new BrowserPlatform(asRoot(root));

  const entries = await platform.fs.readdir("");
  assert.deepEqual(
    entries,
    [],
    "a flaky directory must return [] entirely, never the one entry it managed to yield",
  );
});

test("git() resolves to null and sourceRef is the root handle's name", async () => {
  const root = makeDirHandle("picked-folder-name", { "x.ts": "" });
  const platform = new BrowserPlatform(asRoot(root));

  assert.equal(await platform.git(), null, "a picked browser folder has no VCS");
  assert.equal(platform.sourceRef, "picked-folder-name");
  assert.equal(platform.sourceType, "folder");
});

// ── Full in-browser scan path (the gold test) ──────────────────────────────

test("scanWithPlatform over a mock FSA tree produces a valid bundle (full browser path)", async () => {
  const root = makeDirHandle("demo-app", {
    "package.json": JSON.stringify(
      {
        name: "demo-app",
        version: "1.0.0",
        main: "src/index.ts",
        dependencies: { express: "^4.0.0" },
      },
      null,
      2,
    ),
    ".gitignore": "ignored/\n",
    src: {
      "index.ts":
        'import express from "express";\n' +
        'import { helper } from "./lib/helper.js";\n' +
        "export const app = express();\nexport const h = helper;\n",
      lib: { "helper.ts": "export const helper = 1;\n" },
    },
    ignored: { "junk.ts": "export const junk = 999;\n" },
  });

  const bundle = await scanWithPlatform(new BrowserPlatform(asRoot(root)));

  // 1. The bundle is schema-valid — the entire deterministic scan ran clean
  //    through the FSA adapter without a browser.
  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `bundle should validate, got:\n${errors.join("\n")}`);

  // 2. The project name fell out of the root handle's .name.
  assert.equal(bundle.project.name, "demo-app");
  assert.equal(bundle.source.type, "folder");
  assert.equal(bundle.source.ref, "demo-app");

  // 3. A surface was detected with src/index.ts as an entry point.
  assert.ok(bundle.surfaces.length >= 1, "at least one surface detected");
  const entryFiles = bundle.surfaces.flatMap((s) =>
    s.entryPoints.map((e) => e.file),
  );
  assert.ok(
    entryFiles.includes("src/index.ts"),
    `src/index.ts should be an entry point, got: ${entryFiles.join(", ")}`,
  );

  // 4. The real package.json was parsed into a manifest carrying the bare dep.
  const manifests = bundle.manifests ?? [];
  assert.ok(manifests.length >= 1, "a manifest was produced");
  const depNames = manifests.flatMap((m) => m.dependencies.map((d) => d.name));
  assert.ok(
    depNames.includes("express"),
    `express dependency should appear, got: ${depNames.join(", ")}`,
  );

  // 5. The relative import edge resolved through the FSA-walked tree.
  const edges = bundle.graph?.edges ?? [];
  assert.ok(
    edges.some(
      (e) => e.from === "src/index.ts" && e.to === "src/lib/helper.ts",
    ),
    "index.ts → lib/helper.ts edge resolved through the browser adapter",
  );

  // 6. The .gitignore'd dir was honoured: junk.ts must not appear anywhere.
  assert.ok(
    !edges.some((e) => e.from.includes("ignored/") || e.to.includes("ignored/")),
    "ignored/ dir must be skipped by the FSA-walk via .gitignore",
  );
});
