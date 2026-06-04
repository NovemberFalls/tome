# CLAUDE.md — Tome Repo Orientation

Read this before touching anything. This is the project's memory anchor.

**Tome** turns a codebase — today, any folder on your machine; GitHub-URL intake is on the roadmap — into a sequential, **book-like** explanation of what the project does, *how* it does it, and *why* it's built that way — narrated as a **business**, and read in a **bespoke, beautiful viewer** that Tome owns end to end.

Status: **Working — early but real (public since 2026-06-04).** Engine, viewer, server/launcher, and CLI run end-to-end; Tome dogfoods itself ([`examples/tome.tome.json`](examples/tome.tome.json) is Tome run on Tome). Still early — expect rough edges and roadmap gaps (see `docs/ROADMAP.md`).

---

## The two ideas you must not lose

1. **One global analogy: a business.** A running program *is* a business — opens for the day, checks ID at the door, has departments and workers, keeps records, deals with suppliers, closes up. This is an **isomorphism, not a decoration** — which is why it never has to be forced. The fixed lexicon lives in [`docs/BUSINESS_ONTOLOGY.md`](docs/BUSINESS_ONTOLOGY.md) and is core IP. **Never introduce a second analogy.**
2. **Inference is the only clock.** Everything that isn't a model call is effectively free and parallel; the model is the only thing the user ever waits on. Deterministic work is instant (WASM tree-sitter), chapters narrate in parallel and **stream into the viewer as they finish**, and unchanged subsystems are cached. If the product itself ever becomes the bottleneck, it's a bug.

---

## Locked design decisions (as of 2026-06-01)

| Decision | Choice |
|----------|--------|
| Analogy | **One global: business.** Fixed lexicon (see ontology doc). |
| Substrate | **Markdown-first** vault (Obsidian-compatible) — portable, greppable, diffable, model-native. |
| Rich output | **A `.tome` JSON bundle** alongside the Markdown: dependency graph, citation index, the 3 altitude layers, reconstructed manifest. Powers the bespoke viewer. |
| Viewer | **One bespoke web viewer, two shells.** Self-contained web bundle = host / embed / share-a-link. **Tauri app = the same bundle wrapped for offline.** "On par" because it's the same code. Obsidian stays a free bonus via the Markdown. |
| Reader altitude | Chosen **live in the viewer** (exec / contributor / deep-internals) — a slider that re-flows the prose. Sample preview before full token spend. |
| Hosting / cost | **Local-first, BYO-token, open source end-to-end.** Runs on the user's machine with their model/key. Local LLMs supported via OpenAI-compatible endpoint config (quality is on them). |
| Model | Quality = `f(model)`. **Recommend Opus 1M for the initial full-codebase passes.** Stamp model + quality tier into the vault + bundle. |
| The "why" | Sourced from the code's **own comments + git history/commits/PRs**. **Never invented** — unknown is a valid answer. |
| Language | **TypeScript / Node.** Unifies engine + viewer, `npx tome` zero-friction install, WASM tree-sitter (adaptable, no native build), strong async fan-out. |
| Multi-surface | Real repos are monorepos with several entry points. Model each as a **branch** of the same business; draw inter-branch supply lines. |

Full rationale + pipeline: [`docs/DESIGN.md`](docs/DESIGN.md).

---

## Repo layout (TS monorepo)

```
tome/
├── CLAUDE.md, README.md, LICENSE, .gitignore
├── docs/            DESIGN.md · BUSINESS_ONTOLOGY.md · BUNDLE_SCHEMA.md · ROADMAP.md
├── schema/          tome-bundle.schema.json   (engine↔viewer contract, v1)
├── scripts/         validate-bundle.mjs       (zero-dep bundle checker)
├── examples/
│   └── tome.tome.json  validated self-scan example (Tome run on Tome)
└── packages/        (npm workspaces — shared · engine · server · viewer · desktop)
    ├── engine/      generator: scan → detect → trace → narrate → synthesize
    ├── viewer/      bespoke self-contained web reader (embeddable bundle)
    └── desktop/     Tauri shell wrapping the viewer for offline use
```

---

## The pipeline (what the engine will do)

1. **Structural scan** (deterministic, no LLM) — file tree, languages, manifests, **dependency graph**, entry-point candidates. WASM tree-sitter. Respects `.gitignore`; skips `node_modules`, `target/`, `build/`, `dist/`, vendored dirs. **Can reconstruct a missing manifest** (e.g. `requirements.txt`/`package.json`) by resolving imports → packages.
2. **Entry-point detection** — find the front door(s). May be plural (a multi-branch business).
3. **Flow-trace & chapterize** — walk from each entry point; dependency order → chapter order.
4. **Narration** (LLM) — per chapter: what / how / **why** + `file:line` citations. Parallel, streamed.
5. **Synthesis** — cross-links, MOC, glossary, the Canvas/relationship graph, system outlines → emits **Markdown vault + `.tome` bundle**.

## Viewer v1 signature features (all confirmed in-scope by Len)
Live altitude slider · inline code on citation hover · interactive floor-plan home · live-streaming generation · **user highlights + notes** · **Obsidian-style relationship graph** · **system outlines** · **massive dependency-structure rendering** (WebGL for scale) · embeddable/shareable bundle.
> These are ambitious for one v1 — see `docs/ROADMAP.md` for the recommended sequencing.

---

## Hard rules

- **NEVER push to any remote without explicit confirmation** (global rule).
- **The user never types a command.** The entire product interface is: **pick one folder → read the book.** `npx`, `tome scan`, `serve`, and any build step are *developer harness only* — never the user experience. Delivery (confirmed 2026-06-01): **web folder-picker first** (File System Access API, zero-install, Chromium), **Tauri desktop as the offline superset** — both run the *same* engine through a `FileSource` platform seam (`NodeFileSource` / `BrowserFileSource`). Many folders are fine; one is processed at a time.
- **One analogy: business.** Don't add a second.
- **Never fabricate a "why," a citation, or a commit hash.** Unknown is valid.
- **Inference is the only clock** — never let non-model work block the user.
- `examples/tome.tome.json` is the **dogfood example** — a real structural self-scan of this repo (Tome run on Tome), regenerable with `tome scan .`. Keep it honestly labelled (structural-only until narrated).

## Open questions
- Confirm name "Tome" + MIT license before first public push.
- Annotation persistence: localStorage/IndexedDB (web) + file (Tauri); no cloud sync (local-first). Assumed — confirm.
- Realistic v1 cut vs the full feature vision (see roadmap).
