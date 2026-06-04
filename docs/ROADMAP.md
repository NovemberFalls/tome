# Tome — Roadmap

Status as of **2026-06-01**: deterministic engine + viewer core + the **zero-command web folder-picker** are built and gated (see `BACKLOG.md` epics E0–E1, E4, E6, E8–E9). LLM narration (E2–E3), viewer fast-follow (E5), and the Tauri native binary (E6.2) remain.

Two workstreams run in parallel: **Engine** (generates the Markdown vault + `.tome` bundle) and **Viewer** (renders the bundle beautifully). They meet at the `.tome` bundle contract.

**Delivery (locked 2026-06-01):** the user never types a command — *pick one folder → read the book*. **Web folder-picker first** (File System Access API, zero-install, runs the engine in-browser via the `FileSource` seam), **Tauri desktop as the offline superset next** (same engine, `NodeFileSource`). `tome serve`/`tome scan` are developer harness only.

## Phase 0 — Exterior ✅ (done 2026-06-01)
- Repo, license, README, design + ontology docs, roadmap.
- Dogfood example: a structural self-scan of this repo (`examples/tome.tome.json` — Tome run on Tome).

## Phase 1 — Decisions & skeleton
- [x] **Lock the `.tome` bundle schema** (engine↔viewer contract) — `docs/BUNDLE_SCHEMA.md` + `schema/tome-bundle.schema.json` + a validated real example `examples/tome.tome.json` (2026-06-01).
- [ ] Confirm name + license.
- [ ] Scaffold the TS monorepo (`packages/engine`, `packages/viewer`, `packages/desktop`).
- [ ] CLI entry: `tome <path|url>`, `tome serve`.
- [ ] Repo intake: clone a GitHub URL / read a folder; `.gitignore`-aware walk skipping vendored dirs.

## Phase 2 — Engine: structural scan (deterministic, no LLM)
- [ ] WASM tree-sitter parse → symbol + import/dependency graph.
- [ ] Language + manifest detection; **reconstruct a missing manifest** (requirements.txt / package.json).
- [ ] repomix-style flatten with token accounting.
- [ ] Entry-point candidate detection, incl. multi-surface (multiple branches).

## Phase 3 — Engine: narration (LLM)
- [ ] Flow-trace → chapter partition (dependency order).
- [ ] Per-chapter narration grounded in the Business Ontology, with `file:line` citations, at all 3 altitudes.
- [ ] "Why" from inline comments + git history; mark unknown when absent.
- [ ] Model abstraction (Anthropic default, Opus-1M recommendation; OpenAI-compatible local endpoint support); quality-tier stamping.
- [ ] Parallel fan-out + streaming; content-hash + git-diff caching.

## Phase 4 — Engine: synthesis & output
- [ ] MOC/cover, glossary, `[[wikilink]]` cross-linking, system outlines.
- [ ] Emit **Markdown vault** + **`.tome` bundle**.

## Phase 5 — Viewer (one viewer, two shells)
**v1 core (do first):**
- [ ] Bundle renderer: chapters, book navigation, beautiful typography/theme.
- [ ] **Live altitude slider.**
- [ ] **Inline code on citation hover.**
- [ ] **Interactive floor-plan home** (Canvas map).
- [ ] **Live-streaming generation** (chapters appear as they're narrated).
- [ ] Self-contained, embeddable bundle (iframe / web component); `tome serve`.

**v1 fast-follow (powerful, heavier — sequence after core lands):**
- [ ] **Highlights + notes** (local persistence + export).
- [ ] **Relationship graph** (Obsidian-style).
- [ ] **Massive dependency-structure view** (WebGL/GPU force-graph).
- [ ] System-outline panel.

**Shell B:**
- [ ] Tauri desktop app wrapping the same bundle (offline).

## Phase 6 — Polish & publish
- [ ] Embed docs + share flow. Dogfood across the fleet (eve-reporting, finance-engine, …) to stress the analogy on diverse shapes.
- [ ] Public release.

## Reality check on v1 scope
Len confirmed an ambitious feature set. Recommendation: ship the **engine + viewer core (altitude slider, citation hover, floor-plan, streaming)** as v1 — that already beats everything that exists. Treat highlights/notes, relationship graph, and the WebGL dependency view as **fast-follow** so v1 actually ships. Revisit this cut once the bundle schema is real.

## Guiding cuts
- Validate the *output* before the *engine* (lock the bundle shape against a real example first).
- Deterministic-first: anything the structural pass can establish, the model shouldn't pay to rediscover.
- Inference is the only clock — never let the product block the user.
- Honesty over polish: cite or say unknown.
