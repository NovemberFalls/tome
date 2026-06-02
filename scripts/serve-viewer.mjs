#!/usr/bin/env node
// Tiny zero-dependency static server for the Tome viewer (dev harness — the
// real product flow is a folder picker, not this). Serves packages/viewer/public.
// Usage: node scripts/serve-viewer.mjs [port]

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../packages/viewer/public/", import.meta.url));
const port = Number(process.argv[2] ?? 8088);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".map": "application/json",
};

http
  .createServer(async (req, res) => {
    try {
      let p = decodeURIComponent((req.url ?? "/").split("?")[0]);
      if (p === "/" || p === "") p = "/index.html";
      // prevent path traversal
      const safe = normalize(p).replace(/^(\.\.[/\\])+/, "");
      const fp = join(root, safe);
      const data = await readFile(fp);
      res.writeHead(200, { "content-type": MIME[extname(fp)] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("404 not found");
    }
  })
  .listen(port, "127.0.0.1", () => {
    console.log(`Tome viewer serving at http://localhost:${port}/`);
    console.log(`  default  → Klikor narrated demo (rich content)`);
    console.log(`  ?src=tome-self.tome.json → Tome reading itself (engine output)`);
  });
