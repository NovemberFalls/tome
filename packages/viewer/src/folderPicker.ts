/**
 * folderPicker.ts — the product's front door.
 *
 * A real local folder can only enter a browser through the File System Access
 * API (`window.showDirectoryPicker()`), which hands back a
 * `FileSystemDirectoryHandle`. That picker call IS the user's single action.
 * From there everything is deterministic and runs on the user's machine:
 *
 *   handle = await window.showDirectoryPicker()   // the one click
 *   bundle = await scanDirectory(handle)          // engine, no LLM, no network
 *
 * `scanDirectory` is a **runtime value** imported from `@tome/engine/browser`
 * (a bare specifier the raw browser can't resolve), which is exactly why
 * `main.ts` must be bundled with esbuild. esbuild inlines the engine + shared
 * into one file and fails the build if any `node:` builtin leaks — that build
 * is our browser-safety guard.
 */
import {
  scanDirectory,
  type TomeBundle,
  type FileSystemDirectoryHandle,
} from "@tome/engine/browser";

/**
 * Augment `Window` with `showDirectoryPicker`. The TS DOM lib ships a
 * `FileSystemDirectoryHandle` interface but not this picker method, and we want
 * the returned handle to be exactly the type `scanDirectory` consumes (the
 * engine's own narrow handle type) so no DOM-vs-engine handle clash arises.
 */
declare global {
  interface Window {
    showDirectoryPicker?(options?: {
      mode?: "read" | "readwrite";
    }): Promise<FileSystemDirectoryHandle>;
  }
}

/** Thrown when the browser lacks the File System Access API. */
export class UnsupportedBrowserError extends Error {
  constructor(
    message = "Folder scanning needs the File System Access API, which this browser does not support.",
  ) {
    super(message);
    this.name = "UnsupportedBrowserError";
  }
}

/** Coarse phases the picker reports so the UI never looks frozen. */
export type PickerPhase = "picking" | "scanning";

export type ProgressFn = (phase: PickerPhase, detail?: { name?: string }) => void;

/** Result of a successful pick: the validated bundle + the folder's name. */
export interface PickResult {
  bundle: TomeBundle;
  folderName: string;
}

/**
 * Prompt the user for a folder and scan it into a `TomeBundle`.
 *
 * - Feature-detects `showDirectoryPicker`; throws `UnsupportedBrowserError`
 *   when absent (so the caller can show the Chromium-only hint + file fallback).
 * - Returns `null` if the user cancels the native picker (`AbortError`) — that
 *   is not an error, so no error UI should appear.
 * - Otherwise runs the deterministic scan and returns the bundle plus the
 *   folder name for display.
 *
 * `onProgress` is fired as the flow moves between phases; it's purely for UI
 * liveness (the engine scan itself is fire-and-forget deterministic work).
 */
export async function pickFolderAndScan(
  onProgress?: ProgressFn,
): Promise<PickResult | null> {
  const picker = window.showDirectoryPicker;
  if (typeof picker !== "function") {
    throw new UnsupportedBrowserError();
  }

  onProgress?.("picking");

  let handle: FileSystemDirectoryHandle;
  try {
    handle = await picker.call(window, { mode: "read" });
  } catch (err) {
    // The user dismissed the OS picker — a normal, non-error outcome.
    if (err instanceof DOMException && err.name === "AbortError") return null;
    if ((err as { name?: string } | null)?.name === "AbortError") return null;
    throw err;
  }

  const folderName = handle.name || "your codebase";
  onProgress?.("scanning", { name: folderName });

  const bundle = await scanDirectory(handle);
  return { bundle, folderName };
}
