# `tome-desktop` — Tome's offline shell

> **Status: SCAFFOLD ONLY (2026-06-01).** Config and structure exist. The native
> binary **does not build yet** and is **not** built in CI. See
> [Why the build is deferred](#why-the-native-build-is-deferred) below.

## What this is

Per Tome's locked design — **one viewer, two shells** ([`docs/DESIGN.md`](../../docs/DESIGN.md) §6) —
this package is **Shell B: Desktop**. It wraps the **exact same** self-contained web
viewer bundle that the web shell serves (`packages/viewer/public/`) inside a
[Tauri v2](https://v2.tauri.app/) native window.

It is **on par by construction**: there is no second frontend. The desktop app and
the web shell render the same HTML/CSS/JS. The only thing Tauri adds is a native
window, offline packaging, and OS integration (notably file-based annotation
persistence — see below).

```
packages/
├── viewer/public/          ← the one bundle (built by the viewer package)
├── viewer/                 ← Shell A: web (host / embed / share-a-link)
└── desktop/                ← Shell B: this package — Tauri wrapper, offline
    ├── package.json        ← drives @tauri-apps/cli (devDependency, NOT installed yet)
    └── src-tauri/
        ├── tauri.conf.json ← frontendDist → ../../viewer/public  (the shared bundle)
        ├── Cargo.toml      ← Rust crate (tauri + tauri-build)
        ├── build.rs        ← tauri_build::build()
        └── src/
            ├── main.rs     ← launcher → tome_desktop_lib::run()
            └── lib.rs      ← canonical Tauri v2 run()
```

### How it points at the shared bundle

`src-tauri/tauri.conf.json` sets `build.frontendDist` to `../../viewer/public`.
That path is resolved relative to `tauri.conf.json`, so from
`packages/desktop/src-tauri/` it lands on **`packages/viewer/public/`** — the one
and only viewer bundle. `beforeBuildCommand` runs `npm --prefix ../../viewer run build`
so the bundle is freshly built before each desktop build.

## Why this package is excluded from the npm workspace

The root `package.json` workspaces are `packages/shared`, `packages/engine`,
`packages/viewer` — **not** `desktop`. That is intentional:

- It keeps the Rust/Tauri toolchain out of the default `npm install` and out of
  the root `tsc -b` (this package contributes **no** TypeScript and is not in the
  root `tsconfig.json` references), so the core repo build stays fast and
  toolchain-light.
- The desktop shell is installed and built on demand by whoever is producing a
  native binary, using its own `npm install` inside this directory.

## Why the native build is deferred

Building the desktop binary requires two toolchains that are **not installed in
this scaffold**:

1. **The Rust toolchain** (`rustc` / `cargo`, via [`rustup`](https://rustup.rs/))
   — Tauri compiles a native Rust host.
2. **`@tauri-apps/cli`** — listed in `devDependencies` (pinned at `2.11.2`) but
   **not yet `npm install`ed** here.

Plus the usual platform WebView prerequisites (WebView2 on Windows; `webkit2gtk`
and friends on Linux; Xcode command-line tools on macOS).

Until those exist, the `tauri` npm script is a **helpful failing placeholder** — it
prints these instructions and exits non-zero rather than pretending to build.

## How to actually build it later (exact steps)

Run these from `packages/desktop/`:

```bash
# 1. Install the Rust toolchain (once per machine)
#    https://rustup.rs/  — on Windows, also ensure WebView2 is present
#    (it ships with Windows 11 / recent Windows 10).
rustup default stable

# 2. Install this package's JS deps (brings in @tauri-apps/cli locally)
npm install

# 3. Provide app icons referenced by tauri.conf.json (bundle.icon):
#    src-tauri/icons/icon.png  (and platform icons). The Tauri CLI can
#    generate the full set from one source PNG:
npx tauri icon path/to/source-1024.png

# 4. Run in dev (builds the viewer bundle first, opens the native window):
npm run tauri -- dev

# 5. Produce installers / a release binary:
npm run tauri -- build
#    → output under src-tauri/target/release/bundle/
```

> The `dev`/`build` npm scripts are thin aliases over `npm run tauri -- <cmd>`.
> Both ultimately invoke `@tauri-apps/cli`, which is why step 2 is mandatory.

### Crate / tool versions pinned here

| Component          | Version (current stable 2.x) | Where           |
|--------------------|------------------------------|-----------------|
| `tauri` (crate)    | `2` (resolves ≥ 2.11)        | `Cargo.toml`    |
| `tauri-build`      | `2` (resolves ≥ 2.6)         | `Cargo.toml`    |
| `@tauri-apps/cli`  | `2.11.2`                     | `package.json`  |

## Annotations: local-first, file-backed (planned)

Per the design (local-first, **no cloud sync**), reader highlights and notes
persist on the desktop shell to a **sidecar file** next to the open `.tome`
bundle (the web shell uses `localStorage`/`IndexedDB` instead). This keeps
annotations portable and user-owned, and exportable. Not yet implemented — this
package is scaffold only.

## What is NOT done in this scaffold

- No native binary is built (no Rust toolchain / CLI installed).
- No app icons are committed (`src-tauri/icons/` is created on first `tauri icon`).
- No annotation sidecar logic, no custom Rust commands, no auto-updater.
- This package is not wired into CI.
