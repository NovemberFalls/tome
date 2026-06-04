/**
 * Minimal File System Access API type declarations.
 *
 * The engine tsconfig deliberately has NO `DOM` lib (it must compile the same
 * for Node and browser entry points), so the FSA globals aren't ambient. We
 * declare only the narrow slice `platform/browser.ts` actually uses. This file
 * contains types only — it emits no runtime code and imports nothing.
 *
 * Spec: https://wicg.github.io/file-system-access/
 */

/** Common base of file and directory handles. */
export interface FileSystemHandle {
  readonly kind: "file" | "directory";
  readonly name: string;
}

/** A handle to a single file. */
export interface FileSystemFileHandle extends FileSystemHandle {
  readonly kind: "file";
  /** Resolve to a `File` (Blob) whose `.text()` and `.size` we use. */
  getFile(): Promise<FsaFile>;
}

/** The subset of the DOM `File`/`Blob` interface we touch. */
export interface FsaFile {
  readonly size: number;
  text(): Promise<string>;
}

/** A handle to a directory, iterable over its children. */
export interface FileSystemDirectoryHandle extends FileSystemHandle {
  readonly kind: "directory";
  /** Async iterator of `[name, handle]` pairs for the directory's children. */
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  /** Get a child file handle by name. Rejects if absent (unless `create`). */
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileSystemFileHandle>;
  /** Get a child directory handle by name. Rejects if absent (unless `create`). */
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileSystemDirectoryHandle>;
}
