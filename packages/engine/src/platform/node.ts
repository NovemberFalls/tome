/**
 * Node platform adapter. This is the ONLY engine file (besides cli.ts) allowed
 * to import `node:*`. It must NEVER be reachable from `browser.ts`.
 *
 * File access is rooted at an absolute directory; all `FileSource` paths are
 * POSIX relPaths resolved against it. `git()` shells out to the `git` binary
 * and degrades to `null` fields (or `null` overall) when the folder is not a
 * repo or `git` is unavailable.
 */

import {
  readdir as fsReaddir,
  readFile as fsReadFile,
  stat as fsStat,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join as nodeJoin } from "node:path";
import { execFileSync } from "node:child_process";

import type { DirEntry, FileSource, GitInfo, Platform } from "./types.js";

/** Resolve a POSIX relPath (`""` = root) to an absolute on-disk path. */
function absOf(root: string, relPath: string): string {
  if (relPath === "" || relPath === ".") return root;
  // relPath is always POSIX; nodeJoin handles separator conversion per-OS.
  return nodeJoin(root, relPath);
}

class NodeFileSource implements FileSource {
  constructor(private readonly root: string) {}

  async readdir(relDir: string): Promise<DirEntry[]> {
    try {
      const entries = await fsReaddir(absOf(this.root, relDir), {
        withFileTypes: true,
      });
      return entries.map((e) => ({
        name: e.name,
        isDirectory: e.isDirectory(),
        isFile: e.isFile(),
      }));
    } catch {
      return [];
    }
  }

  readText(relPath: string): Promise<string> {
    return fsReadFile(absOf(this.root, relPath), "utf8");
  }

  async stat(relPath: string): Promise<{ size: number }> {
    const s = await fsStat(absOf(this.root, relPath));
    return { size: s.size };
  }

  async exists(relPath: string): Promise<boolean> {
    return existsSync(absOf(this.root, relPath));
  }
}

/** Node-backed Platform rooted at an absolute (or resolvable) directory. */
export class NodePlatform implements Platform {
  readonly fs: FileSource;
  readonly sourceType = "folder" as const;
  readonly sourceRef: string;
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = resolve(rootDir);
    this.sourceRef = this.root;
    this.fs = new NodeFileSource(this.root);
  }

  async git(): Promise<GitInfo | null> {
    const run = (args: string[]): string | null => {
      try {
        return execFileSync("git", args, {
          cwd: this.root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
      } catch {
        return null;
      }
    };

    const commit = run(["rev-parse", "HEAD"]);
    // Not a repo (or no git) → no provenance at all.
    if (commit === null) return null;

    const branchRaw = run(["rev-parse", "--abbrev-ref", "HEAD"]);
    const branch = branchRaw && branchRaw !== "HEAD" ? branchRaw : null;
    const status = run(["status", "--porcelain"]);
    const dirty = status !== null && status.length > 0;

    return { commit: commit || null, branch, dirty };
  }
}
