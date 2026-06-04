# @tome/viewer

**Open the page, pick a folder, read the book.** The viewer is the Tome product:
a web page where you choose one local project folder and get a sequential,
book-like explanation of the codebase — narrated as a business — with no
commands and no install. The deterministic structural scan runs **in your
browser**; nothing is uploaded.

It renders a codebase-as-a-business book: a cover, a customer-journey flow home,
a chapter column with an **altitude slider**, and **citation chips** that reveal
the real source slice on hover. The markdown renderer, citation cards, and flow
view are all hand-rolled; the only inlined dependency is `@tome/engine` (its
browser entry), which esbuild bundles into a single portable, shareable file.

## The front door: pick a folder

1. **Choose a folder** (header button, or the big button on the landing screen).
2. The browser asks the OS for a folder via the File System Access API.
3. Tome reads its structure into a `.tome` bundle on your machine and renders the
   book.

> **Folder scanning needs a Chromium-family browser** — Chrome, Edge, Brave, or
> Arc — because it relies on `window.showDirectoryPicker()` (the File System
> Access API). In Firefox or Safari the picker is unavailable; the viewer shows a
> friendly note and you can still **open a `.tome.json` file** or read the demo.

> **This is the deterministic structural book** (file tree, languages,
> dependency graph, campus map, honest `pending` chapter stubs). The **LLM
> narration phase** — the prose for each chapter — is a later phase; this build
> wires up the folder → scan → render path end to end without it.

## Build it

```bash
# from the repo root
npm run build  --workspace @tome/viewer
# or, inside packages/viewer:
npm run build              # tsc --noEmit (typecheck) && esbuild bundle
```

The build typechecks with `tsc --noEmit`, then esbuild bundles `src/main.ts`
(inlining `@tome/engine`'s browser entry + `@tome/shared`) into a single
browser-ESM file at `packages/viewer/public/app/main.js`. Because esbuild runs
with `--platform=browser`, the build **fails if any `node:` builtin leaks in** —
that doubles as the browser-safety guard. `npm run typecheck` runs just the tsc
pass.

## Serve / open it

```bash
npx serve packages/viewer/public            # any static server works
# or just open packages/viewer/public/index.html in a browser
```

> A static server is recommended: the default loader does `fetch("./bundle.json")`,
> and some browsers block `fetch` from `file://`. If you open `index.html`
> directly and the default bundle fails to load, use **Choose a folder**, **Open
> file…**, or drag a `.tome.json` onto the page — those read from disk / scan
> locally and work without a server.

## Getting a book into the viewer

1. **Choose a folder** — the headline path. `showDirectoryPicker()` →
   `scanDirectory(handle)` (the in-browser engine) → render. Chromium-family only.
2. `?src=<url>` query param → fetches that URL.
3. Default → `fetch("./bundle.json")` (the shipped demo fixture), loaded behind
   the explicit **Try the example** button so there's always something to read.
4. **Open file…** button or **drag-and-drop** any `*.tome.json` — works without a
   server, in any browser.

`public/bundle.json` is a copy of `examples/tome.tome.json` — the Tome self-scan
(Tome run on Tome) — so the demo is the engine's own dogfood output. Picking a
folder replaces it with a freshly scanned bundle (same shape, same render path).

## How the three load-bearing features work

- **Altitude is additive filtering.** Every block is rendered once with
  `data-level`. The slider only sets `document.body.dataset.tier`; the CSS in
  `styles.css` hides blocks above the tier. Instant, no reflow, no flicker.
- **Citations embed a slice.** `tome:cite/<id>` markers in prose become chips;
  hover/focus shows a floating card with `citations[id].file:line` and a
  line-numbered `<pre>` of the embedded `snippet`. Code exhibits with a
  `citationId` share the same card.
- **Flow is the home.** `bundle.flow` renders as a horizontal SVG lane of step
  cards; each card is clickable / keyboard-activatable and scrolls to its chapter.
  Each step can also open a dependency drill-in panel from `bundle.graph`.

## Deferred (not in this core)

- **LLM narration** — chapters arrive as honest `pending` stubs from the
  deterministic scan; the prose-generation phase (what / how / **why** with
  citations, streamed) comes later. The folder → scan → render path is fully
  wired now.
- Live **mermaid** render — diagrams currently show their source in a labelled
  `<pre>` (`TODO(E4)`).
- Live-**streaming** generation (the `.tome.ndjson` event protocol).
- User **highlights + notes** (block ids are already stable and emitted as
  element `id`s, ready to anchor annotations).
- The Obsidian-style **relationship graph** and the **WebGL** massive-dependency
  view (the `graph` field is present in the bundle but not yet rendered).

## Files

- `src/main.ts` — entry: wire **Choose a folder** (the front door), the default
  demo load, file open + drag-drop → render cover/book/TOC/floor-plan + slider.
- `src/folderPicker.ts` — `pickFolderAndScan()`: `showDirectoryPicker()` →
  `scanDirectory()` (the in-browser engine) → bundle. Throws
  `UnsupportedBrowserError` when the picker is absent; returns `null` on cancel.
- `src/loader.ts` — bundle resolution (`?src=`, `./bundle.json`, file/drag-drop).
- `src/markdown.ts` — minimal markdown → DOM; `tome:cite/` links become chips.
- `src/citations.ts` — chips + the shared hover card.
- `src/altitude.ts` — the 3-stop slider.
- `src/flowView.ts` — the SVG customer-journey flow home + dependency drill-in panel.
- `src/render/{book,chapter,blocks}.ts` — cover, TOC, chapters, per-block rendering.
- `public/{index.html,styles.css,bundle.json}` — shell, theme, default fixture.
