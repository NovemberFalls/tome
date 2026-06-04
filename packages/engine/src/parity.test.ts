/**
 * Parity proof for the platform seam: an in-memory FileSource must produce the
 * SAME bundle as a Node `scan()` of the identical files on disk. This proves
 * the browser path (which uses a non-fs FileSource) is correct WITHOUT a
 * browser — the in-memory source is a stand-in for `BrowserPlatform.fs`.
 *
 * We assert (a) the in-memory bundle validates, and (b) once `generatedAt` is
 * nulled, the in-memory and on-disk bundles are byte-identical.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import { validateBundle, type TomeBundle } from "@tome/shared";
import { scan } from "./index.js";
import { scanWithPlatform } from "./core/scan.js";
import type {
  DirEntry,
  FileSource,
  Platform,
} from "./platform/types.js";

/** A tiny but realistic fixture: a manifest + an index importing a bare pkg + a relative file. */
const FIXTURE: Record<string, string> = {
  "package.json": JSON.stringify(
    {
      name: "parity-fixture",
      version: "1.0.0",
      main: "src/index.ts",
      dependencies: { express: "^4.0.0" },
    },
    null,
    2,
  ),
  "src/index.ts":
    'import express from "express";\n' +
    'import { helper } from "./lib/helper.js";\n' +
    "export const app = express();\nexport const h = helper;\n",
  "src/lib/helper.ts": "export const helper = 1;\n",
};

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
    for (const name of dirs) {
      out.push({ name, isDirectory: true, isFile: false });
    }
    for (const name of filesHere) {
      out.push({ name, isDirectory: false, isFile: true });
    }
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
    // Treat a path that is a prefix of some file as an existing directory.
    const dirPrefix = relPath + "/";
    for (const p of this.files.keys()) {
      if (p.startsWith(dirPrefix)) return true;
    }
    return false;
  }
}

/** Build an in-memory Platform with no git provenance. */
function memoryPlatform(files: Record<string, string>): Platform {
  const map = new Map(Object.entries(files));
  return {
    fs: new MemoryFileSource(map),
    git: async () => null,
    sourceType: "folder",
    sourceRef: "parity-fixture",
  };
}

/** Write the fixture to a temp dir for the on-disk Node scan. */
async function writeFixture(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tome-parity-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  return dir;
}

/** Null the one intentionally non-deterministic field for comparison. */
function stripTimestamp(b: TomeBundle): TomeBundle {
  const clone = JSON.parse(JSON.stringify(b)) as TomeBundle;
  (clone.generator as { generatedAt: string | null }).generatedAt = null;
  return clone;
}

test("platform seam parity: in-memory FileSource bundle validates", async () => {
  const bundle = await scanWithPlatform(memoryPlatform(FIXTURE), {
    projectName: "parity-fixture",
  });
  const { ok, errors } = validateBundle(bundle);
  assert.ok(ok, `in-memory bundle should validate, got:\n${errors.join("\n")}`);

  // The relative edge resolved and the bare dep was reconstructed/parsed.
  const edges = bundle.graph?.edges ?? [];
  assert.ok(
    edges.some((e) => e.from === "src/index.ts" && e.to === "src/lib/helper.ts"),
    "index.ts → lib/helper.ts edge resolved through the in-memory source",
  );
});

test("platform seam parity: in-memory and on-disk Node scans are byte-identical", async () => {
  const dir = await writeFixture(FIXTURE);
  try {
    const mem = await scanWithPlatform(memoryPlatform(FIXTURE), {
      projectName: "parity-fixture",
    });
    // Pin the on-disk scan's source so git provenance (the temp dir is not a
    // repo) and ref don't introduce a false diff; ref differs by definition.
    const disk = await scan(dir, {
      projectName: "parity-fixture",
      source: { type: "folder", ref: "parity-fixture" },
    });

    const memJson = JSON.stringify(stripTimestamp(mem));
    const diskJson = JSON.stringify(stripTimestamp(disk));
    assert.equal(
      memJson,
      diskJson,
      "in-memory (browser-seam) and on-disk (node) scans must match once generatedAt is nulled",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
