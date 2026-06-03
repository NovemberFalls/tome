/**
 * `ClaudeCliClient` — a `ModelClient` backed by the local `claude` CLI binary.
 * NODE-ONLY (spawns a child process + writes temp files). NEVER import this from
 * `core/` or `browser.ts`; the CLI injects it.
 *
 * Auth model: the CLI uses the user's active Claude subscription (NO API key).
 * We call it headlessly:
 *
 *   claude --print --output-format json --model <model>
 *          --system-prompt-file <tmp> --disallowedTools <…>   < stdin(prompt)
 *
 * Why these flags:
 *   - `--print` (-p) runs one-shot and exits (no REPL).
 *   - `--output-format json` gives a parseable envelope; the model's text is in
 *     `.result`, with `usage` + `total_cost_usd` alongside.
 *   - `--system-prompt-file` REPLACES the agent's default system prompt with our
 *     lean ontology prompt (file, not arg, so a large prompt can't hit argv
 *     limits) — measured to cut the cached context overhead ~40k → ~26k tokens.
 *   - the USER prompt is piped via STDIN (chapter source can be large; this
 *     dodges Windows' ~32k argv length limit entirely).
 *   - `--disallowedTools` turns off the built-in tools (we narrate from the
 *     prompt only), shaving the per-call tool-definition overhead.
 */

import { spawn } from "node:child_process";
import { writeFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelClient, ModelUsage } from "../core/narrate.js";

/** Tools we never need for narration — disabling them trims the call overhead. */
const DISALLOWED_TOOLS = [
  "Bash",
  "Read",
  "Write",
  "Edit",
  "Glob",
  "Grep",
  "WebSearch",
  "WebFetch",
  "Task",
  "TodoWrite",
  "NotebookEdit",
  "BashOutput",
  "KillBash",
].join(",");

export interface ClaudeCliOptions {
  /** Path/name of the CLI binary (default "claude" — resolved via PATH). */
  bin?: string;
  /**
   * Per-call timeout in ms (default 300_000 / 5 min). Large chapters — especially
   * landing-page HTML with many files — can take 3-4 min for Opus; 5 min gives
   * comfortable headroom without hanging indefinitely on a truly stuck call.
   */
  timeoutMs?: number;
}

/** Shape of the `claude --output-format json` envelope (fields we read). */
interface ClaudeJsonResult {
  type?: string;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    [k: string]: unknown;
  };
}

export class ClaudeCliClient implements ModelClient {
  private readonly bin: string;
  private readonly timeoutMs: number;

  constructor(opts: ClaudeCliOptions = {}) {
    this.bin = opts.bin ?? "claude";
    this.timeoutMs = opts.timeoutMs ?? 300_000;
  }

  async complete(req: {
    system: string;
    prompt: string;
    model: string;
  }): Promise<{ text: string; usage?: ModelUsage }> {
    // Write the system prompt to a temp file (avoids argv length limits and
    // keeps the call lean). Cleaned up in `finally`, even on error.
    const dir = await mkdtemp(join(tmpdir(), "tome-sys-"));
    const sysFile = join(dir, "system.txt");
    await writeFile(sysFile, req.system, "utf8");

    try {
      const args = [
        "--print",
        "--output-format",
        "json",
        "--model",
        req.model,
        "--system-prompt-file",
        sysFile,
        "--disallowedTools",
        DISALLOWED_TOOLS,
      ];
      const { stdout, code } = await this.run(args, req.prompt);

      if (code !== 0) {
        throw cliError(
          `Claude CLI exited with code ${code}.`,
          stdout,
        );
      }

      let parsed: ClaudeJsonResult;
      try {
        parsed = JSON.parse(stdout) as ClaudeJsonResult;
      } catch {
        throw cliError(
          "Claude CLI did not return valid JSON.",
          stdout,
        );
      }

      if (parsed.is_error || typeof parsed.result !== "string") {
        throw cliError(
          "Claude CLI reported an error or returned no result text.",
          stdout,
        );
      }

      return {
        text: parsed.result,
        usage: mapUsage(parsed),
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Spawn the CLI, pipe `input` to stdin, collect stdout/stderr, enforce timeout. */
  private run(
    args: string[],
    input: string,
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    return new Promise((resolve, reject) => {
      let child;
      try {
        // `shell: true` so Windows resolves `claude.cmd` from PATH.
        child = spawn(this.bin, args, {
          stdio: ["pipe", "pipe", "pipe"],
          shell: process.platform === "win32",
        });
      } catch (e) {
        reject(spawnError(e));
        return;
      }

      let stdout = "";
      let stderr = "";
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        reject(
          new Error(
            `Claude CLI call timed out after ${this.timeoutMs}ms (model was still running).`,
          ),
        );
      }, this.timeoutMs);

      child.stdout?.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
      child.stderr?.on("data", (d: Buffer) => (stderr += d.toString("utf8")));

      child.on("error", (e: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(spawnError(e));
      });

      child.on("close", (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, code: code ?? -1 });
      });

      // Feed the (possibly large) user prompt via stdin, then close it.
      child.stdin?.on("error", () => {
        /* ignore EPIPE if the child died early; close handler reports the real error */
      });
      child.stdin?.end(input, "utf8");
    });
  }
}

const AUTH_HINT =
  "ensure `claude` is installed and logged in (an active Claude subscription). Run `claude login`.";

function spawnError(e: unknown): Error {
  const base = e instanceof Error ? e.message : String(e);
  return new Error(`Claude CLI call failed — ${AUTH_HINT}\n  (${base})`);
}

function cliError(reason: string, stdout: string): Error {
  const tail = stdout.trim().slice(0, 500);
  return new Error(
    `Claude CLI call failed — ${reason} ${AUTH_HINT}` +
      (tail ? `\n  output: ${tail}` : ""),
  );
}

function mapUsage(parsed: ClaudeJsonResult): ModelUsage | undefined {
  const u = parsed.usage;
  if (!u && parsed.total_cost_usd === undefined) return undefined;
  return {
    inputTokens: typeof u?.input_tokens === "number" ? u.input_tokens : undefined,
    outputTokens:
      typeof u?.output_tokens === "number" ? u.output_tokens : undefined,
    costUsd:
      typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : undefined,
  };
}
