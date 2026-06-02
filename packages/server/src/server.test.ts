/**
 * Launcher-server smoke test — NO model spend.
 *
 * Boots the server on an ephemeral port with a fake auth `spawnFn` (so no real
 * `claude` is touched) and a temp `publicDir`, then asserts:
 *   - GET /api/health with the token → 200 { ok:true }; without → 403,
 *   - a bad Host header → 403 (DNS-rebinding guard),
 *   - GET /api/auth → the AuthStatus JSON shape,
 *   - GET /api/browse?path= → drives/dirs shape,
 *   - GET /api/scan?path=<tiny fixture> (SSE) → scan_progress* … scanned … saved … done,
 *   - the scan auto-saved a book the library endpoints can list/load/delete,
 *   - GET / serves index.html WITH the injected session token.
 *
 * The library lives under an injected temp `dataDir` so the test spends nothing
 * and leaves no trace in the real `~/.tome`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer, type RunningServer } from "./server.js";
import type { SpawnFn } from "./auth.js";
import type { BookMeta } from "./library.js";

/** A fake spawn that reports an installed + logged-in claude (no real CLI). */
const fakeAuthSpawn: SpawnFn = async (_bin, args) => {
  if (args.join(" ").startsWith("auth status")) {
    return {
      code: 0,
      stdout: JSON.stringify({ loggedIn: true, email: "test@example.com", authMethod: "claude.ai" }),
      stderr: "",
      spawnFailed: false,
    };
  }
  return { code: -1, stdout: "", stderr: "", spawnFailed: true };
};

interface Resp {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

/** Plain HTTP helper with optional token header, Host override, and a body. */
function http(
  port: number,
  path: string,
  opts: { token?: string; host?: string; method?: string; body?: string } = {},
): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.token) headers["x-tome-token"] = opts.token;
    if (opts.host) headers["host"] = opts.host;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(opts.body));
    }
    const req = request(
      { host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d.toString("utf8")));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers }),
        );
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

/** Read an SSE stream to completion, returning the parsed `data:` events. */
function readSse(
  port: number,
  path: string,
  token: string,
): Promise<{ type: string; [k: string]: unknown }[]> {
  return new Promise((resolve, reject) => {
    const events: { type: string; [k: string]: unknown }[] = [];
    let buf = "";
    const req = request(
      { host: "127.0.0.1", port, path, headers: { "x-tome-token": token } },
      (res) => {
        if (res.statusCode !== 200) {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => reject(new Error(`SSE got ${res.statusCode}: ${body}`)));
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          let nl: number;
          while ((nl = buf.indexOf("\n\n")) !== -1) {
            const frame = buf.slice(0, nl);
            buf = buf.slice(nl + 2);
            for (const line of frame.split("\n")) {
              if (line.startsWith("data: ")) {
                try {
                  events.push(JSON.parse(line.slice(6)));
                } catch {
                  /* ignore non-JSON keepalives */
                }
              }
            }
          }
        });
        res.on("end", () => resolve(events));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** A tiny temp project to scan, a temp publicDir, and an isolated dataDir. */
async function makeFixtures(): Promise<{
  projectDir: string;
  publicDir: string;
  dataDir: string;
}> {
  const projectDir = await mkdtemp(join(tmpdir(), "tome-srv-proj-"));
  await writeFile(
    join(projectDir, "package.json"),
    JSON.stringify({ name: "srv-fixture", version: "1.0.0", main: "index.js" }),
  );
  await mkdir(join(projectDir, "src"), { recursive: true });
  await writeFile(join(projectDir, "src", "index.js"), "export const x = 1;\n");

  const publicDir = await mkdtemp(join(tmpdir(), "tome-srv-pub-"));
  await writeFile(
    join(publicDir, "index.html"),
    "<!doctype html><html><head><title>t</title></head><body>hi</body></html>",
  );

  const dataDir = await mkdtemp(join(tmpdir(), "tome-srv-data-"));
  return { projectDir, publicDir, dataDir };
}

test("launcher server: health/auth/browse/scan + token + host guards", async () => {
  const { projectDir, publicDir, dataDir } = await makeFixtures();
  let running: RunningServer | undefined;
  try {
    running = await startServer({
      port: 0, // ephemeral
      publicDir,
      spawnFn: fakeAuthSpawn,
      dataDir, // isolate the library under a temp dir — no real ~/.tome writes
    });
    const { port, token } = running;

    // 1. /api/health with token → 200 ok:true.
    const health = await http(port, "/api/health", { token });
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), { ok: true });

    // 2. /api/health WITHOUT token → 403.
    const noToken = await http(port, "/api/health");
    assert.equal(noToken.status, 403);

    // 3. /api/health with a BAD token → 403.
    const badToken = await http(port, "/api/health", { token: "deadbeef" });
    assert.equal(badToken.status, 403);

    // 4. Bad Host header → 403 (DNS-rebinding guard), even with a valid token.
    const badHost = await http(port, "/api/health", { token, host: "evil.example.com" });
    assert.equal(badHost.status, 403);

    // A good Host (localhost:port) is accepted.
    const goodHost = await http(port, "/api/health", { token, host: `localhost:${port}` });
    assert.equal(goodHost.status, 200);

    // 5. /api/auth → AuthStatus shape (installed+authed from the fake).
    const auth = await http(port, "/api/auth", { token });
    assert.equal(auth.status, 200);
    const authJson = JSON.parse(auth.body);
    assert.equal(authJson.installed, true);
    assert.equal(authJson.authed, true);
    assert.equal(authJson.email, "test@example.com");

    // 6. /api/browse with the project's path → its subdirs.
    const browseRes = await http(
      port,
      `/api/browse?path=${encodeURIComponent(projectDir)}`,
      { token },
    );
    assert.equal(browseRes.status, 200);
    const browseJson = JSON.parse(browseRes.body);
    assert.equal(browseJson.path, projectDir);
    assert.ok(Array.isArray(browseJson.dirs));
    assert.ok(browseJson.dirs.includes("src"), "browse lists the src subdir");

    // 7. /api/scan SSE → scan_progress … scanned … done.
    const events = await readSse(
      port,
      `/api/scan?path=${encodeURIComponent(projectDir)}&token=${token}`,
      token,
    );
    const types = events.map((e) => e.type);
    assert.ok(types.includes("scan_progress"), "emitted scan_progress");
    assert.ok(types.includes("scanned"), "emitted scanned with the bundle");
    assert.ok(types.includes("saved"), "emitted saved after auto-persist");
    assert.equal(types[types.length - 1], "done", "last event is done");

    // scan_progress < scanned < saved < done (ordering).
    assert.ok(types.indexOf("scan_progress") < types.indexOf("scanned"));
    assert.ok(types.indexOf("scanned") < types.indexOf("saved"));
    assert.ok(types.indexOf("saved") < types.lastIndexOf("done"));

    // The scanned event carries a real bundle.
    const scanned = events.find((e) => e.type === "scanned") as { bundle?: { project?: { name?: string } } };
    assert.ok(scanned?.bundle?.project?.name, "scanned event carries a bundle with a project name");

    // The saved event carries the BookMeta shelf card.
    const saved = events.find((e) => e.type === "saved") as { book?: { slug?: string; sourcePath?: string } };
    assert.ok(saved?.book?.slug, "saved event carries a book meta with a slug");
    const savedSlug = saved!.book!.slug as string;

    // 8. GET / serves index.html WITH the injected session token meta tag.
    const index = await http(port, "/", { token: undefined, host: `127.0.0.1:${port}` });
    assert.equal(index.status, 200);
    assert.match(index.body, /name="tome-session-token"/);
    assert.match(index.body, new RegExp(token));

    // 9. SSE scan with a bad token → 403 (the guard applies to SSE too).
    const badSse = await http(
      port,
      `/api/scan?path=${encodeURIComponent(projectDir)}&token=wrong`,
      { token: undefined },
    );
    assert.equal(badSse.status, 403);

    // 10. GET /api/library lists the 1 book the scan just auto-saved.
    const lib = await http(port, "/api/library", { token });
    assert.equal(lib.status, 200);
    const libJson = JSON.parse(lib.body) as { books: { slug: string; sourcePath: string }[] };
    assert.equal(libJson.books.length, 1, "the scanned book is on the shelf");
    assert.equal(libJson.books[0]?.slug, savedSlug, "listed slug matches the saved event");

    // 11. GET /api/library/<slug> returns the full bundle.
    const bookRes = await http(port, `/api/library/${savedSlug}`, { token });
    assert.equal(bookRes.status, 200);
    const bookJson = JSON.parse(bookRes.body) as { project?: { name?: string } };
    assert.ok(bookJson?.project?.name, "library book endpoint returns the bundle");

    // 12. GET an unknown slug → 404.
    const missing = await http(port, "/api/library/no-such-book", { token });
    assert.equal(missing.status, 404);

    // 12a. PUT /api/library/<slug> sets tags and returns the updated meta.
    const putTags = await http(port, `/api/library/${savedSlug}`, {
      token,
      method: "PUT",
      body: JSON.stringify({ tags: ["backend", "wip", "backend", "  "] }),
    });
    assert.equal(putTags.status, 200);
    const putJson = JSON.parse(putTags.body) as BookMeta;
    assert.deepEqual(putJson.tags, ["backend", "wip"], "PUT sanitizes + dedupes tags");

    // 12b. GET /api/library reflects the new tags.
    const libTagged = await http(port, "/api/library", { token });
    const libTaggedJson = JSON.parse(libTagged.body) as { books: BookMeta[] };
    assert.deepEqual(libTaggedJson.books[0]?.tags, ["backend", "wip"], "shelf shows the tags");

    // 12c. Re-scan the SAME path — tags must survive the auto-save.
    const rescan = await readSse(
      port,
      `/api/scan?path=${encodeURIComponent(projectDir)}&token=${token}`,
      token,
    );
    const rescanSaved = rescan.find((e) => e.type === "saved") as { book?: BookMeta };
    assert.deepEqual(rescanSaved?.book?.tags, ["backend", "wip"], "saved event keeps tags");
    const libAfterRescan = await http(port, "/api/library", { token });
    const libAfterRescanJson = JSON.parse(libAfterRescan.body) as { books: BookMeta[] };
    assert.equal(libAfterRescanJson.books.length, 1, "still one entry after re-scan");
    assert.deepEqual(
      libAfterRescanJson.books[0]?.tags,
      ["backend", "wip"],
      "tags persist across a re-scan",
    );

    // 12d. PUT to an unknown slug → 404.
    const putMissing = await http(port, "/api/library/no-such-book", {
      token,
      method: "PUT",
      body: JSON.stringify({ tags: ["x"] }),
    });
    assert.equal(putMissing.status, 404);

    // 12e. PUT with a bad body (no tags array) → 400.
    const putBadBody = await http(port, `/api/library/${savedSlug}`, {
      token,
      method: "PUT",
      body: JSON.stringify({ nope: true }),
    });
    assert.equal(putBadBody.status, 400);

    // 12f. PUT with non-JSON body → 400.
    const putBadJson = await http(port, `/api/library/${savedSlug}`, {
      token,
      method: "PUT",
      body: "{ not json",
    });
    assert.equal(putBadJson.status, 400);

    // 13. DELETE /api/library/<slug> → { deleted: true }, and the shelf empties.
    const del = await http(port, `/api/library/${savedSlug}`, { token, method: "DELETE" });
    assert.equal(del.status, 200);
    assert.deepEqual(JSON.parse(del.body), { deleted: true });

    const libAfter = await http(port, "/api/library", { token });
    const libAfterJson = JSON.parse(libAfter.body) as { books: unknown[] };
    assert.equal(libAfterJson.books.length, 0, "shelf is empty after delete");

    // 14. Library endpoints are token-gated like the rest of /api/*.
    const libNoToken = await http(port, "/api/library");
    assert.equal(libNoToken.status, 403);

    // 15. POST /api/pick-folder is token-gated (403 without the token). We do
    // NOT call it WITH the token here — that would pop a real OS dialog and block
    // the test. The per-platform command + parse logic is covered by
    // pickFolder.test.ts with a fake spawn (no dialog).
    const pickNoToken = await http(port, "/api/pick-folder", { method: "POST" });
    assert.equal(pickNoToken.status, 403, "pick-folder is gated without a token");

    // 15a. With a token, GET on /api/pick-folder is rejected (POST-only) — this
    // never reaches the dialog code, so it's safe to assert in-process.
    const pickWrongMethod = await http(port, "/api/pick-folder", { token });
    assert.equal(pickWrongMethod.status, 405, "pick-folder is POST-only");
  } finally {
    await running?.close();
    await rm(projectDir, { recursive: true, force: true });
    await rm(publicDir, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
});
