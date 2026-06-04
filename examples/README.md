# Examples

## `tome.tome.json` — the dogfood example (Tome run on Tome)

A real `.tome` bundle produced by running the engine on **this repository** — Tome
explaining Tome. It is the canonical example of the engine↔viewer contract (see
[`../docs/BUNDLE_SCHEMA.md`](../docs/BUNDLE_SCHEMA.md)) and doubles as the viewer's
bundled demo (it is copied to `packages/viewer/public/bundle.json`).

What's inside (a structural scan):
- the detected **surfaces** (branches of the business) and their entry points,
- the **dependency graph** (file nodes + import edges),
- the **flow spine** (the user-journey ordering that the viewer reads down),
- reconstructed **manifests**, and citation scaffolding.

> ⚠️ The shipped bundle is a **structural scan only — no model spend**. It carries
> the skeleton (surfaces, graph, flow, manifests) but the chapters are not yet
> narrated. Narration is the model step that turns this structure into prose.

### Regenerate it

From the repo root, build the engine and re-scan:

```bash
npx tsc -b
node packages/engine/dist/cli.js scan . --out examples/tome.tome.json
```

This is structural-only (deterministic, instant, no token spend). To produce the
full narrated book, run the engine with a model/narrator configured (`tome scan .`
in the target product flow). After regenerating, validate the bundle:

```bash
node scripts/validate-bundle.mjs examples/tome.tome.json
```

> Note on portability: the engine records the source location in `source.ref`.
> The committed example sets it to a generic value (`"tome"`) so the bundle
> contains no absolute machine paths — keep it that way when regenerating for the
> public repo.
