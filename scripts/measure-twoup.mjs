#!/usr/bin/env node
/**
 * measure-twoup.mjs — verify the TWO-UP reader fills a wide/ultrawide pane.
 *
 * Renders the example book in headless Chromium at viewport 3840 and reports the
 * real geometry of the reader pane, the reading column, and the side panel.
 * Asserts:
 *   1. the reading column is LEFT-positioned (its left edge ≈ reader left edge,
 *      NOT centred),
 *   2. the side panel is present and visible and fills toward the right edge,
 *   3. the combined [reading + sidepanel] right edge is within ~5% of the
 *      reader's right edge (the pane is filled, not ~40%).
 *
 * Uses the static serve + "try the example" so a book renders without launcher
 * onboarding. Exit 0 = all assertions pass.
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = process.argv[2] ?? "8198";
const WIDTH = Number(process.argv[3] ?? 3840);
const srv = spawn(process.execPath, ["scripts/serve-viewer.mjs", PORT], { stdio: "ignore" });
const stop = () => { try { srv.kill("SIGTERM"); } catch {} };
process.on("exit", stop);

let up = false;
for (let i = 0; i < 25; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/`); if (r.ok) { up = true; break; } } catch {} await sleep(300); }
if (!up) { console.error("serve did not start"); stop(); process.exit(2); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: 1600 } });
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
await sleep(1200);
await page.click("#try-example-hero").catch(() => {});
await page.click("#choose-folder-hero").catch(() => {});
await sleep(2000);

const m = await page.evaluate(() => {
  const box = (sel) => {
    const e = typeof sel === "string" ? document.querySelector(sel) : sel;
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { w: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right) };
  };
  const reader = document.getElementById("reader");
  const reading = document.querySelector(".reading");
  const sidepanel = document.getElementById("sidepanel");
  const cs = reading ? getComputedStyle(reading) : null;
  const spcs = sidepanel ? getComputedStyle(sidepanel) : null;
  return {
    viewport: window.innerWidth,
    measureVar: getComputedStyle(document.documentElement).getPropertyValue("--measure").trim(),
    reader: box(reader),
    reading: box(reading),
    readingMargin: cs ? `${cs.marginLeft} / ${cs.marginRight}` : null,
    sidepanel: box(sidepanel),
    sidepanelHidden: sidepanel ? sidepanel.hidden : null,
    sidepanelPosition: spcs?.position,
    floorplanInPanel: !!document.querySelector("#sidepanel #floorplan .floorplan-svg"),
    outlineInPanel: !!document.querySelector("#sidepanel #chapter-outline .panel-outline-list"),
    nodesStubInPanel: !!document.querySelector("#sidepanel #nodes-panel .panel-nodes-stub"),
    bookRendered: !!document.querySelector("#book .chapter"),
  };
});

console.log(JSON.stringify(m, null, 2));

// ── assertions ───────────────────────────────────────────────────────────────
const fails = [];
const reader = m.reader, reading = m.reading, panel = m.sidepanel;
if (!reader || !reading) fails.push("reader or reading box missing");
else {
  // 1. reading LEFT-positioned: its left edge ~ reader left edge (within 60px of
  //    the reader's content padding ~28px). A centred column would sit far right.
  const leftGap = reading.left - reader.left;
  if (leftGap > 80) fails.push(`reading not left-aligned (left gap ${leftGap}px from reader left)`);
  // Also: reading must NOT be horizontally centred in the reader.
  const center = reader.left + reader.w / 2;
  const readingCenter = reading.left + reading.w / 2;
  if (Math.abs(readingCenter - center) < reader.w * 0.12) {
    fails.push(`reading appears centred (reading center ${Math.round(readingCenter)} vs reader center ${Math.round(center)})`);
  }
}
if (!panel || m.sidepanelHidden) fails.push("side panel missing or hidden");
else {
  // 2 & 3. combined right edge within ~5% of reader right edge.
  const combinedRight = Math.max(reading?.right ?? 0, panel.right);
  const gap = reader.right - combinedRight;
  const pct = (gap / reader.w) * 100;
  if (pct > 5) fails.push(`pane not filled: combined right edge ${combinedRight} vs reader right ${reader.right} (gap ${gap}px = ${pct.toFixed(1)}% > 5%)`);
  if (m.floorplanInPanel !== true) fails.push("floor-plan not rendered inside side panel");
  if (m.outlineInPanel !== true) fails.push("'In this chapter' outline not in side panel");
  if (m.nodesStubInPanel !== true) fails.push("Nodes stub not in side panel");
}

await browser.close();
stop();

if (fails.length) {
  console.log("\nMEASURE: FAIL ✗");
  for (const f of fails) console.log("  - " + f);
  process.exit(1);
}
console.log("\nMEASURE: PASS ✓  (reader filled by reading-left + sidepanel-right)");
process.exit(0);
