#!/usr/bin/env node
/**
 * One-off layout probe: render the example book in a real browser and report the
 * reading column's actual width/position vs the reader pane, so we fix the CSS
 * from MEASUREMENTS, not guesses. Uses the static serve (no token) + "try the
 * example" so a book renders without the launcher onboarding.
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = process.argv[2] ?? "8197";
const srv = spawn(process.execPath, ["scripts/serve-viewer.mjs", PORT], { stdio: "ignore" });
const stop = () => { try { srv.kill("SIGTERM"); } catch {} };
process.on("exit", stop);

let up = false;
for (let i = 0; i < 25; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/`); if (r.ok) { up = true; break; } } catch {} await sleep(300); }
if (!up) { console.error("serve did not start"); stop(); process.exit(2); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
await sleep(1200);
// Static landing → render the example (klikor) so .reading exists.
await page.click("#try-example-hero").catch(() => {});
await page.click("#choose-folder-hero").catch(() => {});
await sleep(2000);

const m = await page.evaluate(() => {
  const box = (sel) => { const e = typeof sel === "string" ? document.querySelector(sel) : sel; if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right) }; };
  const reading = document.querySelector(".reading");
  const cs = reading ? getComputedStyle(reading) : null;
  const layout = document.querySelector(".layout");
  const lcs = layout ? getComputedStyle(layout) : null;
  const reader = document.getElementById("reader");
  return {
    bodyClasses: document.body.className,
    measureVar: getComputedStyle(document.documentElement).getPropertyValue("--measure").trim(),
    reader: box(reader),
    layout: box(".layout"),
    layoutDisplay: lcs?.display,
    reading: box(".reading"),
    readingMaxWidth: cs?.maxWidth,
    readingMargin: cs ? `${cs.marginLeft} / ${cs.marginRight}` : null,
    bookRendered: !!document.querySelector("#book .chapter"),
  };
});
console.log(JSON.stringify(m, null, 2));
await browser.close();
stop();
