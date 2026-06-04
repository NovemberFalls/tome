/**
 * ClaudeCliClient tests — NO real model spend. We point the client at a tiny
 * Node script that stands in for the `claude` binary: it echoes the args it was
 * given + reads stdin, then prints a canned `--output-format json` envelope.
 * This verifies our EXACT lean invocation (flags + stdin piping) and the JSON
 * parsing / usage mapping, plus the error path on a non-zero exit.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClaudeCliClient } from "./narrate/claudeCli.js";

/**
 * Write a fake `claude` as a Node script wrapped in a platform launcher, and
 * return the launcher path as `bin` (a single path, no spaces) so it survives
 * the client's spawn (shell:true on win32). The launcher forwards argv + stdin.
 */
async function fakeClaude(scriptBody: string): Promise<{ dir: string; bin: string }> {
  const dir = await mkdtemp(join(tmpdir(), "tome-fakecli-"));
  const script = join(dir, "fake-claude.mjs");
  await writeFile(script, scriptBody, "utf8");

  if (process.platform === "win32") {
    const cmd = join(dir, "claude.cmd");
    // %* forwards all args; stdin flows through automatically.
    await writeFile(cmd, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`, "utf8");
    return { dir, bin: cmd };
  }
  // POSIX: an executable shell shim.
  const sh = join(dir, "claude");
  await writeFile(sh, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
    mode: 0o755,
  });
  return { dir, bin: sh };
}

test("ClaudeCliClient uses the lean invocation, pipes prompt via stdin, parses JSON", async () => {
  const argsOut = join(await mkdtemp(join(tmpdir(), "tome-args-")), "args.json");
  const { dir, bin } = await fakeClaude(
    `
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
let stdin = "";
try { stdin = readFileSync(0, "utf8"); } catch {}
writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify({ args, stdin }));
process.stdout.write(JSON.stringify({
  type: "result", is_error: false, result: '{"blocks":[]}',
  total_cost_usd: 0.0123,
  usage: { input_tokens: 4242, output_tokens: 111 },
}));
`,
  );

  try {
    const client = new ClaudeCliClient({ bin });
    const res = await client.complete({
      system: "MY SYSTEM PROMPT",
      prompt: "MY USER PROMPT",
      model: "opus",
    });

    // Result text + usage mapping.
    assert.equal(res.text, '{"blocks":[]}');
    assert.equal(res.usage?.inputTokens, 4242);
    assert.equal(res.usage?.outputTokens, 111);
    assert.equal(res.usage?.costUsd, 0.0123);

    // The exact lean invocation: --print, json output, model, system-prompt-FILE,
    // and tools disabled. The system prompt goes via a temp FILE (not argv); the
    // user prompt goes via STDIN.
    const dump = JSON.parse(await readFile(argsOut, "utf8")) as {
      args: string[];
      stdin: string;
    };
    assert.ok(dump.args.includes("--print"), "--print present");
    assert.ok(dump.args.includes("--output-format"), "--output-format present");
    assert.ok(dump.args.includes("json"), "json format value");
    const modelIdx = dump.args.indexOf("--model");
    assert.equal(dump.args[modelIdx + 1], "opus", "--model opus");
    const sysIdx = dump.args.indexOf("--system-prompt-file");
    assert.ok(sysIdx !== -1, "--system-prompt-file used (not inline argv)");
    assert.match(dump.args[sysIdx + 1]!, /system\.txt$/, "points at a temp system file");
    assert.ok(dump.args.includes("--disallowedTools"), "tools disabled to trim overhead");
    // The user prompt was piped via stdin, NOT placed in argv.
    assert.equal(dump.stdin, "MY USER PROMPT", "user prompt piped via stdin");
    assert.ok(!dump.args.includes("MY USER PROMPT"), "prompt is not in argv");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ClaudeCliClient throws a clear, auth-hinting error on non-zero exit", async () => {
  const { dir, bin } = await fakeClaude(
    `process.stderr.write("not logged in"); process.exit(1);`,
  );
  try {
    const client = new ClaudeCliClient({ bin });
    await assert.rejects(
      () => client.complete({ system: "s", prompt: "p", model: "opus" }),
      /Claude CLI call failed.*claude login/s,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ClaudeCliClient throws when the CLI returns non-JSON output", async () => {
  const { dir, bin } = await fakeClaude(`process.stdout.write("totally not json");`);
  try {
    const client = new ClaudeCliClient({ bin });
    await assert.rejects(
      () => client.complete({ system: "s", prompt: "p", model: "opus" }),
      /did not return valid JSON/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
