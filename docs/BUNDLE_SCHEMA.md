# The `.tome` Bundle Schema (v1 draft)

The `.tome` bundle is the **contract between the engine and the viewer.** The engine produces it; the viewer renders it. Lock this and both halves can be built in parallel against a stable interface.

- Spec (this doc) — human-readable, with rationale.
- [`schema/tome-bundle.schema.json`](../schema/tome-bundle.schema.json) — machine-validatable JSON Schema (draft-07).
- [`examples/tome.tome.json`](../examples/tome.tome.json) — a real example: a structural self-scan of this repository (Tome run on Tome).

---

## Three load-bearing decisions

### 1. Altitude is **additive (filtering)**, not substitutive
A chapter is **one ordered list of blocks**; each block carries a `level` (`exec` < `contributor` < `deep`). The slider sets the reader's detail tier and the viewer **shows every block whose `level` ≤ the selected tier.** Exec = the through-line; contributor adds the mechanics; deep adds the line-by-line.

*Why additive over per-level rewrites:* it makes the slider a pure filter (instant, no flicker), gives every block a **stable id for annotations**, and lets blocks **stream in** without re-aligning three parallel prose bodies. *(If we ever want a genuinely different exec prose, a block may carry an optional `variants` map — escape hatch, not the default.)*

### 2. Citations **embed a capped source slice**
Each citation carries the actual `snippet` (a few lines of real source), not just `file:line`. *Why:* the bundle must be **shareable and embeddable** — someone opens it on a site with no repo checked out, and citation-hover still shows real code. Slices are capped (configurable context lines) to keep the bundle lean.

### 3. **Snapshot + stream are the same data**
The finished `.tome` bundle is a JSON **snapshot**. Live generation emits the *same* content as an **NDJSON event stream** (`.tome.ndjson`); the snapshot is simply the fold of all events. *Why:* this is what makes "live-streaming generation" and "inference is the only clock" real — the deterministic floor-plan renders instantly from early events, and chapters pop in as the model finishes each. The viewer can load a finished bundle **or** subscribe to the stream and build it in memory.

---

## Top-level shape

```jsonc
{
  "schemaVersion": "1.0",
  "generator": { "name": "tome", "version": "0.1.0", "generatedAt": "<iso8601>" },
  "model":     { "provider": "anthropic", "name": "claude-opus-4-8", "qualityTier": "opus-grade" },
  "source":    { "type": "folder|github", "ref": "<path|url>", "commit": "<sha?>", "branch": "?", "dirty": false },
  "project":   { "name": "Acme", "summary": "…", "analogy": "business",
                 "primaryLanguage": "javascript", "languages": ["javascript"], "surfaceCount": 4 },

  "surfaces":  [ /* the business branches — one per deployable surface */ ],
  "book":      { "cover": { "title": "…", "blurb": "…", "mapId": "business" },
                 "chapters": [ /* ordered Chapter[] */ ] },

  "citations": { "c1": { /* Citation */ } },   // normalized, referenced by id
  "maps":      [ /* curated spatial floor-plans (business + per-surface) */ ],
  "graph":     { "nodes": [ /* GraphNode[] */ ], "edges": [ /* GraphEdge[] */ ] }, // relationship + dependency
  "manifests": [ /* Manifest[] — incl. reconstructed ones */ ],
  "glossary":  [ /* GlossaryEntry[] */ ],
  "outline":   [ /* OutlineNode[] — system outline tree */ ]
}
```

### Honesty stamps
`model.qualityTier ∈ { sketch, standard, high, opus-grade }`. `source.commit`/`dirty` record exactly what was read. These surface in the viewer so a reader knows whether they hold an Opus-grade book or a Haiku-grade sketch.

---

## Surface (a branch of the business)

```jsonc
{ "id": "backend", "name": "Backend", "role": "API + realtime server",
  "path": "acme/backend", "language": "javascript",
  "entryPoints": [ { "file": "acme/backend/server.js", "symbol": null } ],
  "chapterIds": ["ch-00","ch-02","ch-04"] }
```
Each surface = one branch of the business. Inter-surface relationships live in `maps`/`graph` edges.

## Chapter

```jsonc
{ "id": "ch-02", "surfaceId": "backend", "order": 2,
  "title": "Startup & bootstrap",
  "businessTitle": "Opening for Business",
  "status": "complete",            // pending | generating | complete
  "contentHash": "…",              // for caching / incremental regen
  "blocks": [ /* Block[] */ ],
  "citationIds": ["c1","c2"] }
```

## Block

`Block = { id, type, level, …typeSpecific }`

- `id` — stable, path-style (`ch-02/b07`) so annotations survive regen; `contentHash` is separate (caching).
- `level` — `exec | contributor | deep`. Visible when reader tier ≥ this.
- `type` — one of:

| type | fields | notes |
|------|--------|-------|
| `heading` | `text`, `depth` | section heading within a chapter |
| `prose` | `markdown` | may contain inline citation markers (below) |
| `mermaid` | `diagram` | Mermaid source; viewer animates on scroll |
| `callout` | `kind`, `title?`, `markdown`, `provenance?` | `kind ∈ note,why,warning,tip,cite` |
| `code` | `citationId?`, `language`, `code`, `caption?` | a code exhibit, usually citation-backed |
| `table` | `markdown` | structured tables stay markdown in v1 |

**The "why" is provenance-stamped.** A `callout` of `kind: "why"` carries `provenance: { type: "comment"|"git"|"inferred"|"unknown", ref?: "server.js:243" | "commit a3f1c" }`. The schema makes the honesty rule structural — a "why" must declare where it came from, and `inferred`/`unknown` are first-class.

**Inline citation markers.** Inside `prose.markdown`, a citation is written as a link with the `tome:cite/` scheme: `[server.js:701](tome:cite/c1)`. The viewer renders it as a chip; on hover it shows `citations.c1.snippet`.

## Citation

```jsonc
{ "file": "acme/backend/server.js", "startLine": 701, "endLine": 703,
  "symbol": "httpServer.listen", "language": "javascript",
  "snippetStartLine": 698, "snippet": "const PORT = …\nhttpServer.listen(PORT, '127.0.0.1', …)",
  "commit": "<sha?>" }
```
`snippet` includes a little context (`snippetStartLine` = first line of the snippet) so hover shows code in situ. Capped by a configurable context-line budget.

## Maps (curated floor-plans) vs Graph (full relations)

Two different things, both fed by the structural pass:

- **`maps`** — hand-curated *spatial* views (the business map + optional per-surface). Few, meaningful nodes with positions. This is the floor-plan home screen.
  ```jsonc
  { "id": "business", "title": "The Acme business", "scope": "business",
    "nodes": [ { "id":"bouncer","label":"The Bouncer","kind":"department","x":0,"y":-50,"w":220,"h":140,"color":"2","chapterId":"ch-04" } ],
    "edges": [ { "id":"e5","from":"bouncer","to":"orderdesk","label":"authorized","kind":"flow" } ] }
  ```
  `node.kind ∈ branch, department, entrypoint, store, supplier, records`. `chapterId` makes a node clickable → fly into the chapter.
- **`graph`** — the *complete* relationship/dependency graph (can be large). Same data drives the Obsidian-style relationship view **and** the WebGL massive-dependency view — one dataset, two renderers.
  ```jsonc
  "graph": {
    "nodes": [ { "id":"server.js","label":"server.js","type":"file","surfaceId":"backend","metrics":{"loc":751,"fanIn":0,"fanOut":31} } ],
    "edges": [ { "from":"server.js","to":"middleware/socketAuth.js","type":"import","weight":1 } ] }
  ```
  `node.type ∈ module, file, service, package`. `edge.type ∈ import, call, depends`.

## Manifest (incl. reconstruction)

```jsonc
{ "surfaceId": "backend", "ecosystem": "npm", "existed": true, "path": "acme/backend/package.json",
  "dependencies": [
    { "name": "express", "version": "^4.x", "importedAs": ["express"], "evidence": ["server.js:8"], "confidence": "high" }
  ] }
```
When `existed: false`, this is a **reconstructed** manifest — `evidence` lists the imports that prove each dependency, and `confidence` flags guesses (e.g. an import whose package name can't be resolved with certainty).

## Glossary & Outline
- `glossary`: `{ term, businessTerm?, definition }` — e.g. `{ "term":"Socket.IO auth middleware", "businessTerm":"the Bouncer", "definition":"…" }`.
- `outline`: a tree of `{ title, chapterId?, children[] }` powering the collapsible system-outline panel.

---

## The streaming event protocol (`.tome.ndjson`)

One JSON object per line. The snapshot is the fold of these.

```
{"type":"meta","project":{…},"model":{…},"source":{…}}
{"type":"surface","surface":{…}}
{"type":"map","map":{…}}                         // floor-plan renders immediately (deterministic)
{"type":"graph","graph":{…}}                     // dep graph from the structural pass
{"type":"manifest","manifest":{…}}
{"type":"chapter_start","chapter":{"id":"ch-02","title":…,"businessTitle":…,"order":2}}
{"type":"citation","id":"c1","citation":{…}}
{"type":"block","chapterId":"ch-02","block":{…}} // streamed as the model writes
{"type":"chapter_done","id":"ch-02","contentHash":"…"}
{"type":"done"}
{"type":"error","scope":"chapter:ch-07","message":"…"}   // non-fatal; viewer marks the chapter
```

## Annotations live **outside** the bundle

User highlights/notes are *not* generated content — they go in a separate `*.tome-notes.json`, anchored by stable block ids so they survive regeneration:
```jsonc
{ "sourceRef": "<repo url/path>", "annotations": [
  { "id":"a1", "chapterId":"ch-04", "blockId":"ch-04/b03", "quote":"…", "note":"…", "color":"yellow", "createdAt":"<iso>" } ] }
```
Web: localStorage/IndexedDB. Tauri: a sidecar file. No cloud sync (local-first).

---

## Open schema questions
- Exact context-line cap for citation snippets (default 8?).
- Whether `maps` node positions are engine-computed or viewer-laid-out (lean: engine seeds, viewer can re-layout).
- Block `contentHash` algorithm for incremental regen.
- Versioning/migration policy once we ship `2.0`.
