# Tome — Session Log & Project Book

A living handoff doc: where the build is, how to run it, what's next. Read this
**after** `CLAUDE.md` (the locked design) and alongside `docs/BACKLOG.md` (the
work-list). Last updated **2026-06-02**.

---

## ▶️ KICKOFF PROMPT — paste into a fresh session opened in `C:\Code\Personal\tome`

> You're continuing **Tome** — turn a codebase into a book-like explanation,
> narrated as a *business*, read in a bespoke viewer Tome owns. Read `CLAUDE.md`
> (locked design + hard rules), then this file, then `docs/BACKLOG.md`.
>
> **It runs.** The full loop works: `npm run serve` boots the local launcher and
> opens the browser → auth (your Claude subscription, auto-detected) → pick a
> theme → pick a folder (native OS dialog) → live scan → **Narrate this book**
> (Claude CLI, live cost+tokens) → read in a two-up reader (text + side panel).
> Narration quality is proven (real Opus, citations verified). 123 unit tests +
> a **headless-browser smoke gate** + **layout-measurement** scripts all green.
>
> **Before showing the user any UI change, ALWAYS run `npm run smoke` and (for
> layout) `node scripts/measure-twoup.mjs` — typecheck/tests do NOT catch runtime
> DOM bugs, and the user reads on an ultrawide (~3840px). Measure, don't eyeball.**
>
> **Next up (Tier B):** fill the **Nodes** card in the side panel (interactive
> dependency graph from `bundle.graph`), **⌘K search**, **tags UI** (server side
> already done). Then narration **parallel fan-out** (currently sequential).
> Nothing is pushed to the remote — push only on the user's explicit say-so.

---

## 1. What runs today (built across the 2026-06-01 session)

**Monorepo** (`packages/shared · engine · server · viewer` + `desktop` scaffold),
TypeScript/Node ESM, npm workspaces.

- **`@tome/shared`** — `.tome` bundle TS types + `validateBundle()` (twin of `scripts/validate-bundle.mjs`).
- **`@tome/engine`** — deterministic scan behind a **platform seam** (`FileSource`: `NodePlatform` + `BrowserPlatform` over the File System Access API; core is **node-free**, esbuild-verified). Walk (gitignore-aware) → languages → manifests (+reconstruct from imports) → import graph + metrics → entry-points/surfaces (campus) → emit schema-valid `.tome` bundle (+ `.tome.ndjson`). **Empty/trivial chapters are dropped** (0 source files / 0 LOC). **Narration core**: `ModelClient` (`ClaudeCliClient` default · `AnthropicApiClient` · `OpenAICompatibleClient`), ontology-grounded per-chapter prompt with an **untrusted-source/injection boundary**, **citation verification** (every cite rebuilt from real source; hallucinations dropped), 0-based chapter index. CLIs: `tome scan <path>`, `tome narrate <path> [--model][--chapters N][--provider]`.
- **`@tome/server`** — the **launcher** (cockpit pattern). Serves the viewer; `GET /api/auth` (detects `claude auth status`, subscription — no key); `POST /api/pick-folder` (**native OS folder dialog**, TopMost); `GET /api/browse` (server-side tree, the fallback); **SSE** `GET /api/scan` + `GET /api/narrate` (live progress, per-chapter, heartbeat, cost+tokens, `saved` event); persistent **library** `GET/PUT/DELETE /api/library[/<slug>]` (shelf under `~/.tome/library/`, **tags**). Hardened: 127.0.0.1 only, Host allowlist, **per-session token** on every `/api/*`, `no-store`. `tome serve [--port][--no-open]`.
- **`@tome/viewer`** — the launcher loop + bespoke reader. Single left **rail** (Library shelf → contextual **Narrate** control → Contents/TOC). **Two-up reader**: readable text (left, ~66rem) + a **side panel** (right, fills the pane) holding the **floor-plan**, an **"In this chapter" outline**, and a **stubbed "Nodes"** card. **4 codex themes** (CLI/Retro default · Midnight · Neon · Minimal — token system, export/import). Altitude slider, citation hover, live scan/narrate progress, native folder pick + manual fallback, onboarding overlay. esbuild-bundled (engine browser entry inlined; **no `node:` leak**).
- **`packages/desktop`** — Tauri v2 scaffold (wraps the viewer; native binary **deferred**, needs Rust).

**Gates / harness:** `scripts/smoke-launcher.mjs` (Playwright headless Chromium — boots the launcher, fails on any uncaught page error), `scripts/measure-reading.mjs` + `scripts/measure-twoup.mjs` (Playwright layout measurement), `scripts/serve-viewer.mjs` (zero-dep static serve), `scripts/validate-bundle.mjs`.

## 2. How to run + gate

```
npm install              # once (typescript, esbuild, playwright + @types/node)
npm run build            # tsc -b (shared + engine + server)
npm --prefix packages/viewer run build   # tsc --noEmit + esbuild → public/app/main.js
npm test                 # node --test → 123 tests
npm run smoke            # headless-browser boot check (must PASS, errors [])
npm run serve            # boot launcher + open browser  (or: node packages/server/dist/cli.js)
node scripts/measure-twoup.mjs 8192      # confirm the reader fills at 3840px
```

A live launcher was last running on **http://127.0.0.1:8084/** (stray reboot servers on 808x may linger — kill or use a fresh port).

## 3. Where we are in the backlog (`docs/BACKLOG.md`)

**Done:** E0 foundation · E1 structural scan (E1.12 tree-sitter still deferred; heuristic parser behind the `ImportParser` seam) · **E2′ narration** (sequential, Claude-CLI default, citation-verified) · E4 viewer core · E8 platform seam · E9 web folder-picker · **E16 launcher** (server + SSE) · E11 library + **tags (server)** · E12 themes (4 + export/import) · empty-chapter drop · the two-up reader.

**Next (Tier B — task #20):**
1. **Nodes** — render `bundle.graph` (nodes+edges, already produced) as an interactive dependency graph into the side-panel **Nodes** stub; node → chapter.
2. **⌘K Search** — client-side index over chapters/blocks/glossary + library titles.
3. **Tags UI** — tag + filter the shelf (server `PUT /api/library/<slug>` is built).

**Then:** narration **parallel fan-out** (E2′ — currently one `claude -p` at a time; ~26k cached-token overhead/call); the **board-review gaps** (E13 pre-flight cost gate · E15 incremental regen + cache · E-SEC prompt-injection/secret-redaction/SSRF · E-LEG privacy disclosure + snippet copyright) — several are **release gates**; E10 GitHub-URL intake; E6.2 Tauri native binary; E12 custom-theme editor; E0.5 a measurable v1 Definition of Done.

## 4. Locked product decisions (recent)

- **The user never types a command** to *use* a finished book — `tome serve` is the dev/launch step; the desktop app will make it zero-command. (`CLAUDE.md` hard rule.)
- **Library, not one-shot** — a persistent shelf of many books you cycle between, unlike Obsidian vaults. (memory: `library-many-books-goal`.)
- **Native OS folder dialog** is the primary picker (felt "alien" as a tree); tree is the fallback; always a manual escape hatch so the user is never stuck.
- **Narrate lives in the rail** under the active book (contextual), not in Settings.
- **Two-up reader** fills wide monitors: readable text + a useful side panel — not a stretched-prose column.
- Design references the user authored live: `docs/design/codex-reference.html`, `docs/design/tome-redesigned.html`.

## 5. Process learnings (do not regress)

- **Typecheck + unit tests + build do NOT catch browser-runtime bugs.** Several "simple" regressions reached the user because the gate never loaded the page. **Run `npm run smoke` before showing any UI change.**
- **Measure layout at the user's ~3840px width** (`measure-twoup.mjs`) — do not eyeball; a fixed rem measure can't fill an ultrawide, which is why the side panel exists.
- Theme `--measure` is set **inline by `themes.ts`** (overrides CSS) — change it there, not just `styles.css`.
- Repeated class-of-bug: `display:grid/flex` on a `[hidden]`-toggled element overrides `[hidden]{display:none}` → guard with `.x[hidden]{display:none}`. And `insertBefore(a, ref)` throws if `ref` isn't yet a child.

## 6. Git / repo

- All session work was **committed to `main`** (the repo had only the scaffold commit before). **Not pushed** — remote `origin → NovemberFalls/tome` (PRIVATE) is untouched; push only on Len's explicit OK.
- Gitignored (not committed): `node_modules/`, all `dist/`, `output/`, `.reaper/`, `packages/viewer/public/app/`, generated `*.tome` demo bundles, `CONTINUATION_PROMPT.md`.
