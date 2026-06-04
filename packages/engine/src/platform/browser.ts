/**
 * Browser platform adapter over the File System Access API. Node-free.
 *
 * A `FileSystemDirectoryHandle` (from `showDirectoryPicker()`) is the root. All
 * `FileSource` paths are POSIX relPaths resolved by walking handle segments.
 *
 * Performance note: the FSA API offers no native recursive read — each
 * directory level costs a handle round-trip, and `readdir` re-walks from the
 * root for every call (no path caching). For the walk's depth-first recursion
 * this is acceptable (each dir is read once); random `readText`/`stat`/`exists`
 * on deep paths re-walk their parent chain. The engine resolves all file reads
 * up front in the walk, so the deep-path cost is paid once during the scan.
 */

import type { DirEntry, FileSource, GitInfo, Platform } from "./types.js";
import type {
  FileSystemDirectoryHandle,
  FileSystemFileHandle,
} from "./fsa-types.js";

/** Split a POSIX relPath into segments (`""`/`.` → no segments). */
function segmentsOf(relPath: string): string[] {
  if (relPath === "" || relPath === ".") return [];
  return relPath.split("/").filter((s) => s !== "" && s !== ".");
}

class BrowserFileSource implements FileSource {
  constructor(private readonly root: FileSystemDirectoryHandle) {}

  /** Walk from root to the directory handle for `relDir`. */
  private async dirHandle(relDir: string): Promise<FileSystemDirectoryHandle> {
    let handle = this.root;
    for (const seg of segmentsOf(relDir)) {
      handle = await handle.getDirectoryHandle(seg);
    }
    return handle;
  }

  /** Walk to the parent dir, then resolve the file handle for `relPath`. */
  private async fileHandle(relPath: string): Promise<FileSystemFileHandle> {
    const segs = segmentsOf(relPath);
    const name = segs[segs.length - 1]!;
    let dir = this.root;
    for (let i = 0; i < segs.length - 1; i++) {
      dir = await dir.getDirectoryHandle(segs[i]!);
    }
    return dir.getFileHandle(name);
  }

  async readdir(relDir: string): Promise<DirEntry[]> {
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await this.dirHandle(relDir);
    } catch {
      return [];
    }
    const out: DirEntry[] = [];
    try {
      for await (const [name, child] of dir.entries()) {
        out.push({
          name,
          isDirectory: child.kind === "directory",
          isFile: child.kind === "file",
        });
      }
    } catch {
      // All-or-nothing, matching NodePlatform: a mid-iteration failure (e.g.
      // permission revoked during the scan) must NOT yield a partial listing —
      // that would hand walk.ts a silently-incomplete directory. Skip it whole.
      return [];
    }
    return out;
  }

  async readText(relPath: string): Promise<string> {
    const fh = await this.fileHandle(relPath);
    const file = await fh.getFile();
    return file.text();
  }

  async stat(relPath: string): Promise<{ size: number }> {
    const fh = await this.fileHandle(relPath);
    const file = await fh.getFile();
    return { size: file.size };
  }

  async exists(relPath: string): Promise<boolean> {
    const segs = segmentsOf(relPath);
    if (segs.length === 0) return true; // the root always exists
    const name = segs[segs.length - 1]!;
    let dir = this.root;
    try {
      for (let i = 0; i < segs.length - 1; i++) {
        dir = await dir.getDirectoryHandle(segs[i]!);
      }
    } catch {
      return false;
    }
    // Try file, then directory.
    try {
      await dir.getFileHandle(name);
      return true;
    } catch {
      // not a file
    }
    try {
      await dir.getDirectoryHandle(name);
      return true;
    } catch {
      return false;
    }
  }
}

/** Browser-backed Platform over a picked directory handle. */
export class BrowserPlatform implements Platform {
  readonly fs: FileSource;
  readonly sourceType = "folder" as const;
  readonly sourceRef: string;

  constructor(handle: FileSystemDirectoryHandle) {
    this.fs = new BrowserFileSource(handle);
    this.sourceRef = handle.name;
  }

  /** A picked browser folder has no VCS — honest `null`, never fabricated. */
  async git(): Promise<GitInfo | null> {
    return null;
  }
}
