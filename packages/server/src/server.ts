/**
 * Tome launcher server — the "cockpit" backend.
 *
 * A tiny zero-dep Node `http` server that runs Tome's heavy work SERVER-SIDE so
 * the browser stays a thin UI:
 *
 *   - serves the bespoke viewer (`packages/viewer/public`),
 *   - runs the deterministic scan with LIVE progress over SSE,
 *   - narrates in-product via the local `claude` CLI (the user's subscription),
 *     streaming per-chapter progress, and
 *   - detects whether `claude` is installed + logged in.
 *
 * Security (E-SEC4) is baked in, not bolted on: it binds to 127.0.0.1 only,
 * enforces a Host-header allowlist, and gates every `/api/*` route behind a
 * per-session token injected into the served HTML. See `security.ts`.
 *
 * The engine does the real work; this file is glue + transport. It depends only
 * on `@tome/engine`'s PUBLIC API (`scan`, `ClaudeCliClient`) and Node built-ins.
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, normalize, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { scan, ClaudeCliClient, AnthropicApiClient } from "@tome/engine";
import type {
  ScanProgress,
  NarrateProgress,
  NarratorOptions,
  TomeBundle,
  ModelClient,
} from "@tome/engine";

import {
  mintSessionToken,
  tokenMatches,
  hostAllowed,
  extractToken,
} from "./security.js";
import { browse, realBrowseDeps } from "./browse.js";
import { pickFolder } from "./pickFolder.js";
import {
  detectClaude,
  launchLogin,
  realSpawn,
  type AuthStatus,
  type SpawnFn,
} from "./auth.js";
import { SseStream } from "./sse.js";
import {
  saveBook,
  listBooks,
  loadBook,
  deleteBook,
  setTags,
  type BookMeta,
  type LibraryDeps,
} from "./library.js";

export interface ServerOptions {
  /** Port to bind (the launcher picks a free one before calling). */
  port: number;
  /** Pre-minted session token (one is generated if omitted). */
  token?: string;
  /** Absolute path to the viewer's static `public` dir (auto-located if omitted). */
  publicDir?: string;
  /** Injected process runner for auth detection (tests pass a fake). */
  spawnFn?: SpawnFn;
  /** Build the narration ModelClient (tests inject a mock; default = ClaudeCliClient). */
  makeNarrationClient?: () => { complete: ClaudeCliClient["complete"] };
  /**
   * Base data dir for the persistent library (the "shelf"). Books live under
   * `<dataDir>/library/<slug>/`. Defaults to `$TOME_DATA_DIR` or `~/.tome`.
   * Tests + the smoke test inject a temp dir to isolate state + spend nothing.
   */
  dataDir?: string;
}

export interface RunningServer {
  server: Server;
  url: string;
  token: string;
  port: number;
  close: () => Promise<void>;
}

/** How long an `/api/auth` result is trusted before re-detecting. */
const AUTH_CACHE_MS = 10_000;
/** Heartbeat cadence while a chapter model call is in flight. */
const HEARTBEAT_MS = 10_000;

/**
 * Create (but do not yet listen on) the launcher server. Returns the bare
 * `http.Server`; call `.listen()` yourself, or use `startServer` which binds to
 * 127.0.0.1 and resolves with the URL + token.
 */
export function createTomeServer(opts: ServerOptions): {
  server: Server;
  token: string;
  publicDir: string;
} {
  const token = opts.token ?? mintSessionToken();
  const publicDir = opts.publicDir ?? locatePublicDir();
  const spawnFn = opts.spawnFn ?? realSpawn;
  const makeClient = opts.makeNarrationClient ?? (() => new ClaudeCliClient());
  // Library deps: omit `baseDir` to fall through to the env/home default.
  const library: LibraryDeps = opts.dataDir ? { baseDir: opts.dataDir } : {};

  // Briefly cache the auth result so rapid re-polls don't spawn a CLI each time.
  let authCache: { at: number; value: AuthStatus } | null = null;

  const server = createServer((req, res) => {
    // Read the ACTUAL bound port at request time — `opts.port` may be 0
    // (ephemeral) until the OS assigns one, and the Host allowlist matches on
    // the real port. Fall back to the requested port before `listen` resolves.
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : opts.port;

    handle(req, res, {
      token,
      port: boundPort,
      publicDir,
      spawnFn,
      makeClient,
      library,
      getAuth: async (force: boolean): Promise<AuthStatus> => {
        const now = Date.now();
        if (!force && authCache && now - authCache.at < AUTH_CACHE_MS) {
          return authCache.value;
        }
        const value = await detectClaude(spawnFn, { probe: false });
        authCache = { at: now, value };
        return value;
      },
      invalidateAuth: () => {
        authCache = null;
      },
    }).catch((err) => {
      // Last-ditch: never leak a stack to the client; log to stderr.
      process.stderr.write(`[tome-server] unhandled: ${String(err)}\n`);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "internal error" }));
      } else {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    });
  });

  return { server, token, publicDir };
}

/**
 * Start the launcher: bind to 127.0.0.1 only (never 0.0.0.0) and resolve with
 * the URL + token once listening. Rejects on a bind error (e.g. port in use).
 */
export function startServer(opts: ServerOptions): Promise<RunningServer> {
  const { server, token } = createTomeServer(opts);
  return new Promise((resolveStart, rejectStart) => {
    server.once("error", rejectStart);
    // 127.0.0.1 ONLY — loopback. Binding 0.0.0.0 would expose the cockpit on the
    // LAN, which the security model forbids.
    server.listen(opts.port, "127.0.0.1", () => {
      server.removeListener("error", rejectStart);
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : opts.port;
      const url = `http://127.0.0.1:${port}/`;
      resolveStart({
        server,
        url,
        token,
        port,
        close: () =>
          new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

// ── Request handling ─────────────────────────────────────────────────────────

interface HandlerCtx {
  token: string;
  port: number;
  publicDir: string;
  spawnFn: SpawnFn;
  makeClient: () => { complete: ClaudeCliClient["complete"] };
  /** Where the persistent library lives (injectable for tests). */
  library: LibraryDeps;
  getAuth: (force: boolean) => Promise<AuthStatus>;
  invalidateAuth: () => void;
}

async function handle(req: IncomingMessage, res: ServerResponse, ctx: HandlerCtx): Promise<void> {
  // E-SEC4 layer 1: Host allowlist (defeats DNS-rebinding). Applies to EVERY
  // request, including static — a rebinding page must not even read our HTML.
  if (!hostAllowed(req.headers.host, ctx.port)) {
    return sendJson(res, 403, { error: "forbidden host" });
  }

  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname;
  const method = req.method ?? "GET";

  // API routes are token-gated (E-SEC4 layer 2).
  if (path.startsWith("/api/")) {
    const presented = extractToken(req.headers["x-tome-token"], url.searchParams.get("token"));
    if (!tokenMatches(ctx.token, presented)) {
      return sendJson(res, 403, { error: "invalid or missing session token" });
    }
    return handleApi(req, res, ctx, path, method, url);
  }

  // Everything else is static (the viewer). GET/HEAD only.
  if (method !== "GET" && method !== "HEAD") {
    return sendJson(res, 405, { error: "method not allowed" });
  }
  return serveStatic(req, res, ctx, path);
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HandlerCtx,
  path: string,
  method: string,
  url: URL,
): Promise<void> {
  // Library routes are prefix-based (the slug is in the path), so they are
  // matched before the exact-path switch below.
  if (path === "/api/library") {
    if (method !== "GET") return sendJson(res, 405, { error: "use GET" });
    const books = await listBooks(ctx.library);
    return sendJson(res, 200, { books });
  }
  if (path.startsWith("/api/library/")) {
    return handleLibraryBook(req, res, ctx, path, method);
  }

  switch (path) {
    case "/api/health":
      return sendJson(res, 200, { ok: true });

    case "/api/session":
      // Lets the client confirm its token and learn server facts.
      return sendJson(res, 200, { ok: true });

    case "/api/auth": {
      const force = url.searchParams.get("force") === "1";
      const status = await ctx.getAuth(force);
      return sendJson(res, 200, status);
    }

    case "/api/auth/login": {
      if (method !== "POST") return sendJson(res, 405, { error: "use POST" });
      const result = launchLogin();
      ctx.invalidateAuth(); // next /api/auth re-detects
      return sendJson(res, 200, result);
    }

    case "/api/browse": {
      const result = await browse(url.searchParams.get("path") ?? "", realBrowseDeps);
      return sendJson(res, 200, result);
    }

    case "/api/pick-folder": {
      // Pop the NATIVE OS folder dialog (the custom tree picker in /api/browse
      // stays as the fallback). The body is ignored — a POST with no params.
      // The dialog runs in the user's session; this request blocks until they
      // choose or cancel (up to the picker's generous timeout). Never throws.
      if (method !== "POST") return sendJson(res, 405, { error: "use POST" });
      const result = await pickFolder();
      return sendJson(res, 200, result);
    }

    case "/api/scan":
      return handleScan(req, res, ctx, url);

    case "/api/narrate":
      return handleNarrate(req, res, ctx, url);

    default:
      return sendJson(res, 404, { error: "no such endpoint" });
  }
}

// ── /api/library/<slug> — GET the bundle · PUT tags · DELETE the shelf entry ──

/** Max bytes we will read from a library PUT body — tags are tiny. */
const MAX_LIBRARY_BODY_BYTES = 64 * 1024;

/**
 * Handle `GET /api/library/<slug>` (returns the full bundle, or 404),
 * `PUT /api/library/<slug>` (replaces the book's tags from `{ tags: string[] }`
 * → the updated BookMeta, 404 if missing, 400 on a bad body), and
 * `DELETE /api/library/<slug>` (removes the shelf entry → `{ deleted }`).
 *
 * The slug is whatever follows `/api/library/`. `loadBook`/`setTags`/`deleteBook`
 * re-validate it as a single safe path segment, so a crafted `..`/`a/b` slug is
 * rejected there (404 / null / `{ deleted: false }`) and never touches disk
 * outside the library dir.
 */
async function handleLibraryBook(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HandlerCtx,
  path: string,
  method: string,
): Promise<void> {
  // Strip the prefix, drop any trailing slash, and decode percent-encoding.
  const raw = path.slice("/api/library/".length).replace(/\/+$/, "");
  let slug: string;
  try {
    slug = decodeURIComponent(raw);
  } catch {
    slug = raw;
  }

  if (method === "GET") {
    const bundle = await loadBook(slug, ctx.library);
    if (!bundle) return sendJson(res, 404, { error: "no such book" });
    return sendJson(res, 200, bundle);
  }
  if (method === "PUT") {
    // Read the body safely: cap size, parse JSON, require a `tags` array.
    let body: unknown;
    try {
      body = await readJsonBody(req, MAX_LIBRARY_BODY_BYTES);
    } catch (err) {
      return sendJson(res, 400, { error: errMsg(err) });
    }
    const tags = (body as { tags?: unknown } | null)?.tags;
    if (!body || typeof body !== "object" || !Array.isArray(tags)) {
      return sendJson(res, 400, { error: "body must be { tags: string[] }" });
    }
    // setTags validates the slug + existence and sanitizes the tags itself.
    const meta = await setTags(slug, tags as string[], ctx.library);
    if (!meta) return sendJson(res, 404, { error: "no such book" });
    return sendJson(res, 200, meta);
  }
  if (method === "DELETE") {
    const deleted = await deleteBook(slug, ctx.library);
    return sendJson(res, 200, { deleted });
  }
  return sendJson(res, 405, { error: "use GET, PUT, or DELETE" });
}

/**
 * Read a request body and parse it as JSON, with a hard byte cap so a hostile
 * (or buggy) client can't make us buffer unbounded memory. Rejects with a
 * descriptive Error on overflow, invalid JSON, or a stream error — callers map
 * that to a 400. An empty body parses as an error ("empty body").
 */
function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;
    const fail = (msg: string): void => {
      if (aborted) return;
      aborted = true;
      req.destroy();
      rejectBody(new Error(msg));
    };
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail("request body too large");
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return rejectBody(new Error("empty body"));
      try {
        resolveBody(JSON.parse(text));
      } catch {
        rejectBody(new Error("invalid JSON body"));
      }
    });
    req.on("error", () => fail("request stream error"));
  });
}

// ── /api/scan — SSE: scan_progress* → scanned → saved → done ─────────────────

async function handleScan(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HandlerCtx,
  url: URL,
): Promise<void> {
  const path = (url.searchParams.get("path") ?? "").trim();
  if (!path) {
    return sendJson(res, 400, { error: "missing ?path=<abs>" });
  }
  const abs = resolve(path);

  const sse = new SseStream(res, req);
  try {
    const bundle = await scan(abs, {
      onProgress: (ev: ScanProgress) => {
        sse.send({
          type: "scan_progress",
          phase: ev.phase,
          filesSeen: ev.filesSeen,
          currentPath: ev.currentPath,
        });
      },
    });
    sse.send({ type: "scanned", bundle });
    // Persist onto the shelf, then tell the client to refresh + highlight it.
    // A save failure must NOT break the stream — emit `save_error` and proceed.
    await autoSave(sse, ctx, bundle, abs);
    sse.send({ type: "done" });
  } catch (err) {
    sse.send({ type: "error", scope: "scan", message: errMsg(err) });
  } finally {
    sse.end();
  }
}

/**
 * Persist a finished bundle onto the library shelf and emit a `saved` event
 * (carrying the BookMeta) so the front-end can refresh its shelf and highlight
 * the new/updated book. Keyed by absolute `sourcePath` so scan→narrate of the
 * same folder updates ONE entry.
 *
 * Wrapped so a save failure degrades to a `save_error` event — the caller still
 * sends `done`. This never throws.
 */
async function autoSave(
  sse: SseStream,
  ctx: HandlerCtx,
  bundle: TomeBundle,
  sourcePath: string,
): Promise<void> {
  try {
    const book: BookMeta = await saveBook(bundle, { sourcePath: resolve(sourcePath) }, ctx.library);
    sse.send({ type: "saved", book });
  } catch (err) {
    sse.send({ type: "save_error", message: errMsg(err) });
  }
}

// ── /api/narrate — SSE: scan_progress* → chapter_*/progress/heartbeat → narrated → saved → done ──

async function handleNarrate(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HandlerCtx,
  url: URL,
): Promise<void> {
  const path = (url.searchParams.get("path") ?? "").trim();
  if (!path) return sendJson(res, 400, { error: "missing ?path=<abs>" });
  const model = (url.searchParams.get("model") ?? "opus").trim() || "opus";
  const provider = (url.searchParams.get("provider") ?? "claude-cli").trim() || "claude-cli";
  const apiKey = url.searchParams.get("key")?.trim() || undefined;
  const chaptersRaw = url.searchParams.get("chapters");
  const maxChapters =
    chaptersRaw && /^\d+$/.test(chaptersRaw) ? Number.parseInt(chaptersRaw, 10) : undefined;

  const sse = new SseStream(res, req);

  // Resolve the model backend. Two auth paths:
  //  - BYOK (provider=anthropic + key): call the Anthropic API directly — the key
  //    IS the auth, so no CLI gate.
  //  - default (claude-cli): the user's subscription via the local CLI; short-
  //    circuit FIRST if it isn't installed/logged-in so the UI shows a
  //    Connect-Claude step without spending a scan.
  let client: ModelClient;
  let providerStamp: "claude-cli" | "anthropic";
  if (provider === "anthropic") {
    if (!apiKey) {
      sse.send({
        type: "error",
        scope: "auth",
        message: "No API key provided for the Anthropic (BYOK) provider.",
      });
      sse.send({ type: "done" });
      return sse.end();
    }
    client = new AnthropicApiClient({ apiKey });
    providerStamp = "anthropic";
  } else {
    const auth = await ctx.getAuth(false);
    if (!auth.installed || !auth.authed) {
      sse.send({
        type: "error",
        scope: "auth",
        message: auth.installed
          ? "Claude is installed but not logged in. Connect Claude to narrate."
          : "The Claude CLI is not installed. Install it and connect to narrate.",
        auth,
      });
      sse.send({ type: "done" });
      return sse.end();
    }
    client = ctx.makeClient();
    providerStamp = "claude-cli";
  }

  // Per-run accounting for the periodic `progress` event.
  let chaptersDone = 0;
  let chaptersTotal = 0;
  let tokensUsed = 0;
  let costUsd = 0;

  // Heartbeat: while a (slow) chapter call is in flight, emit `heartbeat` every
  // HEARTBEAT_MS so the UI can show "still working" instead of looking frozen.
  let activeChapter: string | null = null;
  let chapterStartedAt = 0;
  const heartbeat = setInterval(() => {
    if (sse.isClosed) return;
    if (activeChapter) {
      sse.send({
        type: "heartbeat",
        chapterId: activeChapter,
        elapsedMs: Date.now() - chapterStartedAt,
      });
    } else {
      sse.comment("ping");
    }
  }, HEARTBEAT_MS);

  const narrator: NarratorOptions = {
    client,
    model,
    provider: providerStamp,
    maxChapters,
    onProgress: (ev: NarrateProgress) => {
      if (ev.type === "chapter_start") {
        activeChapter = ev.chapterId;
        chapterStartedAt = Date.now();
        chaptersTotal = ev.total;
        sse.send({
          type: "chapter_start",
          chapterId: ev.chapterId,
          businessTitle: ev.businessTitle,
          index: ev.index,
          total: ev.total,
        });
      } else if (ev.type === "chapter_done") {
        activeChapter = null;
        chaptersDone++;
        tokensUsed += (ev.usage?.inputTokens ?? 0) + (ev.usage?.outputTokens ?? 0);
        costUsd += ev.usage?.costUsd ?? 0;
        sse.send({
          type: "chapter_done",
          chapterId: ev.chapterId,
          blocks: ev.blocks,
          citations: ev.citations,
          droppedCitations: ev.droppedCitations,
          downgradedWhys: ev.downgradedWhys,
          usage: ev.usage,
        });
        sse.send({ type: "progress", chaptersDone, chaptersTotal, tokensUsed, costUsd });
      } else if (ev.type === "chapter_error") {
        activeChapter = null;
        sse.send({ type: "chapter_error", chapterId: ev.chapterId, message: ev.message });
        sse.send({ type: "progress", chaptersDone, chaptersTotal, tokensUsed, costUsd });
      }
    },
  };

  const abs = resolve(path);
  try {
    const bundle: TomeBundle = await scan(abs, {
      narrator,
      onProgress: (ev: ScanProgress) => {
        sse.send({
          type: "scan_progress",
          phase: ev.phase,
          filesSeen: ev.filesSeen,
          currentPath: ev.currentPath,
        });
      },
    });
    sse.send({ type: "narrated", bundle });
    // Persist the narrated book (updates the same shelf entry the scan created).
    await autoSave(sse, ctx, bundle, abs);
    sse.send({ type: "done" });
  } catch (err) {
    sse.send({ type: "error", scope: "narrate", message: errMsg(err) });
    sse.send({ type: "done" });
  } finally {
    clearInterval(heartbeat);
    sse.end();
  }
}

// ── Static serving (the viewer) ──────────────────────────────────────────────

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

/**
 * Serve a file from the viewer's `public` dir. The session token is injected
 * into `index.html` (the client reads it from a `<meta>` tag) so a same-origin
 * page gets the token while a cross-origin page cannot. Path traversal is
 * blocked by normalizing and confirming the resolved path stays under publicDir.
 */
async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HandlerCtx,
  pathname: string,
): Promise<void> {
  // Map "/" → index.html; decode and normalize to defeat ../ traversal.
  let rel = decodeURIComponent(pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  // normalize collapses .. ; strip any leading separators so join stays rooted.
  const safeRel = normalize(rel).replace(/^([/\\])+/, "");
  const abs = resolve(join(ctx.publicDir, safeRel));

  // Containment check — the resolved path MUST stay within publicDir.
  const root = resolve(ctx.publicDir);
  if (abs !== root && !abs.startsWith(root + sepFor(root))) {
    return sendJson(res, 403, { error: "forbidden path" });
  }

  let info;
  try {
    info = await stat(abs);
  } catch {
    return sendJson(res, 404, { error: "not found" });
  }
  if (info.isDirectory()) {
    return serveStatic(req, res, ctx, join(pathname, "index.html").replace(/\\/g, "/"));
  }

  const ext = extname(abs).toLowerCase();
  const mime = MIME[ext] ?? "application/octet-stream";

  // index.html gets the session token injected for the same-origin client.
  if (abs === resolve(join(ctx.publicDir, "index.html"))) {
    let html = await readFile(abs, "utf8");
    html = injectToken(html, ctx.token);
    res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : html);
    return;
  }

  const body = await readFile(abs);
  // no-store on every asset too — the bundled app/main.js changes on every build,
  // and a cached copy is exactly the "it's still not updated" bug.
  res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
  res.end(req.method === "HEAD" ? undefined : body);
}

/**
 * Inject the per-session token into the served HTML so the same-origin client
 * can read it (and a cross-origin page cannot). We add a `<meta>` tag the front
 * end reads; if a placeholder already exists we replace it, else we insert into
 * `<head>`.
 */
export function injectToken(html: string, token: string): string {
  const meta = `<meta name="tome-session-token" content="${token}" />`;
  if (html.includes('name="tome-session-token"')) {
    return html.replace(
      /<meta name="tome-session-token" content="[^"]*" \/>/,
      meta,
    );
  }
  if (html.includes("</head>")) {
    return html.replace("</head>", `  ${meta}\n  </head>`);
  }
  return `${meta}\n${html}`;
}

// ── Small helpers ────────────────────────────────────────────────────────────

function sepFor(root: string): string {
  return root.includes("\\") ? "\\" : "/";
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Locate the viewer's `public` dir relative to this compiled file
 * (`packages/server/dist/server.js` → `packages/viewer/public`). Falls back to a
 * cwd-relative guess for unusual layouts.
 */
function locatePublicDir(): string {
  const here = fileURLToPath(new URL(".", import.meta.url)); // .../packages/server/dist/
  const fromDist = resolve(here, "..", "..", "viewer", "public");
  return fromDist;
}
