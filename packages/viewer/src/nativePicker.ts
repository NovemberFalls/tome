/**
 * nativePicker.ts — the PRIMARY folder pick: the native OS "Select Folder" dialog.
 *
 * In launcher mode the server can pop the host OS's own folder dialog via
 * `POST /api/pick-folder`. That is the native, familiar picker — preferred over
 * the custom in-page tree browser (folderBrowser.ts), which is now the fallback
 * for hosts where no native dialog is available.
 *
 * The endpoint returns exactly one of:
 *   { path }            — the user chose a folder (absolute path)
 *   { cancelled: true } — the user dismissed the dialog (a normal outcome)
 *   { unsupported: true } — this host can't show a native dialog → use the tree
 *
 * Any transport/HTTP error is treated as "unsupported" so the caller always has
 * a working fallback.
 */
import { apiFetch } from "./session.js";

export interface PickFolderResult {
  path?: string;
  cancelled?: boolean;
  unsupported?: boolean;
}

/** Outcome of {@link pickFolderNative}, normalized for the caller's switch. */
export type NativePick =
  | { kind: "path"; path: string }
  | { kind: "cancelled" }
  | { kind: "unsupported" };

/**
 * Ask the server to open the native OS folder dialog. Never throws: a failed or
 * non-conforming response is reported as `unsupported` so the caller falls back
 * to the tree browser.
 */
export async function pickFolderNative(token: string): Promise<NativePick> {
  try {
    const res = await apiFetch<PickFolderResult>("/api/pick-folder", token, {
      method: "POST",
    });
    if (typeof res.path === "string" && res.path.trim() !== "") {
      return { kind: "path", path: res.path };
    }
    if (res.cancelled === true) return { kind: "cancelled" };
    // unsupported === true, or any shape we don't recognize → fall back.
    return { kind: "unsupported" };
  } catch {
    // 404 (endpoint not built yet), 5xx, or transport error → fall back.
    return { kind: "unsupported" };
  }
}
