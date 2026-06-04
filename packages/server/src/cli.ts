#!/usr/bin/env node
/**
 * Tome launcher CLI — `tome serve`.
 *
 *   tome serve [--port <p>] [--no-open]
 *
 * Picks a port (default 8088, or the next free one), starts the launcher server
 * bound to 127.0.0.1, prints the URL, and opens the browser (unless --no-open).
 * This is the developer/host harness — the END-USER experience is the browser
 * UI it serves, not this command.
 */

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import process from "node:process";
import { argv } from "node:process";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";

import { startServer } from "./server.js";

interface ServeArgs {
  port: number | undefined;
  open: boolean;
  help: boolean;
}

const DEFAULT_PORT = 8088;

const USAGE =
  "usage:\n" +
  "  tome serve [--port <p>] [--no-open]\n" +
  "\n" +
  "  --port <p>   Port to bind on 127.0.0.1 (default 8088, or next free).\n" +
  "  --no-open    Do not open the browser automatically.\n" +
  "  -h, --help   Show this help.\n";

export function parseServeArgs(argv: string[]): ServeArgs {
  const out: ServeArgs = { port: undefined, open: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a) continue;
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--no-open") out.open = false;
    else if (a === "--port" || a.startsWith("--port=")) {
      const eq = a.indexOf("=");
      const raw = eq !== -1 ? a.slice(eq + 1) : argv[++i];
      const n = raw !== undefined ? Number.parseInt(raw, 10) : NaN;
      if (Number.isFinite(n) && n > 0 && n < 65536) out.port = n;
    }
    // `serve` itself is the only subcommand; ignore other positionals.
  }
  return out;
}

/**
 * Find a free TCP port at or after `start`, scanning up to `tries` ports. Binds
 * a throwaway server to 127.0.0.1 to test each candidate. Resolves with the
 * first free port, or rejects if none is free in the window.
 */
export async function findFreePort(start: number, tries = 50): Promise<number> {
  for (let port = start; port < start + tries; port++) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`no free port found in ${start}..${start + tries - 1}`);
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

/** Open `url` in the default browser per platform. Best-effort; never throws. */
export function openBrowser(url: string): void {
  try {
    const platform = process.platform;
    if (platform === "win32") {
      // `start` is a cmd builtin; the empty title arg avoids quoting pitfalls.
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    /* best-effort; the URL is printed regardless */
  }
}

async function main(): Promise<number> {
  const args = parseServeArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const start = args.port ?? DEFAULT_PORT;
  let port: number;
  try {
    // If the user named a specific port, honor it exactly (fail loudly if taken
    // so they notice); otherwise scan for the next free port from the default.
    port = args.port !== undefined ? args.port : await findFreePort(start);
  } catch (e) {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }

  let running;
  try {
    running = await startServer({ port });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(
      `error: could not start server on port ${port}: ${msg}\n` +
        (args.port !== undefined ? "Try a different --port.\n" : ""),
    );
    return 1;
  }

  process.stdout.write(`\n  Tome is running at  ${running.url}\n`);
  process.stdout.write(`  (loopback only — bound to 127.0.0.1)\n\n`);

  if (args.open) {
    // The token is in the served HTML; opening the bare URL is correct.
    openBrowser(running.url);
  } else {
    process.stdout.write("  --no-open: open the URL above in your browser.\n\n");
  }

  // Graceful shutdown on Ctrl-C / SIGTERM.
  const shutdown = () => {
    process.stdout.write("\n  Shutting down…\n");
    running.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Keep the process alive (the server holds the event loop open).
  return new Promise<number>(() => {});
}

/**
 * Run `main()` only when this file is the entry point (`node cli.js` / the
 * `tome-serve` bin), NOT when it is imported (e.g. by a test importing
 * `parseServeArgs`). Otherwise importing the module would boot a server.
 */
function isMain(): boolean {
  const entry = argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main()
    .then((code) => {
      if (typeof code === "number") process.exit(code);
    })
    .catch((e) => {
      process.stderr.write(`fatal: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    });
}
