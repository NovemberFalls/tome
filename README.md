<div align="center">

# 📖 Tome

**Turn any codebase into a book you can actually read — beautifully.**

Point Tome at a repo. Get back a narrated, book-like explanation of what the project does, *how* it does it, and *why* it's built that way — read in a gorgeous viewer you can embed, share, or run offline.

`[ early — design / scaffold phase ]`

</div>

---

## The problem

Every codebase has a story, but the code doesn't tell it. READMEs go stale, architecture lives in someone's head, and "why is it built this way?" is the question no doc answers. New contributors spend days reconstructing the plot.

## What Tome does

Tome reads a whole codebase, finds the front door, walks forward, and writes the book:

- 🏢 **One analogy, all the way down: a business.** A running program *is* a business — it opens for the day, checks ID at the door, has departments and workers, keeps records, deals with suppliers, closes up. You grasp the *shape* before the syntax. ([the full lexicon →](docs/BUSINESS_ONTOLOGY.md))
- 🎨 **A viewer Tome owns — and it's beautiful.** Not a folder of notes you hope renders nicely. A bespoke reader with a **live altitude slider** (exec → contributor → deep internals), **inline code on citation hover**, an **interactive floor-plan** home, **highlights & notes**, an **Obsidian-style relationship graph**, and **GPU-rendered dependency maps** that scale to huge repos.
- 📦 **One viewer, two shells.** A self-contained web bundle you can **host, embed in your site, or share by link** — and a **Tauri desktop app** (same code) for fully offline use.
- ⚡ **Inference is the only clock.** Everything that isn't the model is instant and parallel; chapters **stream in live as they're written** — glorious to watch. Re-runs are cached.
- 🔎 **Cited, not invented.** Every claim links to the real `file:line`; the *why* is mined from the code's own comments and git history. Unknown is an honest answer.
- 🔒 **Local-first, your tokens, fully open source.** Runs on your machine with your own model (local LLMs welcome). Nothing leaves your laptop.

It even does real static analysis along the way — like **reconstructing a missing `requirements.txt`** from the imports.

## How it's different

| Tool | Gives you | Missing |
|------|-----------|---------|
| **DeepWiki** | Great AI wiki + diagrams | Hosted, Q&A-shaped, not a sequential book, not owned |
| **PyVault** | Obsidian vault from code | Pure AST dump — no narrative, no *why* |
| **Repomix / Gitingest** | Repo flattened for an LLM | Raw context, not an explanation |
| **Tome** | A **narrative, why-first book** in a **beautiful owned viewer**, **traced from the entry point** | *(the gap the others leave)* |

## Quickstart *(planned)*

```bash
tome ./my-project --level=contributor     # local folder
tome https://github.com/owner/repo         # or a GitHub URL
tome serve ./my-project                     # open the viewer
```
> The CLI doesn't exist yet — this is the target UX. See the [roadmap](docs/ROADMAP.md).

## See it for real

Tome dogfoods itself. [`examples/tome.tome.json`](examples/tome.tome.json) is a real `.tome` bundle produced by running the engine on **this repository** — Tome explaining Tome. Regenerate it any time with `tome scan .`, then open it in the viewer (it is also the viewer's bundled demo).

> ⚠️ The shipped example is a **structural scan only** (no model spend): real surfaces, dependency graph, citations, and flow spine, with narration left for a full run. The narration step is what turns the structure into prose.

## Output

One run produces two artifacts: a portable **Markdown vault** (opens in Obsidian for free) and a structured **`.tome` bundle** (graph, citations, altitude layers) that powers the bespoke viewer.

## Docs
- [Design & pipeline](docs/DESIGN.md) · [The Business Ontology](docs/BUSINESS_ONTOLOGY.md) · [Roadmap](docs/ROADMAP.md)

## License
[MIT](LICENSE) © November Falls.
