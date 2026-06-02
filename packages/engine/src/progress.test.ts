/**
 * Engine progress-hook tests — ZERO model spend. We drive `scanWithPlatform`
 * with an in-memory FileSource (the `parity.test.ts` pattern) and assert the
 * injected `onProgress` callback fires the expected phase sequence: at least one
 * `walking` event and a terminal `done` event, in order, with the file counts
 * monotonic and the `done` count equal to the number of kept files.
 *
 * This proves the host can render live scan progress WITHOUT a real fs or model.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { scanWithPlatform, type ScanProgress } from "./core/scan.js";
import type { DirEntry, FileSource, Platform } from "./platform/types.js";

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
    sourceRef: "progress-fixture",
  };
}

/** Enough files to cross the ~25-file walk throttle at least once. */
function manyFileFixture(): Record<string, string> {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "progress-fixture", version: "1.0.0" }),
  };
  for (let i = 0; i < 60; i++) {
    files[`src/mod${i}.ts`] = `export const v${i} = ${i};\n`;
  }
  return files;
}

test("scanWithPlatform fires onProgress with walking then done phases", async () => {
  const events: ScanProgress[] = [];
  await scanWithPlatform(memoryPlatform(manyFileFixture()), {
    projectName: "progress-fixture",
    onProgress: (ev) => events.push(ev),
  });

  assert.ok(events.length > 0, "onProgress fired at least once");

  const phases = events.map((e) => e.phase);
  assert.ok(phases.includes("walking"), "emitted at least one walking phase");
  assert.equal(phases[phases.length - 1], "done", "last phase is done");

  // `done` must come after the first `walking` (ordering).
  const firstWalking = phases.indexOf("walking");
  const doneAt = phases.lastIndexOf("done");
  assert.ok(firstWalking !== -1 && doneAt > firstWalking, "walking precedes done");

  // The known phase boundaries appear in pipeline order (subset check).
  const order: ScanProgress["phase"][] = [
    "walking",
    "languages",
    "entrypoints",
    "graph",
    "chapters",
    "done",
  ];
  let cursor = -1;
  for (const want of order) {
    const at = phases.indexOf(want, cursor + 1);
    assert.ok(at > cursor, `phase "${want}" appears after the previous phase`);
    cursor = at;
  }

  // File counts are monotonic non-decreasing, and `done` reports the true total.
  let last = 0;
  for (const e of events) {
    if (typeof e.filesSeen === "number") {
      assert.ok(e.filesSeen >= last, "filesSeen is monotonic non-decreasing");
      last = e.filesSeen;
    }
  }
  const done = events.find((e) => e.phase === "done");
  assert.ok((done?.filesSeen ?? 0) >= 60, "done reports all kept files (>=60)");
});

test("scanWithPlatform is silent (no throw) when no onProgress is supplied", async () => {
  // Just proves the no-op emitter path: a scan with no sink still completes.
  const bundle = await scanWithPlatform(memoryPlatform(manyFileFixture()), {
    projectName: "progress-fixture",
  });
  assert.equal(bundle.project.name, "progress-fixture");
});

test("a throwing onProgress callback cannot abort the scan", async () => {
  // The emitter swallows host-callback errors so a closed stream can't corrupt
  // the walk. The scan must still finish and return a valid bundle.
  const bundle = await scanWithPlatform(memoryPlatform(manyFileFixture()), {
    projectName: "progress-fixture",
    onProgress: () => {
      throw new Error("simulated closed SSE stream");
    },
  });
  assert.equal(bundle.project.name, "progress-fixture");
  assert.ok(bundle.book.chapters.length >= 1, "scan produced chapters despite throwing sink");
});
