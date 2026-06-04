#!/usr/bin/env node
/**
 * smoke-launcher.mjs — a REAL browser smoke gate.
 *
 * Typecheck/unit/build gates never load the page in a browser, so runtime DOM
 * errors (e.g. an insertBefore on a non-child that kills boot) slip through and
 * the page silently falls back to the static shell. This catches that class of
 * bug: it boots the launcher server, loads the page in headless Chromium, and
 * asserts the app actually enters LAUNCHER mode with ZERO uncaught page errors.
 *
 * Usage: node scripts/smoke-launcher.mjs [port]   (exit 0 = pass, 1 = fail)
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = process.argv[2] ?? "8199";
const ORIGIN = `http://127.0.0.1:${PORT}/`;

const srv = spawn(
  process.execPath,
  ["packages/server/dist/cli.js", "--no-open", "--port", PORT],
  { stdio: "ignore" },
);
const stop = () => { try { srv.kill("SIGTERM"); } catch {} };
process.on("exit", stop);

// Wait for the server.
let up = false;
for (let i = 0; i < 25; i++) {
  try { const r = await fetch(ORIGIN); if (r.ok) { up = true; break; } } catch {}
  await sleep(300);
}
if (!up) { console.error("FAIL: server did not start on " + PORT); stop(); process.exit(2); }

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console.error: " + m.text()); });

await page.goto(ORIGIN, { waitUntil: "domcontentloaded" }).catch((e) => errors.push("goto: " + e.message));
// Let boot + auth detection + onboarding mount settle.
await sleep(3000);

const state = await page.evaluate(() => ({
  launcherMode: document.body.classList.contains("launcher-mode"),
  staticMode: document.body.classList.contains("static-mode"),
  overlayShown: (() => { const o = document.getElementById("launcher-overlay"); return o ? !o.hidden : false; })(),
  hasRail: !!document.getElementById("open-folder-side"),
  hasThemeCards: document.querySelectorAll(".theme-card").length,
  tokenPresent: (document.querySelector('meta[name="tome-session-token"]')?.getAttribute("content") || "").length > 0,
}));

await browser.close();
stop();

console.log(JSON.stringify({ errors, ...state }, null, 2));

// Pass = the page entered launcher mode (boot reached the token branch and ran
// the loop) with no uncaught errors, and the onboarding actually rendered.
const ok =
  errors.length === 0 &&
  state.launcherMode === true &&
  state.staticMode === false &&
  state.overlayShown === true;

console.log(ok ? "SMOKE: PASS ✓" : "SMOKE: FAIL ✗");
process.exit(ok ? 0 : 1);
