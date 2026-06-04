# Tome — Design

The architecture document: the pipeline, the viewer, the constraints, and the reasoning behind each decision. This is the blueprint the engine and viewer are built from.

---

## 1. Goal

Given a codebase (local folder or GitHub URL), produce a **book** a capable engineer can read front-to-back and come away understanding **what** the project does, **how**, and **why** — read in a **beautiful, owned viewer**, without ever opening the source.

What makes Tome unlike anything today:

1. **Narrative, why-first** — a story with a beginning (the entry point) and an order (dependency flow). Not API reference, not a Q&A wiki.
2. **One global analogy: business** (§5) — fixed, isomorphic, never forced.
3. **A bespoke, gorgeous viewer Tome owns** (§6) — embeddable, shareable, offline-capable, with features Obsidian structurally can't offer.
4. **Cited, never invented** — every claim anchored to `file:line`.

## 2. Governing constraints

- **Inference is the only clock.** Everything that isn't a model call is free and parallel. Deterministic passes are instant (WASM tree-sitter); chapters narrate in parallel and stream into the viewer as they complete; unchanged subsystems are cached (content-hash + git-diff aware). The product must never be the bottleneck — only the model's thinking.
- **Local-first, BYO-token, open source.** Runs on the user's machine with their model/key. No server, no telemetry. Local LLMs via OpenAI-compatible endpoint config.
- **Quality scales with the model.** Recommend **Opus 1M** for the initial full-codebase passes. Model + "quality tier" stamped into the output.
- **Never invent.** No fabricated rationale, citations, or commit hashes. Unknown is valid.

## 3. The pipeline (5 stages)

```mermaid
flowchart TD
    A[1 Structural scan<br/>deterministic · WASM tree-sitter<br/>dep graph · reconstruct manifest] --> B[2 Entry-point detection<br/>front door(s)]
    B --> C[3 Flow-trace & chapterize<br/>walk → dependency order]
    C --> D[4 Narration<br/>LLM · parallel · streamed<br/>what/how/why + file:line]
    D --> E[5 Synthesis<br/>cross-links · MOC · graph · outlines]
    E --> MD[(Markdown vault<br/>Obsidian-compatible)]
    E --> TB[(.tome JSON bundle<br/>graph · citations · layers)]
    TB --> V[Bespoke viewer<br/>web bundle / Tauri shell]
```

### Stage 1 — Structural scan (deterministic)
File tree, languages, manifests, and a real **dependency graph** via WASM tree-sitter + a repomix-style flatten with token accounting. Respects `.gitignore`; hard-skips vendored/build dirs. **Reconstructs a missing manifest** (`requirements.txt`, `package.json`) by collecting imports across the tree and resolving module → distribution package. No model calls — this is the cost lever and runs in well under a second on most repos.

> Dogfood note: a real multi-surface monorepo can be ~90% `node_modules` / Tauri `target/` / Flutter `build/`. This filter is not optional.

### Stage 2 — Entry-point detection
`main`/`index`, CLI `bin`, server bootstrap, framework conventions. **May be plural** — see §7.

### Stage 3 — Flow-trace & chapterize
Walk outward from each entry point along the call/import graph; partition subsystems in dependency order. **That ordering is the chapter list.** A chapter ≈ a department.

### Stage 4 — Narration (LLM)
Per chapter, the model writes *what / how / why* in business terms with `file:line` citations, at all three altitudes (exec / contributor / deep). The **why** comes from inline comments first, then git history; absent both, it's marked unknown. Chapters run **in parallel** and **stream to the viewer as they land**.

### Stage 5 — Synthesis
Cross-link with `[[wikilinks]]`, build the MOC/cover, glossary, the relationship graph, and system outlines. Emit **both** outputs (§4).

## 4. Output: two artifacts from one run

- **Markdown vault** — the portable, human-readable source of truth. Opens in Obsidian for free. Greppable, diffable, future-proof.
- **`.tome` JSON bundle** — structured data the bespoke viewer needs: dependency graph, citation index (with embedded source slices), the three altitude layers, reconstructed manifest, chapter metadata.

Markdown for portability; JSON for the experience. One generation run produces both.

## 5. The business analogy

One global domain, fixed lexicon ([`BUSINESS_ONTOLOGY.md`](BUSINESS_ONTOLOGY.md)). Chosen over cooking/gym because a business is a **persistent, concurrent, cyclical operating system** — structurally the same as software — whereas a recipe is linear and snaps. Fixing both *domain* and *vocabulary* keeps every chapter coherent.

## 6. The viewer — one viewer, two shells

Tome **owns the reading experience.** Obsidian "does a lot but needs a pile of plugins and you don't own the look," so it becomes a free compatibility path (via the Markdown), not the product.

- **Core: a self-contained web bundle.** Static HTML/CSS/JS, no server needed. This single artifact is **hostable, embeddable (iframe / web component), and shareable by link** — drop your codebase's Tome into your own docs site.
- **Shell A — Web:** open `index.html` / `tome serve` / host it / embed it.
- **Shell B — Desktop (Tauri):** the *same bundle* wrapped for offline/native use. On par by construction (same code) — the proven web-app-in-Tauri model.

### Viewer features (v1 vision)
| Feature | Why it needs an owned viewer |
|---------|------------------------------|
| **Live altitude slider** | Re-flow prose between exec/contributor/deep instantly. Obsidian can't without a custom plugin. |
| **Inline code on citation hover** | Click `file:line` → real syntax-highlighted source slides in; never leave the book. |
| **Interactive floor-plan home** | The "business map" as the landing screen — click a branch or department, fly into the chapter. |
| **Live-streaming generation** | Watch chapters materialize on the map as the model narrates — "glorious to watch." |
| **Highlights + notes** | Reader annotations layered over the book; persisted locally (localStorage/IndexedDB on web, file on Tauri), exportable. |
| **Relationship graph** | Obsidian-style node graph of how everything connects. |
| **System outlines** | Collapsible outline of the core systems. |
| **Massive dependency structures** | Render large dep graphs performantly — **WebGL** (GPU force-graph), not SVG/DOM which chokes at scale. Ties directly to "inference is the only clock." |

Performance budget: first paint instant (pre-rendered), interactions 60fps, large-graph rendering GPU-accelerated.

## 7. Multi-surface codebases (multiple branches)
Real projects are monorepos with several entry points (a typical one: a backend API, a Tauri desktop app, a Flutter mobile client, a licensing server). Tome models this as **a business with multiple branches**: each surface gets its own section + front door, and Tome draws the **supply lines** between them.

## 8. Open design questions
- Annotation persistence + export format (assume local-only, no cloud sync).
- Incremental regeneration granularity (per-chapter content hashing).
- Token budgeting for very large repos (map-reduce depth, per-chapter caps).
- Embed API surface (iframe vs `<tome-book>` web component vs both).
- Realistic v1 cut vs the full feature vision (see ROADMAP).
