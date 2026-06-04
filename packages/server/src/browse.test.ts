/**
 * Browse-path tests — NO real filesystem. Fake `BrowseDeps` let us assert the
 * picker logic: dotdir/noise filtering, sorting + cap, parent computation, the
 * Windows drive-list on an empty path, and graceful empties on a read error.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { resolve } from "node:path";

import {
  browse,
  shapeDirs,
  parentOf,
  type BrowseDeps,
} from "./browse.js";

/**
 * Fake deps over a fixed tree. `browse` calls `resolve()` on the input (which is
 * platform-aware: on Windows `/home/user` → `C:\home\user`), so we key the tree
 * by the SAME `resolve()` to stay platform-agnostic in the test.
 */
function posixDeps(
  tree: Record<string, { name: string; isDirectory: boolean }[]>,
  drives: string[] = [],
): BrowseDeps {
  const resolved = new Map<string, { name: string; isDirectory: boolean }[]>();
  for (const [k, v] of Object.entries(tree)) resolved.set(resolve(k), v);
  return {
    readdir: async (abs) => {
      const entries = resolved.get(abs);
      if (!entries) throw new Error(`ENOENT: ${abs}`);
      return entries;
    },
    listDrives: () => drives,
    isRoot: (abs) => abs === "/" || /^[A-Za-z]:[\\/]?$/.test(abs),
    sep: "/",
  };
}

test("shapeDirs: directories only, dotdirs + noise removed, sorted, capped", () => {
  const out = shapeDirs([
    { name: "src", isDirectory: true },
    { name: "README.md", isDirectory: false }, // file → excluded
    { name: ".git", isDirectory: true }, // dotdir → excluded
    { name: "node_modules", isDirectory: true }, // noise → excluded
    { name: "Apps", isDirectory: true },
    { name: "build", isDirectory: true }, // noise → excluded
    { name: "lib", isDirectory: true },
  ]);
  assert.deepEqual(out, ["Apps", "lib", "src"]); // case-insensitive sort
});

test("parentOf: returns parent, null at root", () => {
  const deps = posixDeps({});
  assert.equal(parentOf("/home/user/proj", deps), "/home/user");
  assert.equal(parentOf("/", deps), null);
});

test("browse: lists subdirs of an absolute path with its parent", async () => {
  const deps = posixDeps({
    "/home/user": [
      { name: "proj", isDirectory: true },
      { name: "notes.txt", isDirectory: false },
      { name: "code", isDirectory: true },
    ],
  });
  const res = await browse("/home/user", deps);
  assert.equal(res.path, resolve("/home/user"));
  assert.equal(res.parent, resolve("/home"));
  assert.deepEqual(res.dirs, ["code", "proj"]);
});

test("browse: empty path on Windows-like deps returns the drive list", async () => {
  const deps: BrowseDeps = {
    readdir: async () => [],
    listDrives: () => ["C:\\", "D:\\"],
    isRoot: (abs) => /^[A-Z]:\\$/.test(abs),
    sep: "\\",
  };
  const res = await browse("", deps);
  assert.equal(res.path, "");
  assert.equal(res.parent, null);
  assert.deepEqual(res.dirs, ["C:\\", "D:\\"]);
});

test("browse: a read error yields empty dirs but still returns the path", async () => {
  const deps = posixDeps({}); // every readdir throws
  const res = await browse("/no/such/dir", deps);
  assert.equal(res.path, resolve("/no/such/dir"));
  assert.equal(res.parent, resolve("/no/such"));
  assert.deepEqual(res.dirs, []);
});

test("browse: a relative path is rejected (empty dirs)", async () => {
  const deps = posixDeps({ "relative/path": [{ name: "x", isDirectory: true }] });
  const res = await browse("relative/path", deps);
  assert.deepEqual(res.dirs, []);
});
