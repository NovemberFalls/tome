<div align="center">

# 📖 Tome

**Turn any codebase into a book you can actually read — beautifully.**

Point Tome at a folder on your machine. Get back a narrated, book-like explanation of what the project does, *how* it does it, and *why* it's built that way — read in a gorgeous viewer you can embed, share, or run offline. *(Local folders today; GitHub-URL intake is on the [roadmap](docs/ROADMAP.md).)*

</div>

---

## The problem

Every codebase has a story, but the code doesn't tell it. READMEs go stale, architecture lives in someone's head, and "why is it built this way?" is the question no doc answers. New contributors spend days reconstructing the plot.

## What Tome does

Tome reads a whole codebase, finds the front door, walks forward, and writes the book:

- 🏢 **One analogy, all the way down: a business.** A running program *is* a business — it opens for the day, checks ID at the door, has departments and workers, keeps records, deals with suppliers, closes up. You grasp the *shape* before the syntax. ([the full lexicon →](docs/BUSINESS_ONTOLOGY.md))
- 🎨 **A viewer Tome owns — and it's beautiful.** Not a folder of notes you hope renders nicely. A bespoke reader with a **live altitude slider** (exec → contributor → deep internals), **inline code on citation hover**, an **interactive floor-plan** home, **highlights & notes**, and **HTML / PDF export**.
- 📦 **A persistent library.** Every book you make is saved to a shelf you come back to — scan once, re-read anytime, re-narrate on demand.
- ⚡ **Inference is the only clock.** Everything that isn't the model is instant and parallel; chapters **stream in live as they're written**. Re-runs are cached.
- 🔎 **Cited, not invented.** Every claim links to the real `file:line`; the *why* is mined from the code's own comments and git history. Unknown is an honest answer.
- 🔒 **Local-first, your tokens, fully open source.** Runs on your machine with your own model (local LLMs welcome). Nothing leaves your laptop.

---

## Requirements

| You need | Why | Notes |
|----------|-----|-------|
| **Node.js ≥ 22** | Runs the engine, server, and build | `node --version` |
| **git** | Clone the repo; the engine also mines git history for the *why* | |
| **A model backend** *(for narration only)* | Writing the prose is the one step that calls a model | Pick **one** of the three below. The structural scan needs no model and is free + instant. |

**Model backends — pick one:**

1. **Claude CLI** *(default, recommended)* — the [`claude` command](https://docs.anthropic.com/en/docs/claude-code) (a.k.a. Claude Code), installed and logged in. Uses your **Claude subscription — no API key, no per-token bill**. Install it, then run `claude` once and `/login`.
2. **Anthropic API key** — set `ANTHROPIC_API_KEY`. Bring-your-own-key, pay per token. Works from both the browser launcher and the CLI.
3. **Local / OpenAI-compatible** — any OpenAI-style `/chat/completions` endpoint (Ollama, LM Studio, vLLM…). CLI only. Quality is on your local model.

> You can do a **structural scan with zero model setup** — it produces the dependency graph, surfaces, and citations. Only the narration step turns that structure into prose.

---

## Install & run

```bash
git clone https://github.com/NovemberFalls/tome.git
cd tome

npm install                              # install workspace dependencies
npm run build                            # build shared + engine + server   (tsc -b)
npm --workspace @tome/viewer run build   # build the viewer bundle          (esbuild)

npm run serve                            # boot the launcher; opens your browser
```

`npm run serve` binds to **127.0.0.1 only** (loopback — never exposed to your LAN), picks a free port starting at `8088`, prints the URL, and opens your browser.

Pass flags after `--`:

```bash
npm run serve -- --port 8099 --no-open
```

After the build, the CLI bins are also linked, so these work too:

```bash
npx tome-serve --port 8099      # same launcher
npx tome scan ./some-project    # the engine CLI (see below)
```

---

## Using Tome

Once the browser opens:

1. **Pick a theme.**
2. **Connect Claude** — if the `claude` CLI isn't logged in yet, the launcher shows a one-click *Connect Claude* step. (Skip this if you're using an Anthropic API key — paste it instead.)
3. **Pick a folder** — choose any project on your machine. A native folder dialog pops up.
4. **Watch it work** — the scan runs instantly, then chapters **narrate and stream in live**.
5. **Read** — use the altitude slider (exec → contributor → deep internals), hover citations to see the real code, highlight, take notes, or **export to HTML / PDF**.

Every book is saved to a **persistent shelf** at `~/.tome/library/<slug>/` (override the location with the `TOME_DATA_DIR` environment variable). Re-open the launcher anytime to read or re-narrate what's on the shelf.

---

## Command-line usage

The same engine runs headless — handy for scripting or CI.

```bash
# Structural scan only — no model, instant. Writes <project>.tome.json.
npx tome scan ./my-project

# Scan + narrate. Default provider is the Claude CLI, default model "opus".
npx tome narrate ./my-project

# Narrate with an Anthropic API key (set ANTHROPIC_API_KEY first):
npx tome narrate ./my-project --provider anthropic --model claude-opus-4-8

# Narrate with a local / OpenAI-compatible endpoint:
npx tome narrate ./my-project --provider openai --base-url http://localhost:11434/v1 --model llama3.1

# Useful flags:
#   --out <file>        where to write the .tome.json   (default ./<project>.tome.json)
#   --chapters <N>      narrate only the first N chapters (cheap preview)
#   --model <name>      model id for the chosen provider
#   --md <dir>          ALSO emit an Obsidian-compatible Markdown vault to <dir>
```

> `npm run scan -- …` and `npm run serve -- …` are equivalent npm-script aliases for `npx tome` / `npx tome-serve` if you prefer.

Open a generated `.tome.json` in the viewer with the **Open file…** button (static mode), or just read it on the shelf in the launcher.

---

## Let an AI assistant set it up

Cloned the repo and would rather not run the steps by hand? Open the folder in **Claude Code**, **Codex**, **Cursor**, or any agentic coding tool and paste this:

```text
This is the Tome repo (a TypeScript monorepo). Get it running for me:

1. Run `npm install`.
2. Run `npm run build` (builds the shared, engine, and server packages).
3. Run `npm --workspace @tome/viewer run build` (builds the browser viewer bundle).
4. Run `npm run serve -- --no-open` and tell me the http://127.0.0.1 URL it prints.

Narration uses the `claude` CLI by default — if it isn't installed and logged in,
tell me, or set ANTHROPIC_API_KEY and I'll use that instead. Don't push anything.
```

The launcher's narration runs on the very same `claude` CLI, so if you set Tome up with Claude Code, you've already got everything narration needs.

---

## Configuration

| What | How |
|------|-----|
| **Port** | `npm run serve -- --port 8099` (default 8088 → next free) |
| **Don't auto-open the browser** | `npm run serve -- --no-open` |
| **Library location** | `TOME_DATA_DIR=/path/to/dir` (default `~/.tome`) |
| **Anthropic API key** | `ANTHROPIC_API_KEY=sk-…` (CLI `--provider anthropic`, or paste in the launcher) |
| **Local model key** | `OPENAI_API_KEY=…` (most local servers ignore it) |

---

## Troubleshooting

- **"The Claude CLI is not installed / not logged in."** Install [Claude Code](https://docs.anthropic.com/en/docs/claude-code), run `claude`, then `/login`. Or use `--provider anthropic` with `ANTHROPIC_API_KEY`.
- **Blank viewer / 404 on `app/main.js`.** You skipped the viewer build — run `npm --workspace @tome/viewer run build`. (Its output is generated, not committed.)
- **`tsc` or `node` errors on build.** Check `node --version` is ≥ 22.
- **Port already in use.** Pass a different `--port`, or omit it to let Tome find the next free one.
- **Want to start clean.** `npm run clean` removes the TypeScript build outputs.

---

## How it's different

| Tool | Gives you | Missing |
|------|-----------|---------|
| **DeepWiki** | Great AI wiki + diagrams | Hosted, Q&A-shaped, not a sequential book, not owned |
| **PyVault** | Obsidian vault from code | Pure AST dump — no narrative, no *why* |
| **Repomix / Gitingest** | Repo flattened for an LLM | Raw context, not an explanation |
| **Tome** | A **narrative, why-first book** in a **beautiful owned viewer**, **traced from the entry point** | *(the gap the others leave)* |

## See it for real

Tome dogfoods itself. [`examples/tome.tome.json`](examples/tome.tome.json) is a real `.tome` bundle produced by running Tome on **this repository** — Tome explaining Tome: six chapters narrated end-to-end (Opus), with 46 `file:line` citations and the full flow spine. Open it in the viewer, or regenerate it any time with `npx tome narrate .` (or `npx tome scan .` for a structure-only pass).

## Output

Every run produces the structured **`.tome` bundle** — the dependency graph, citation index, the three altitude layers, and the flow spine — which powers the bespoke viewer. Add `--md <dir>` to **also emit a portable Markdown vault**: one Obsidian-compatible `.md` per chapter, with Mermaid diagrams, callouts, and `file:line` citation footnotes — open it straight in Obsidian. *Auto-tagging that vault (Obsidian frontmatter + inline `#tags`) is [on the roadmap](docs/ROADMAP.md).*

## Project layout

```
tome/
├── packages/
│   ├── shared/    the engine↔viewer contract (bundle types + validators)
│   ├── engine/    scan → detect → trace → narrate → assemble  (+ the `tome` CLI)
│   ├── server/    the local launcher: serves the viewer, runs scans/narration  (`tome-serve`)
│   └── viewer/    the bespoke web reader (built to packages/viewer/public/app)
├── docs/          DESIGN · BUSINESS_ONTOLOGY · BUNDLE_SCHEMA · ROADMAP
├── schema/        the .tome bundle JSON Schema
├── scripts/       dev harness (validate-bundle, smoke, serve-viewer)
└── examples/      tome.tome.json — Tome run on Tome
```

## Docs
- [Design & pipeline](docs/DESIGN.md) · [The Business Ontology](docs/BUSINESS_ONTOLOGY.md) · [Roadmap](docs/ROADMAP.md)

## License
[MIT](LICENSE) © November Falls.
