/**
 * Native folder-picker tests — NO real dialog, NO real spawn, NO real fs.
 *
 * We assert two things in isolation:
 *   1. per-platform command construction (`pickerCommandFor`) — the exact
 *      bin + args we would run on win32 / darwin / linux, and `null` elsewhere,
 *   2. the spawn → result flow (`pickFolder`) with a FAKE spawn returning a
 *      path / empty stdout / ENOENT → { path } / { cancelled } / { unsupported },
 *      plus the is-a-real-directory guard.
 *
 * A fake `isDirectory` avoids touching the filesystem.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { SpawnFn, SpawnResult } from "./auth.js";
import {
  pickerCommandFor,
  parsePickResult,
  pickFolder,
  WINDOWS_PICKER_PS,
  type PickFolderDeps,
} from "./pickFolder.js";

// ── Canned spawn results ─────────────────────────────────────────────────────

const ok = (stdout: string, code = 0): SpawnResult => ({
  code,
  stdout,
  stderr: "",
  spawnFailed: false,
});
const nonZero = (stdout = "", code = 1, stderr = ""): SpawnResult => ({
  code,
  stdout,
  stderr,
  spawnFailed: false,
});
const enoent = (): SpawnResult => ({ code: -1, stdout: "", stderr: "", spawnFailed: true });

/** A fake spawn that returns a fixed result and records the call it received. */
function fakeSpawn(result: SpawnResult): { fn: SpawnFn; calls: { bin: string; args: string[]; timeoutMs: number }[] } {
  const calls: { bin: string; args: string[]; timeoutMs: number }[] = [];
  const fn: SpawnFn = async (bin, args, { timeoutMs }) => {
    calls.push({ bin, args, timeoutMs });
    return result;
  };
  return { fn, calls };
}

/** Deps with a fake spawn and a controllable directory check. */
function deps(result: SpawnResult, isDir = true): PickFolderDeps & { calls: { bin: string; args: string[]; timeoutMs: number }[] } {
  const { fn, calls } = fakeSpawn(result);
  return { spawn: fn, isDirectory: async () => isDir, calls };
}

// ── pickerCommandFor: per-platform command construction ──────────────────────

test("pickerCommandFor(win32) spawns PowerShell -STA with the FolderBrowserDialog one-liner", () => {
  const cmd = pickerCommandFor("win32");
  assert.ok(cmd, "win32 has a picker command");
  assert.equal(cmd!.bin, "powershell");
  assert.deepEqual(cmd!.args, ["-NoProfile", "-STA", "-Command", WINDOWS_PICKER_PS]);
  // The program must run in STA, load WinForms, show the dialog owned by a
  // TopMost form (so it appears in FRONT of the browser), and write SelectedPath.
  assert.match(WINDOWS_PICKER_PS, /System\.Windows\.Forms/);
  assert.match(WINDOWS_PICKER_PS, /FolderBrowserDialog/);
  assert.match(WINDOWS_PICKER_PS, /TopMost\s*=\s*\$true/);
  assert.match(WINDOWS_PICKER_PS, /ShowDialog\(\$owner\)/);
  assert.match(WINDOWS_PICKER_PS, /-eq 'OK'/);
  assert.match(WINDOWS_PICKER_PS, /\[Console\]::Out\.Write\(\$f\.SelectedPath\)/);
});

test("pickerCommandFor(darwin) spawns osascript with `choose folder`", () => {
  const cmd = pickerCommandFor("darwin");
  assert.ok(cmd);
  assert.equal(cmd!.bin, "osascript");
  assert.deepEqual(cmd!.args, ["-e", "POSIX path of (choose folder)"]);
});

test("pickerCommandFor(linux) spawns zenity --file-selection --directory", () => {
  const cmd = pickerCommandFor("linux");
  assert.ok(cmd);
  assert.equal(cmd!.bin, "zenity");
  assert.deepEqual(cmd!.args, ["--file-selection", "--directory"]);
});

test("pickerCommandFor(unknown platform) returns null", () => {
  assert.equal(pickerCommandFor("freebsd" as NodeJS.Platform), null);
  assert.equal(pickerCommandFor("aix" as NodeJS.Platform), null);
});

// ── parsePickResult: stdout → result table ───────────────────────────────────

test("parsePickResult: trimmed stdout → { path }", () => {
  assert.deepEqual(parsePickResult(ok("C:\\Users\\me\\proj\r\n")), { path: "C:\\Users\\me\\proj" });
  assert.deepEqual(parsePickResult(ok("/Users/me/proj\n")), { path: "/Users/me/proj" });
});

test("parsePickResult: empty stdout (Windows cancel, exit 0) → { cancelled }", () => {
  assert.deepEqual(parsePickResult(ok("")), { cancelled: true });
  assert.deepEqual(parsePickResult(ok("   \n  ")), { cancelled: true });
});

test("parsePickResult: non-zero + empty stdout (*nix cancel/error) → { cancelled }", () => {
  assert.deepEqual(parsePickResult(nonZero("", 1, "User canceled.")), { cancelled: true });
});

test("parsePickResult: spawn ENOENT (tool not installed) → { unsupported }", () => {
  assert.deepEqual(parsePickResult(enoent()), { unsupported: true });
});

// ── pickFolder: the full flow with injected spawn + dir check ────────────────

test("pickFolder(win32): a chosen real directory → { path } and runs the PS command", async () => {
  const d = deps(ok("C:\\code\\tome"), true);
  const result = await pickFolder("win32", d);
  assert.deepEqual(result, { path: "C:\\code\\tome" });
  // It ran exactly the win32 picker command, with the generous 5-min timeout.
  assert.equal(d.calls.length, 1);
  assert.equal(d.calls[0]!.bin, "powershell");
  assert.deepEqual(d.calls[0]!.args, ["-NoProfile", "-STA", "-Command", WINDOWS_PICKER_PS]);
  assert.ok(d.calls[0]!.timeoutMs >= 60_000, "uses a generous (>=1min) timeout for interaction");
});

test("pickFolder(darwin): empty stdout (user cancelled) → { cancelled }, no dir check", async () => {
  const d = deps(nonZero("", 1, "User canceled."), false);
  const result = await pickFolder("darwin", d);
  assert.deepEqual(result, { cancelled: true });
  assert.equal(d.calls[0]!.bin, "osascript");
});

test("pickFolder(linux): zenity not installed (ENOENT) → { unsupported }", async () => {
  const d = deps(enoent(), false);
  const result = await pickFolder("linux", d);
  assert.deepEqual(result, { unsupported: true });
});

test("pickFolder: unsupported platform never spawns → { unsupported }", async () => {
  const d = deps(ok("/should/not/run"), true);
  const result = await pickFolder("sunos" as NodeJS.Platform, d);
  assert.deepEqual(result, { unsupported: true });
  assert.equal(d.calls.length, 0, "no spawn on an unsupported platform");
});

test("pickFolder: a chosen path that is NOT a real directory → { unsupported }", async () => {
  // The dialog returned something, but it doesn't stat as a directory.
  const d = deps(ok("/tmp/ghost"), false);
  const result = await pickFolder("linux", d);
  assert.deepEqual(result, { unsupported: true });
});
