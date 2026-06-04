/**
 * Auth-detection tests — NO real `claude` needed. A fake `SpawnFn` returns
 * canned process results so we exercise the parser + fallback flow:
 *   - a clean `auth status --json` with loggedIn:true → authed + email,
 *   - loggedIn:false → installed but not authed,
 *   - spawnFailed (ENOENT) → not installed,
 *   - a non-JSON `auth status` (old CLI) → falls back to --version,
 *   - the probe path (opt-in) confirms auth via exit code.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseAuthStatus,
  parseVersion,
  detectClaude,
  type SpawnFn,
  type SpawnResult,
} from "./auth.js";

const ok = (stdout: string, code = 0): SpawnResult => ({
  code,
  stdout,
  stderr: "",
  spawnFailed: false,
});
const enoent = (): SpawnResult => ({ code: -1, stdout: "", stderr: "", spawnFailed: true });

/** Build a fake SpawnFn that dispatches on the first arg of the call. */
function fakeSpawn(routes: Record<string, SpawnResult>): SpawnFn {
  return async (_bin, args) => {
    const key = args.join(" ");
    for (const [prefix, result] of Object.entries(routes)) {
      if (key.startsWith(prefix)) return result;
    }
    return enoent();
  };
}

test("parseAuthStatus: logged-in JSON → authed + email", () => {
  const res = ok(
    JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      email: "you@example.com",
      subscriptionType: "max",
    }),
  );
  const status = parseAuthStatus(res);
  assert.ok(status);
  assert.equal(status!.installed, true);
  assert.equal(status!.authed, true);
  assert.equal(status!.email, "you@example.com");
});

test("parseAuthStatus: logged-out JSON → installed but not authed", () => {
  const status = parseAuthStatus(ok(JSON.stringify({ loggedIn: false })));
  assert.ok(status);
  assert.equal(status!.installed, true);
  assert.equal(status!.authed, false);
  assert.equal(status!.email, undefined);
});

test("parseAuthStatus: ENOENT → not installed", () => {
  const status = parseAuthStatus(enoent());
  assert.ok(status);
  assert.equal(status!.installed, false);
  assert.equal(status!.authed, false);
});

test("parseAuthStatus: non-JSON output → null (caller falls back)", () => {
  assert.equal(parseAuthStatus(ok("Usage: claude auth status ...")), null);
  assert.equal(parseAuthStatus(ok("")), null);
  // JSON without a loggedIn boolean is not authoritative.
  assert.equal(parseAuthStatus(ok(JSON.stringify({ something: 1 }))), null);
});

test("parseVersion: a version line on exit 0 → installed", () => {
  const v = parseVersion(ok("2.1.159 (Claude Code)"));
  assert.equal(v.installed, true);
  assert.equal(v.version, "2.1.159");
  assert.equal(parseVersion(enoent()).installed, false);
});

test("detectClaude: clean auth-status path (no fallback, no probe)", async () => {
  const spawnFn = fakeSpawn({
    "auth status": ok(JSON.stringify({ loggedIn: true, email: "a@b.com", authMethod: "claude.ai" })),
  });
  const status = await detectClaude(spawnFn);
  assert.equal(status.installed, true);
  assert.equal(status.authed, true);
  assert.equal(status.email, "a@b.com");
});

test("detectClaude: not installed when auth-status and --version both ENOENT", async () => {
  const spawnFn = fakeSpawn({}); // everything → enoent
  const status = await detectClaude(spawnFn);
  assert.equal(status.installed, false);
  assert.equal(status.authed, false);
});

test("detectClaude: old CLI (non-JSON status) → installed via --version, not authed (no probe)", async () => {
  const spawnFn = fakeSpawn({
    "auth status": ok("Unknown command: auth", 1),
    "--version": ok("1.0.0 (Claude Code)"),
  });
  const status = await detectClaude(spawnFn, { probe: false });
  assert.equal(status.installed, true);
  assert.equal(status.authed, false);
  assert.match(status.detail ?? "", /older CLI|auth status/i);
});

test("detectClaude: probe path confirms auth when opted in", async () => {
  const spawnFn = fakeSpawn({
    "auth status": ok("not json"),
    "--version": ok("1.0.0 (Claude Code)"),
    "-p ok": ok(JSON.stringify({ result: "ok" })), // exit 0 → authed
  });
  const status = await detectClaude(spawnFn, { probe: true });
  assert.equal(status.installed, true);
  assert.equal(status.authed, true);
});

test("detectClaude: probe path reports not-authed on a non-zero probe", async () => {
  const spawnFn = fakeSpawn({
    "auth status": ok("not json"),
    "--version": ok("1.0.0 (Claude Code)"),
    "-p ok": ok("auth error", 1),
  });
  const status = await detectClaude(spawnFn, { probe: true });
  assert.equal(status.installed, true);
  assert.equal(status.authed, false);
});
