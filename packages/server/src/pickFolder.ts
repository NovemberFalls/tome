/**
 * Native OS "Select Folder" dialog for the launcher.
 *
 * The custom server-side directory browser (`browse.ts`) renders a click-to-
 * descend tree, which the user found alien. This module pops the REAL OS folder
 * picker instead and returns the chosen absolute path. The launcher runs in the
 * user's own session, so the dialog appears on their desktop.
 *
 * Per platform we shell out to the native tool:
 *   - win32: PowerShell (-STA) + System.Windows.Forms.FolderBrowserDialog,
 *     printing the SelectedPath to stdout.
 *   - darwin: `osascript` + AppleScript `choose folder` → POSIX path on stdout.
 *   - linux: `zenity --file-selection --directory` → the path on stdout.
 *
 * Result shapes (mirrors what the HTTP route returns):
 *   - { path }        — a folder was chosen (trimmed, verified to be a real dir).
 *   - { cancelled }   — the user dismissed the dialog (empty stdout / cancel msg).
 *   - { unsupported } — the platform has no picker, or its tool isn't installed
 *                       (spawn ENOENT), or the chosen path isn't a real dir.
 *
 * The `spawn` runner is INJECTED (default = `realSpawn` from auth.ts) so the
 * per-platform command construction + the stdout→result parsing are unit-tested
 * with a fake — NO real dialog is ever popped in tests.
 */

import { stat } from "node:fs/promises";

import { realSpawn, type SpawnFn, type SpawnResult } from "./auth.js";

/** The shape `POST /api/pick-folder` returns. Exactly one field is set. */
export type PickFolderResult =
  | { path: string }
  | { cancelled: true }
  | { unsupported: true };

/** How long we wait on the dialog before giving up — the user is interacting. */
const PICK_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/** Injected reads, so the "is it a real directory?" check is fakeable in tests. */
export interface PickFolderDeps {
  /** Run the native picker tool to completion (default: realSpawn). */
  spawn: SpawnFn;
  /** Verify the chosen path is an existing directory (default: fs.stat). */
  isDirectory: (abs: string) => Promise<boolean>;
}

/** The real, Node-backed deps. */
export const realPickFolderDeps: PickFolderDeps = {
  spawn: realSpawn,
  isDirectory: async (abs: string): Promise<boolean> => {
    try {
      const info = await stat(abs);
      return info.isDirectory();
    } catch {
      return false;
    }
  },
};

/**
 * A per-platform native-picker command: the binary + args, plus how to read its
 * stdout. Exported so tests can assert the exact command we would run without
 * popping a dialog.
 */
export interface PickerCommand {
  bin: string;
  args: string[];
}

/**
 * The one-line PowerShell program that pops a FolderBrowserDialog and prints the
 * SelectedPath (nothing on cancel). Kept as a constant so the test can assert it
 * verbatim. `-STA` is required — the WinForms dialog needs a single-threaded
 * apartment, and `[Console]::Out.Write` avoids a trailing newline on the path.
 */
export const WINDOWS_PICKER_PS =
  "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; " +
  // A tiny, off-screen, TopMost owner form forces the folder dialog to appear in
  // FRONT of the browser instead of behind it.
  "$owner = New-Object System.Windows.Forms.Form; " +
  "$owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.Opacity = 0; " +
  "$owner.Width = 1; $owner.Height = 1; $owner.StartPosition = 'Manual'; " +
  "$owner.Location = New-Object System.Drawing.Point(-3000,-3000); " +
  "$owner.Show(); $owner.Activate(); " +
  "$f = New-Object System.Windows.Forms.FolderBrowserDialog; " +
  "$r = $f.ShowDialog($owner); $owner.Close(); " +
  "if ($r -eq 'OK') { [Console]::Out.Write($f.SelectedPath) }";

/**
 * Build the native folder-picker command for a platform, or `null` if that
 * platform has no picker we support. Pure — exported for unit testing.
 *
 * `platform` is a `process.platform` value ("win32" | "darwin" | "linux" | …).
 */
export function pickerCommandFor(platform: NodeJS.Platform): PickerCommand | null {
  switch (platform) {
    case "win32":
      return {
        bin: "powershell",
        args: ["-NoProfile", "-STA", "-Command", WINDOWS_PICKER_PS],
      };
    case "darwin":
      // `choose folder` errors (non-zero) on cancel; POSIX path on OK.
      return {
        bin: "osascript",
        args: ["-e", "POSIX path of (choose folder)"],
      };
    case "linux":
      // zenity exits 1 on cancel, ENOENT if not installed → unsupported.
      return {
        bin: "zenity",
        args: ["--file-selection", "--directory"],
      };
    default:
      return null;
  }
}

/**
 * Interpret a native-picker SpawnResult into a PickFolderResult, BEFORE the
 * is-a-real-directory check. Pure — exported for unit testing the parse table.
 *
 *   - spawn ENOENT (tool not installed) → unsupported.
 *   - empty stdout after trim → cancelled (the user dismissed the dialog).
 *   - non-zero exit (cancel/error) with NO usable stdout → cancelled.
 *   - otherwise → the trimmed stdout as a candidate path (caller verifies it).
 *
 * macOS/Linux signal cancel with a non-zero exit and empty stdout; Windows
 * signals cancel with exit 0 and empty stdout. Both collapse to "no path →
 * cancelled" here.
 */
export function parsePickResult(res: SpawnResult): PickFolderResult {
  // The picker tool isn't installed / couldn't spawn → the platform can't pop a
  // dialog for us.
  if (res.spawnFailed) return { unsupported: true };

  const path = res.stdout.trim();
  if (path === "") {
    // No selection: Windows cancel (exit 0, empty), or a *nix cancel/error
    // (non-zero, empty). Either way the user did not choose a folder.
    return { cancelled: true };
  }

  return { path };
}

/**
 * Pop the native OS folder dialog and return the chosen absolute path. Resolves
 * to one of `{ path } | { cancelled } | { unsupported }` and NEVER throws — a
 * spawn failure, timeout, or non-directory result degrades to a clean result so
 * the HTTP route can always answer.
 *
 * `platform` defaults to `process.platform`; `deps` defaults to the real Node
 * runner. Tests pass a fake platform + a fake spawn → no real dialog.
 */
export async function pickFolder(
  platform: NodeJS.Platform = process.platform,
  deps: PickFolderDeps = realPickFolderDeps,
): Promise<PickFolderResult> {
  const command = pickerCommandFor(platform);
  if (!command) return { unsupported: true };

  const res = await deps.spawn(command.bin, command.args, { timeoutMs: PICK_TIMEOUT_MS });
  const parsed = parsePickResult(res);

  // A cancel/unsupported result has no path to verify.
  if (!("path" in parsed)) return parsed;

  // Guard against a dialog that somehow returned a non-directory (or a path that
  // vanished between selection and the check) — treat it as unsupported rather
  // than handing back a path the scan can't use.
  const realDir = await deps.isDirectory(parsed.path);
  return realDir ? { path: parsed.path } : { unsupported: true };
}
