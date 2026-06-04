/**
 * Claude CLI detection for the launcher.
 *
 * Tome narrates on the user's existing Claude subscription via the local
 * `claude` binary (no API key). Before we offer narration we must know two
 * things: is `claude` INSTALLED, and is the user LOGGED IN? The UI uses this to
 * show a "Connect Claude" step instead of letting a narration run fail.
 *
 * Detection method (lightest reliable first, with fallbacks):
 *
 *   1. `claude auth status --json`  ← the primary path.
 *      The CLI (v2.x) ships a non-interactive auth subcommand that prints a JSON
 *      envelope and exits 0 even when logged out:
 *        { "loggedIn": true, "authMethod": "claude.ai",
 *          "email": "you@example.com", "subscriptionType": "max", ... }
 *      A clean parse with `loggedIn:true` is authoritative — NO model spend, and
 *      it surfaces the email. ~0.5s on a warm machine.
 *
 *   2. If `auth status` is missing/old (non-JSON or a usage error), fall back to
 *      `claude --version` to confirm INSTALLED, then a tiny one-token probe
 *      `claude -p ok --model haiku` with a short timeout to confirm AUTHED
 *      (exit 0 = authed; an auth error / non-zero = not authed). This is the
 *      ONLY path that costs a (minuscule) token, and only when the clean path is
 *      unavailable.
 *
 *   3. If `claude` is not on PATH at all (spawn ENOENT), report not installed.
 *
 * The `spawnFn` is injectable so the parser/flow can be unit-tested with a fake
 * runner — no real `claude` is ever needed in tests.
 */

import { spawn } from "node:child_process";

/** Result of a best-effort login launch. */
export interface LoginLaunch {
  /** True if we spawned a `claude login` flow for the user. */
  launched: boolean;
  /** Fallback instructions when we could not launch it for them. */
  instructions?: string;
  detail?: string;
}

/** The shape the `/api/auth` endpoint returns. */
export interface AuthStatus {
  /** Is the `claude` binary resolvable on PATH? */
  installed: boolean;
  /** Is the user logged in (active subscription)? */
  authed: boolean;
  /** The account email, when the CLI exposes it. */
  email?: string;
  /** Human-readable detail (method used, or why detection is uncertain). */
  detail?: string;
}

/** Result of running a child process to completion. */
export interface SpawnResult {
  /** Process exit code (-1 if it never started cleanly). */
  code: number;
  stdout: string;
  stderr: string;
  /** True when the binary could not be found / spawned at all (ENOENT etc.). */
  spawnFailed: boolean;
}

/** Injectable process runner (real one defined below; tests pass a fake). */
export type SpawnFn = (
  bin: string,
  args: string[],
  opts: { timeoutMs: number },
) => Promise<SpawnResult>;

/** Shape of the `claude auth status --json` envelope (fields we read). */
interface ClaudeAuthJson {
  loggedIn?: boolean;
  authMethod?: string;
  apiProvider?: string;
  email?: string;
  subscriptionType?: string;
}

/**
 * Parse a `claude auth status --json` result into an AuthStatus, or return null
 * if this result is NOT a usable auth-status envelope (so the caller can fall
 * back). Exported for unit testing the parser in isolation.
 *
 * A `loggedIn` boolean is the signal we require: present → authoritative.
 */
export function parseAuthStatus(res: SpawnResult): AuthStatus | null {
  if (res.spawnFailed) return { installed: false, authed: false, detail: "claude not found on PATH" };

  // Even a logged-out CLI exits 0 here and prints JSON; a usage error (old CLI
  // without the subcommand) prints help to stderr and/or non-JSON — bail to
  // the fallback in that case.
  const text = res.stdout.trim();
  if (!text) return null;

  let parsed: ClaudeAuthJson;
  try {
    parsed = JSON.parse(text) as ClaudeAuthJson;
  } catch {
    return null; // not the JSON envelope → fall back
  }
  if (typeof parsed.loggedIn !== "boolean") return null;

  const status: AuthStatus = {
    installed: true,
    authed: parsed.loggedIn,
    detail: parsed.loggedIn
      ? `logged in via ${parsed.authMethod ?? "claude"}` +
        (parsed.subscriptionType ? ` (${parsed.subscriptionType})` : "")
      : "claude is installed but not logged in",
  };
  if (parsed.email) status.email = parsed.email;
  return status;
}

/**
 * Interpret a `claude --version` result: a clean exit with a version-looking
 * line means INSTALLED. Used only on the fallback path.
 */
export function parseVersion(res: SpawnResult): { installed: boolean; version?: string } {
  if (res.spawnFailed) return { installed: false };
  const text = (res.stdout || res.stderr).trim();
  // e.g. "2.1.159 (Claude Code)" — accept any leading semver-ish token on exit 0.
  if (res.code === 0 && /\d+\.\d+/.test(text)) {
    return { installed: true, version: text.split(/\s+/)[0] };
  }
  // Some shims print the version to stderr but still exit 0; be lenient.
  return { installed: res.code === 0 && text.length > 0, version: text || undefined };
}

/**
 * Detect Claude CLI install + login. Tries the clean `auth status` path first,
 * then falls back to `--version` (+ a tiny probe) for older CLIs. Pure aside
 * from the injected `spawnFn` — no global state, no caching (the server layer
 * caches the result briefly).
 *
 * `probe` (default false): only when true AND the clean path failed do we spend
 * a single tiny token to confirm auth. The server calls with `probe:false` by
 * default to guarantee zero spend; a caller can opt in.
 */
export async function detectClaude(
  spawnFn: SpawnFn,
  opts: { bin?: string; probe?: boolean; timeoutMs?: number } = {},
): Promise<AuthStatus> {
  const bin = opts.bin ?? "claude";
  const timeoutMs = opts.timeoutMs ?? 15_000;

  // 1. Clean path: `claude auth status --json`.
  const statusRes = await spawnFn(bin, ["auth", "status", "--json"], { timeoutMs });
  const parsed = parseAuthStatus(statusRes);
  if (parsed) return parsed;

  // 2. Fallback: confirm installed via --version.
  const versionRes = await spawnFn(bin, ["--version"], { timeoutMs });
  const ver = parseVersion(versionRes);
  if (!ver.installed) {
    return {
      installed: false,
      authed: false,
      detail: "claude not found on PATH (install it and run `claude login`)",
    };
  }

  // Installed but we couldn't read auth state cleanly.
  if (!opts.probe) {
    return {
      installed: true,
      authed: false,
      detail:
        "claude is installed; login state could not be read via `auth status` " +
        "(older CLI?). Try narrating, or run `claude auth status` in a terminal.",
    };
  }

  // 3. Last resort (opt-in): a single tiny token probe.
  const probeRes = await spawnFn(
    bin,
    ["-p", "ok", "--model", "haiku", "--output-format", "json"],
    { timeoutMs },
  );
  const authed = probeRes.code === 0 && !probeRes.spawnFailed;
  return {
    installed: true,
    authed,
    detail: authed
      ? "authed (confirmed via a tiny probe call)"
      : "claude is installed but the auth probe failed — run `claude login`",
  };
}

/**
 * Best-effort: launch `claude login` DETACHED so its OAuth/browser flow opens
 * for the user, then return immediately. We do not wait on it — the client will
 * re-poll `/api/auth` until `authed` flips true. If the spawn fails (claude not
 * on PATH, or no interactive terminal), we return manual instructions instead.
 *
 * Note: `claude login` is interactive; detaching lets it own the terminal/OAuth
 * without blocking the HTTP request. We `unref()` so it can outlive the server.
 */
export function launchLogin(bin = "claude"): LoginLaunch {
  try {
    const child = spawn(bin, ["login"], {
      detached: true,
      stdio: "ignore",
      shell: process.platform === "win32",
    });
    child.on("error", () => {
      /* swallowed — we already returned; the re-poll will reveal the real state */
    });
    child.unref();
    return {
      launched: true,
      detail:
        "Launched `claude login` — complete the sign-in in the window/terminal " +
        "that opened, then this page will detect it.",
    };
  } catch {
    return {
      launched: false,
      instructions: "Run `claude login` in a terminal, then retry.",
      detail: "could not spawn `claude login` automatically",
    };
  }
}

/**
 * The real process runner: spawns a child, collects stdout/stderr, enforces a
 * timeout, and reports a clean `spawnFailed` on ENOENT rather than throwing.
 * `shell:true` on Windows so `claude.cmd` resolves from PATH.
 */
export const realSpawn: SpawnFn = (bin, args, { timeoutMs }) =>
  new Promise<SpawnResult>((resolve) => {
    let child;
    try {
      child = spawn(bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: process.platform === "win32",
      });
    } catch {
      resolve({ code: -1, stdout: "", stderr: "", spawnFailed: true });
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      resolve({ code: -1, stdout, stderr, spawnFailed: false });
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => (stderr += d.toString("utf8")));

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // ENOENT = binary not on PATH → a clean "not installed" signal.
      const spawnFailed = err.code === "ENOENT";
      resolve({ code: -1, stdout, stderr, spawnFailed });
    });

    child.on("close", (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, spawnFailed: false });
    });
  });
