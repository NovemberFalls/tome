# Tome — Backlog

The actionable backlog, derived from [`ROADMAP.md`](ROADMAP.md) and the locked
design. The roadmap is the *narrative* of where we're going; this is the
*work-list* we burn down. Stories are sized to be picked up by one specialist in
one pass.

**Legend** — Status: ⬜ todo · 🟦 in progress · ✅ done · ⛔ deferred (intentionally not now).
Each story: `ID — title` · **AC** acceptance criteria · **Dep** dependencies.

> Governing law (never violate): _inference is the only clock_ · _one analogy: business_ ·
> _never fabricate a why / citation / commit_ · _local-first, BYO-token_.

---

## Epic E0 — Foundation (monorepo + contract)

| ID | Story | Status | AC | Dep |
|----|-------|--------|----|-----|
| E0.1 | npm-workspaces monorepo (`packages/shared·engine·viewer`), `tsconfig.base`, project refs | ✅ | `tsc -b` builds clean; `node:test` runs | — |
| E0.2 | `@tome/shared`: TS types mirroring `tome-bundle.schema.json` | ✅ | every schema definition has a type; engine+viewer import them | E0.1 |
| E0.3 | `@tome/shared`: programmatic `validateBundle()` (typed twin of `validate-bundle.mjs`) | ✅ | same referential checks; returns `{ok, errors}` | E0.2 |
| E0.4 | Toolchain: `typescript` + `@types/node`; root scripts (`build`/`test`/`scan`/`validate`) | ✅ | scripts run on a clean checkout after `npm i` | E0.1 |

## Epic E1 — Engine: structural scan (deterministic, no LLM)

| ID | Story | Status | AC | Dep |
|----|-------|--------|----|-----|
| E1.1 | Repo intake: `.gitignore`-aware walk; hard-skip `node_modules/target/build/dist/.git` + vendored | ✅ | walking this repo skips its own ignored dirs; returns file list + sizes | E0 |
| E1.2 | Language detection by extension/filename; per-language LOC + token estimate | ✅ | reports primary + all languages for a mixed repo | E1.1 |
| E1.3 | Manifest detection + parse (`package.json` first; structure for pyproject/cargo) | ✅ | reads real deps from a `package.json` | E1.1 |
| E1.4 | **Manifest reconstruction** from imports when none exists; `evidence` + `confidence` | ✅ | a folder with imports but no manifest yields a reconstructed `Manifest{existed:false}` | E1.5 |
| E1.5 | Import extraction (heuristic, with a `Parser` seam for tree-sitter) → dep edges | ✅ | resolves relative + bare imports for JS/TS; bare → package name | E1.1 |
| E1.6 | Dependency graph + metrics (`loc`, `fanIn`, `fanOut`) | ✅ | graph nodes/edges for this repo; metrics non-zero | E1.5 |
| E1.7 | Entry-point + **surface (branch)** detection (bin, main, server bootstrap, framework) | ✅ | detects ≥1 surface; multi-entry repo → multiple surfaces | E1.5 |
| E1.8 | Deterministic floor-plan `map` emission (business + seeded positions) | ✅ | a valid `maps[]` whose nodes/edges pass referential checks | E1.7 |
| E1.9 | Bundle assembler → schema-valid `.tome` (chapters = `pending` stubs from subsystems) | ✅ | output passes `validateBundle()` **and** `validate-bundle.mjs` | E1.2–E1.8 |
| E1.10 | NDJSON stream emitter (`.tome.ndjson`); snapshot = fold of events | ✅ | stream folds to the same bundle | E1.9 |
| E1.11 | CLI: `tome scan <path> [--out] [--ndjson]` | ✅ | `tome scan .` writes a valid bundle | E1.9 |
| E1.12 | Tree-sitter WASM parser behind the `Parser` seam (replaces heuristic extractor) | ⛔ next | symbol-level accuracy on JS/TS/PY/Rust | E1.5 |
| E1.13 | GitHub URL intake (clone to temp, scan, clean up) | ⛔ next | `tome scan <github-url>` works | E1.1 |

## Epic E2 — Engine: narration (LLM)

| ID | Story | Status | AC | Dep |
|----|-------|--------|----|-----|
| E2.1 | Model abstraction (Anthropic default; OpenAI-compatible local endpoint); quality-tier stamp | ⛔ | swap provider via config; tier stamped in bundle | E1.9 |
| E2.2 | Flow-trace → chapter partition in dependency order | ⛔ | chapters ordered by dep flow from each entry point | E1.6 |
| E2.3 | Per-chapter narration grounded in the Business Ontology; 3 altitudes as additive blocks | ⛔ | blocks carry `level`; exec=through-line, deep=line-by-line | E2.1 |
| E2.4 | `file:line` citations with capped source slices | ⛔ | every claim cites; snippet embedded | E2.3 |
| E2.5 | **Why** from inline comments → git history → `unknown`; provenance-stamped | ⛔ | every `why` callout has provenance; unknown is allowed | E2.3 |
| E2.6 | Parallel fan-out + streaming to viewer; content-hash + git-diff caching | ⛔ | chapters stream as they finish; unchanged ones cached | E2.3 |

## Epic E3 — Engine: synthesis & output

| ID | Story | Status | AC | Dep |
|----|-------|--------|----|-----|
| E3.1 | MOC/cover, glossary, `[[wikilink]]` cross-linking, system outline tree | ⛔ | cover + glossary + outline populated | E2 |
| E3.2 | Emit **Markdown vault** (Obsidian-compatible) alongside the bundle | ✅ | `tome scan/narrate --md <dir>` writes one `.md` per chapter (Mermaid, callouts, `file:line` footnotes, `[[wikilinks]]`); opens in Obsidian | E1.9 |
| E3.3 | **Natural tagging system** — synthesis derives content tags per chapter (subsystem, role, business-ontology term); emitted as Obsidian YAML frontmatter (`tags: […]`) + inline `#tags`. Distinct from E11.2 (manual shelf tags). | ⛔ requested | each chapter `.md` carries frontmatter `tags:` + inline `#tags`; opens taggable in Obsidian | E3.2 |

## Epic E4 — Viewer: core (one viewer, two shells)

| ID | Story | Status | AC | Dep |
|----|-------|--------|----|-----|
| E4.1 | Bundle loader + book chrome (cover, chapter nav, typography/theme) | ✅ | loads a `.tome`, renders chapters in order | E0.2 |
| E4.2 | Block renderers (heading/prose/mermaid/callout/code/table) | ✅ | every block type renders; inline `tome:cite` markers become chips | E4.1 |
| E4.3 | **Live altitude slider** (filter blocks by `level`, instant) | ✅ | sliding exec↔deep shows/hides blocks with no reflow flicker | E4.2 |
| E4.4 | **Inline code on citation hover** (snippet from `citations`) | ✅ | hovering a chip shows the real source slice | E4.2 |
| E4.5 | **Interactive floor-plan home** (render `maps`; click node → chapter) | ✅ | business map renders; nodes link to chapters | E4.1 |
| E4.6 | Self-contained / embeddable bundle; `tome serve` | 🟦 | single static dir opens with no server; serve helper | E4.1 |
| E4.7 | **Live-streaming generation** (subscribe to `.tome.ndjson`, blocks pop in) | ⛔ next | map renders first, chapters appear as they land | E1.10 |

## Epic E5 — Viewer: fast-follow (heavier)

| ID | Story | Status | Dep |
|----|-------|--------|-----|
| E5.1 | Highlights + notes (local persistence + export, anchored to block ids) | ⛔ | E4.2 |
| E5.2 | Relationship graph (Obsidian-style) from `graph` | ⛔ | E4.1 |
| E5.3 | Massive dependency-structure view (WebGL/GPU force-graph) | ⛔ | E5.2 |
| E5.4 | System-outline panel (collapsible, from `outline`) | ⛔ | E4.1 |

## Epic E6 — Desktop (Tauri shell)

| ID | Story | Status | Dep |
|----|-------|--------|-----|
| E6.1 | Tauri scaffold wrapping the viewer bundle (config + structure) | ✅ | E4.1 |
| E6.2 | Native binary build + offline annotation sidecar file | ⛔ (needs Rust toolchain) | E6.1 |

## Epic E7 — Quality & release

| ID | Story | Status | Dep |
|----|-------|--------|-----|
| E7.1 | Deterministic gate: `tsc -b` + `node --test` + scan-self + validate | ✅ | E1, E4 |
| E7.2 | Hygiene sweep (no dead code / unused exports) | ✅ | E7.1 |
| E7.3 | Regression + negative tests (engine, validator) | ✅ | E7.1 |
| E7.4 | Embed docs + share flow; dogfood across the fleet | ⛔ | E4.6 |
| E7.5 | Public release (`gh repo edit --visibility public`) — **needs human go** | ⛔ | all |

---

## This run's cut (2026-06-01)

**Built:** E0 (all) · E1.1–E1.11 · E4.1–E4.5 (E4.6 partial) · E6.1 · E7.1–E7.3.
This is the **deterministic spine end-to-end**: `tome scan <path>` → a real,
schema-valid `.tome` bundle, rendered in the bespoke viewer (altitude slider,
citation hover, floor-plan home).

**Deferred on purpose (honest unknowns, not gaps):**
- **E2 narration** — needs a model key and spends tokens per run; chapters ship
  as `status:"pending"` stubs built from real subsystems. No invented prose.
- **E1.12 tree-sitter** — heuristic import extraction ships first behind a
  `Parser` seam; tree-sitter slots in without changing the contract.
- **E5** fast-follow viewer features · **E6.2** native Tauri binary (Rust) ·
  **E3.2** Markdown vault emission · **E1.13** GitHub-URL intake.

The cut follows the roadmap's own guidance: _validate the output before the
engine_, and _deterministic-first — anything the structural pass can establish,
the model shouldn't pay to rediscover._

---

## Epic E8 — Platform seam (run on Node AND in the browser)

The product rule (locked, see CLAUDE.md): **the user never types a command —
pick one folder → read the book.** That requires the engine to run wherever the
user picks the folder. The seam makes the engine core platform-agnostic.

| ID | Story | Status | AC |
|----|-------|--------|----|
| E8.1 | `FileSource`/`Platform` contract; collapse reads into a read-once file map | ✅ | core passes are pure (no fs) |
| E8.2 | `NodeFileSource` (node:fs + git) — `node:*` confined to `platform/node.ts` + `cli.ts` | ✅ | CLI path byte-equivalent |
| E8.3 | `BrowserFileSource` over File System Access API; `git()` → null (honest) | ✅ | mock-handle tests + gold full-scan |
| E8.4 | `@tome/engine` `exports`: `.`(node) + `./browser`(`scanDirectory(handle)`) | ✅ | esbuild `--platform=browser` clean |
| E8.5 | Parity proof: in-memory + mock-FSA sources yield valid bundles headlessly | ✅ | 44 tests incl. all-or-nothing readdir |

## Epic E9 — Web folder-picker (the zero-command front door)

| ID | Story | Status | AC |
|----|-------|--------|----|
| E9.1 | "Choose a folder" → `showDirectoryPicker()` → in-browser `scanDirectory` → render | ✅ | one click, no server/key/command |
| E9.2 | esbuild bundle (inlines engine; fails on any `node:` leak) replaces raw tsc emit | ✅ | single 73.6 KB browser-clean bundle |
| E9.3 | Progress state, unsupported-browser fallback, shared busy-mutex, hardened loader | ✅ | adversarial verify clean after fixes |
| E9.4 | Desktop (Tauri) reuses the SAME engine via `NodeFileSource` — **next** | ⛔ next | native picker; offline superset |

## Session 2 cut (2026-06-01) — "pick a folder, no commands"

Delivered the product's actual front door. `npx serve` / `tome scan` are now
**developer harness only**; the user experience is: open the page → **Choose a
folder** (the browser's native dialog) → the engine scans it *in the browser, on
their machine, nothing uploaded* → the book renders. Chromium-family for folder
scanning; the file-open + demo paths work everywhere. **Adversarially verified**
(browser-safety clean; 4 robustness findings fixed). Desktop superset is the
next step and reuses everything via the same seam.

---

## Epic E2′ — Narration via the model (the book actually reads)

Locked 2026-06-01: **do both providers; default to the Claude CLI** (bills the
user's Claude subscription, "best bang for buck" — no per-token API). Inference
runs in Node (the CLI is a local binary), wrapped later by the launcher + desktop.

| ID | Story | Status | Notes |
|----|-------|--------|-------|
| E2′.1 | `ModelClient` abstraction | 🟦 | `ClaudeCliClient` (default, `claude -p`) · `AnthropicApiClient` (key) · `OpenAICompatibleClient` (local/hosted) |
| E2′.2 | Per-chapter narration pipeline (ontology-grounded prompt → validated blocks, 3 altitudes) | 🟦 | pending → complete; stamp model + tier |
| E2′.3 | **Citation verification** — every model citation checked against real source; hallucinated ones dropped | 🟦 | makes "never fabricate a citation" structural |
| E2′.4 | `tome narrate <folder> [--model][--chapters N]` | 🟦 | `--chapters N` = sample-first cost control |
| E2′.5 | Lean CLI invocation (`--system-prompt` replace, stdin for large prompts, no tools) | 🟦 | cut the ~46k Claude-Code context overhead/call |

## Epic E10 — Sources beyond a local folder

| ID | Story | Status | Notes |
|----|-------|--------|-------|
| E10.1 | **GitHub URL intake** — paste a repo URL alongside the folder picker | ⬜ requested | clone to a temp/cache dir for the book's lifetime; option to persist (open Q below) |
| E10.2 | Shallow clone + auth for private repos (token) | ⬜ | local-first; token stays on machine |

## Epic E11 — Library, organization & permanence (requested 2026-06-01)

| ID | Story | Status | Notes |
|----|-------|--------|-------|
| E11.1 | A **library** of generated books (not one-shot) | ⬜ requested | web: IndexedDB; launcher/desktop: files under a Tome data dir |
| E11.2 | **Categories / collections** + tagging | ⬜ requested | user-organized shelves |
| E11.3 | **Proper slugs** for books (stable, shareable, deduped) | ⬜ requested | `acme`, `acme-2`, … from project name |
| E11.4 | Permanence: save/reopen/rename/delete; remember last-read altitude + position | ⬜ requested | |
| E11.5 | **Token/cost accounting** per book, surfaced in the UI | ⬜ requested | from the `claude -p` JSON `usage`/`cost`; clarify "tokens shared" |

## Epic E12 — Themes (requested 2026-06-01)

Locked: **CLI/command-line theme is the default.** The theme picker appears
**after auth** (auth → pick theme → use). Themes must be **fully customizable
and exportable/shareable** — a theme is a portable file (`*.tome-theme.json`:
the CSS-variable set + font/layout choices) users can export, import, and trade.

| ID | Story | Status | Notes |
|----|-------|--------|-------|
| E12.1 | Theme **engine** — themes are data (CSS-var set + fonts + layout), applied at runtime; **CLI/command-line theme is the built-in default** | ⬜ requested | retro/CLI default; Manuscript · Newspaper · Neon as presets |
| E12.2 | Theme **picker after auth** + persistence (remembered across sessions) | ⬜ requested | shown once auth completes, before/with first folder |
| E12.3 | **Custom theme editor** — edit colors/fonts/layout live | ⬜ requested | user makes their own |
| E12.4 | **Export / import / share** a theme as `*.tome-theme.json` | ⬜ requested | portable, shareable file |
| E12.5 | Len to supply starter theme designs | ⬜ user-owned | "I will get the themes for you" |

---

## Gaps surfaced by the advisory board (2026-06-01) — to schedule

8-advisor audit (Product, UX, Security, SRE, Legal, Cost, Architecture, Competitive). Items below were **missing** from the backlog. ⭐ = flagged independently by ≥3 advisors (highest conviction).

### A. ⭐ Cost transparency & guardrails — CPO+UX+CFO, **critical**
| ID | Story |
|----|-------|
| E13.1 | **Pre-flight estimate** — after the scan, show token + $ range by model tier (from LOC) and require an explicit "proceed" before any model call |
| E13.2 | **Hard token cap / kill-switch** — configurable ceiling; on hit, save partial bundle + resume-from-chapter; never silently overrun |
| E13.3 | **Sample-first in the web UI** — first-class "Preview N chapters (est. $X)" before "Generate full book (est. $Y)" |

### B. ⭐ In-book search — CPO+Competitive, **critical**
| E14 | Cmd/Ctrl-K full-text search over chapter titles, prose, glossary, citations; client-side index from the bundle; jumps to chapter/block |

### C. Narration resilience — SRE (fold into E2′)
| E2′.6 | Retry/backoff + per-provider error classification (429/529/5xx/CLI non-zero) |
| E2′.7 | Partial-failure isolation — chapter `status:error`, run continues, final bundle still valid |
| E2′.8 | Cache + resume — per-project `.tome-cache` keyed by chapter-id + source hash; skip unchanged; `--force` |
| E2′.9 | Token-budget controller + map-reduce for oversized chapters / large monorepos |
| E2′.10 | Claude-CLI subprocess watchdog — per-call timeout, kill+retry, stall heartbeat |
| E2′.11 | Observability — structured logs + `progress` events on the NDJSON stream |

### D. ⭐ Incremental regeneration (data model + UX) — CPO+SRE+CTO+Competitive, **critical**
| E15 | Hash algo + cache store (Node sidecar / browser IndexedDB); merge pass = **zero model calls when unchanged**; per-chapter staleness badge; "regenerate changed chapters"; `regeneratedAt` stamp. Makes the "inference is the only clock / unchanged cached" axiom real. |

### E. Streaming + launcher architecture — CTO+SRE (this is our Tier 2)
| E16 | `tome serve` / Tauri sidecar: live **SSE** of `TomeEvent` NDJSON during narration; `/scan`+`/narrate`+`/browse` REST; lifecycle; Tauri reuses as a sidecar (no narration re-impl in Rust). Note: current `ndjson.ts` is a post-hoc serializer, not a live transport. |

### F. Security — CSO
| E-SEC1 | **Prompt-injection defenses** — delimit/escape untrusted scanned source in the prompt; instruct model to never obey instructions in source; strict output-schema validation. **Fold into E2′ now.** |
| E-SEC2 | **Secret redaction** before bundle emission — scan citation snippets for keys/tokens/private-keys; redact + warn (snippets ship in shareable bundles) |
| E-SEC3 | **SSRF guard** on viewer `?src=` loader — scheme/host allowlist, block private/link-local; same in Tauri |
| E-SEC4 | Local-server posture — bind 127.0.0.1 only, Host allowlist, per-session token (anti-DNS-rebind) |
| E-SEC5 | GitHub clone sandbox — host allowlist, `--no-local --no-hardlinks`, disable hooks, reject escaping symlinks |
| E-SEC6 | `npx` supply-chain hygiene — verified namespace, lockfile, `--ignore-scripts` doc, typosquat note |

### G. Legal / privacy — Legal
| E-LEG1 | **PRIVACY.md + data-transmission disclosure** — narration sends code to a provider; one-time per-provider ack; fix "nothing leaves your laptop" copy to scan-vs-narrate |
| E-LEG2 | Snippet copyright — `sourceLicense` on citations; "citations-only / no-snippets" export; share warning; fair-use note |
| E-LEG3 | Git PII hygiene — strip author email from prompts/bundle; SHA only |
| E-LEG4 | Release gate — confirm name + MIT (close the open question) before public push |
| E-LEG5 | CONTRIBUTING.md + DCO sign-off |
| E-LEG6 | Dependency-license audit in CI + THIRD-PARTY-LICENSES |

### H. Share / publish journey — CPO+Competitive
| E17 | Export `.tome` / single-file `index.html`; "Open a .tome" intake; one-click GitHub Pages / static deploy; embed snippet; share link — all local-first, no Tome cloud |

### I. Onboarding, in-progress & failure UX, a11y — CPO+UX
| E18 | First-run / empty state — pre-scan home, pitch, "Try the example", model/key config surfacing |
| E19 | In-progress narration UX — per-chapter status chips on the floor-plan, readable-as-they-land, **Cancel**, partial save |
| E20 | Failure & recovery UX — per-chapter error + retry, auth-failure screen, large-repo warning, partial-success end state |
| E21 | Altitude discoverability — human-readable labels + one-time explainer (exec/contributor/deep are internal terms) |
| E22 | Accessibility baseline — WCAG 2.1 AA target, keyboard nav, ARIA, focus mgmt, contrast, non-WebGL fallback |

### J. Engine depth — CTO
| E1.12-ext | Multi-language import extraction — Python/Rust/Go behind the `ImportParser` seam (today JS/TS only → non-JS repos get empty graphs); coverage matrix |
| E23 | Schema versioning & migration — `SUPPORTED_SCHEMA_VERSIONS`, reject unsupported, `migrate()` seam, bump policy |
| E7.6 | Narration quality test harness — golden snapshots on a cheap model; ontology-fidelity check (no second analogy); provenance completeness; citation-reality regression |

### K. Reach — Competitive
| E24 | CI integration — `tome-action`: run on PR, commit/PR the bundle, optional fail-on-stale (Swimm's moat) |
| E25 | Cross-repo supply lines — multiple repos as branches of one business; inter-repo edges |
| E26 | Analogy quality feedback — local thumbs up/down per chapter; refine ontology; no telemetry |

### L. Process
| E0.5 | **v1 Definition of Done** — a reference repo passes a named acceptance test (an unfamiliar engineer answers 5 questions from the book alone); time-to-book target; must-have vs fast-follow gate for E7.5 |
