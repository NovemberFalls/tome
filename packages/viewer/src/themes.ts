/**
 * themes.ts — the theme engine (codex token contract).
 *
 * A theme is DATA: a flat bag of CSS custom properties that we apply by writing
 * variables onto `:root`. Every theme fills the SAME semantic token contract
 * (the names below), so switching a theme is only ever swapping values — never
 * markup. Components reference tokens, never colours. Because a theme is JSON it
 * is portable: exportable to a file, importable from one.
 *
 * The contract (keys WITHOUT the leading `--`):
 *   surfaces  bg · surface · surface-2 · surface-3
 *   ink       ink · ink-soft · ink-faint
 *   accent    accent · accent-soft · accent-2
 *   lines     line · line-soft
 *   type      font-display · font-body · font-ui · font-mono · tracking · measure
 *   shape     radius · radius-sm · border-w
 *   fx        shadow · glow · page-tex · scanline
 *   code      code-key · code-str · code-com · code-num · code-fn · code-pln
 *
 * Four presets ship; the CLI / phosphor theme is the DEFAULT. The fx tokens
 * drive the `.backdrop` gradient mesh (neon) and the `.scan` scanline overlay.
 *
 * Local-first: we use the codex font STACKS but rely on the SYSTEM fallbacks
 * (Georgia / system-ui / ui-monospace) so the page makes NO network request.
 * <!-- TODO(E12): vendor Fraunces/Newsreader/Sora/JetBrains Mono woff2 into public/fonts -->
 *
 * IMPORTANT: a theme NEVER touches the altitude-filter CSS, the citation hover
 * card, or the floor-plan wiring — those are structural and live in styles.css.
 * Themes only set the tokens those structures read, so the flagship features
 * survive in every theme.
 */

/** A theme is a flat bag of CSS custom properties + metadata. */
export interface Theme {
  id: string;
  name: string;
  /** A short blurb shown in the picker. */
  blurb?: string;
  /** CSS custom properties applied to :root (keys WITHOUT the leading `--`). */
  vars: Record<string, string>;
  /** Optional explicit font stack → applied to `--font-body`/`--font-ui` if present. */
  font?: string;
  /** Coarse layout flavour, surfaced as `data-theme-layout` on <html>. */
  layout?: "book" | "terminal" | "newspaper" | "neon";
}

const STORAGE_KEY = "tome.theme.id";
const CUSTOM_KEY = "tome.theme.custom";

/* Local font stacks — codex faces first, then a guaranteed SYSTEM fallback so
 * nothing is requested over the network. */
const STACK_DISPLAY_SERIF = '"Fraunces", Georgia, "Times New Roman", serif';
const STACK_BODY_SERIF = '"Newsreader", Georgia, "Times New Roman", serif';
const STACK_UI_SANS = '"Sora", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const STACK_MONO =
  '"JetBrains Mono", ui-monospace, "Cascadia Code", "Fira Code", Menlo, Consolas, monospace';

/* ── Preset themes — each fills the FULL token contract ──────────────────────
 * Variables not set here fall back to the :root defaults in styles.css.
 */

/** RETRO — CLI / phosphor. THE DEFAULT. */
const CLI: Theme = {
  id: "cli",
  name: "Retro",
  blurb: "CLI / phosphor — green-on-black, monospace, scanlines.",
  layout: "terminal",
  vars: {
    bg: "#070a07",
    surface: "#0a0f0a",
    "surface-2": "#0e150e",
    "surface-3": "#122012",
    ink: "#b6ff9e",
    "ink-soft": "#7bcf6e",
    "ink-faint": "#3f7a3a",
    accent: "#ffb000",
    "accent-soft": "#1f2a12",
    "accent-2": "#4dff88",
    line: "#1c2e1a",
    "line-soft": "#142413",
    "font-display": STACK_MONO,
    "font-body": STACK_MONO,
    "font-ui": STACK_MONO,
    "font-mono": STACK_MONO,
    tracking: ".02em",
    measure: "66rem",
    radius: "0px",
    "radius-sm": "0px",
    "border-w": "1px",
    shadow: "0 0 0 1px #1c2e1a",
    glow: "0 0 6px rgba(182,255,158,.45)",
    "page-tex":
      "repeating-linear-gradient(0deg,rgba(182,255,158,.04) 0 1px,transparent 1px 3px)",
    scanline: "1",
    "code-key": "#ffb000",
    "code-str": "#4dff88",
    "code-com": "#3f7a3a",
    "code-num": "#9effc2",
    "code-fn": "#e6ff00",
    "code-pln": "#b6ff9e",
  },
};

/** MODERN — Midnight (the codex `:root` default). */
const MIDNIGHT: Theme = {
  id: "midnight",
  name: "Midnight",
  blurb: "Modern — deep navy, serif display, soft blue accent.",
  layout: "book",
  vars: {
    bg: "#0f1420",
    surface: "#161d2e",
    "surface-2": "#1d2740",
    "surface-3": "#243150",
    ink: "#e8edf7",
    "ink-soft": "#9fb0cc",
    "ink-faint": "#5f6f8c",
    accent: "#6ea8fe",
    "accent-soft": "#2a3a5f",
    "accent-2": "#7ee3c2",
    line: "#283451",
    "line-soft": "#1d2740",
    "font-display": STACK_DISPLAY_SERIF,
    "font-body": STACK_BODY_SERIF,
    "font-ui": STACK_UI_SANS,
    "font-mono": STACK_MONO,
    tracking: "0",
    measure: "66rem",
    radius: "14px",
    "radius-sm": "9px",
    "border-w": "1px",
    shadow: "0 18px 50px -12px rgba(0,0,0,.55)",
    glow: "none",
    "page-tex": "none",
    scanline: "0",
    "code-key": "#c792ea",
    "code-str": "#c3e88d",
    "code-com": "#5f6f8c",
    "code-num": "#f78c6c",
    "code-fn": "#82aaff",
    "code-pln": "#c8d4ec",
  },
};

/** FUTURISTIC — Neon. Translucent surfaces + a gradient backdrop mesh + glow. */
const NEON: Theme = {
  id: "neon",
  name: "Neon",
  blurb: "Futuristic — glassy panels, cyan/magenta glow, mesh backdrop.",
  layout: "neon",
  vars: {
    bg: "#07060f",
    surface: "rgba(20,16,40,.55)",
    "surface-2": "rgba(32,24,64,.6)",
    "surface-3": "rgba(46,34,90,.65)",
    ink: "#eef0ff",
    "ink-soft": "#a9a6e0",
    "ink-faint": "#6b66a8",
    accent: "#38f9e4",
    "accent-soft": "rgba(56,249,228,.12)",
    "accent-2": "#ff4dcb",
    line: "rgba(120,100,255,.28)",
    "line-soft": "rgba(120,100,255,.14)",
    "font-display": STACK_UI_SANS,
    "font-body": STACK_UI_SANS,
    "font-ui": STACK_UI_SANS,
    "font-mono": STACK_MONO,
    tracking: ".01em",
    measure: "64rem",
    radius: "10px",
    "radius-sm": "7px",
    "border-w": "1px",
    shadow: "0 0 1px rgba(56,249,228,.6), 0 24px 60px -20px rgba(56,249,228,.25)",
    glow: "0 0 12px rgba(56,249,228,.6)",
    "page-tex": "none",
    scanline: ".5",
    "code-key": "#ff4dcb",
    "code-str": "#7dffd6",
    "code-com": "#6b66a8",
    "code-num": "#ffd166",
    "code-fn": "#38f9e4",
    "code-pln": "#d8dbff",
  },
};

/** MINIMAL — Paper. Warm light newsprint, ink-on-paper serif. */
const PAPER: Theme = {
  id: "paper",
  name: "Minimal",
  blurb: "Minimal — warm paper, ink serif, quiet rules.",
  layout: "newspaper",
  vars: {
    bg: "#f3f1ea",
    surface: "#fbfaf6",
    "surface-2": "#f3f1e8",
    "surface-3": "#ece8dd",
    ink: "#1a1916",
    "ink-soft": "#5a564c",
    "ink-faint": "#9a958a",
    accent: "#b3422f",
    "accent-soft": "#f0e3df",
    "accent-2": "#1a1916",
    line: "#d9d4c7",
    "line-soft": "#e7e3d8",
    "font-display": STACK_DISPLAY_SERIF,
    "font-body": STACK_BODY_SERIF,
    "font-ui": STACK_UI_SANS,
    "font-mono": STACK_MONO,
    tracking: "0",
    measure: "66rem",
    radius: "4px",
    "radius-sm": "3px",
    "border-w": "1px",
    shadow: "none",
    glow: "none",
    "page-tex": "none",
    scanline: "0",
    "code-key": "#9c1b6a",
    "code-str": "#2e6b3e",
    "code-com": "#9a958a",
    "code-num": "#a85a1f",
    "code-fn": "#1d4e89",
    "code-pln": "#2a2722",
  },
};

/** The shipped presets, in picker order (CLI / Retro first = default). */
export const PRESET_THEMES: readonly Theme[] = [CLI, MIDNIGHT, NEON, PAPER];

export const DEFAULT_THEME_ID = CLI.id;

/** Find a preset by id (or undefined). */
export function presetById(id: string): Theme | undefined {
  return PRESET_THEMES.find((t) => t.id === id);
}

/* The full set of token keys we own. Applying a theme clears any token NOT in
 * the incoming theme back to the :root default, so two presets never bleed into
 * each other (e.g. neon's translucent surfaces leaking into paper). */
const TOKEN_KEYS: readonly string[] = Array.from(
  new Set(PRESET_THEMES.flatMap((t) => Object.keys(t.vars))),
);

/**
 * Apply a theme: clear every token we own, then write the theme's values onto
 * `:root` (with the `--` prefix), and stamp `data-theme` / `data-theme-layout`
 * on <html> for any theme-scoped CSS. Setting the font tokens cascades to every
 * element that reads them, so the whole page re-skins with no re-render.
 */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  // Reset owned tokens so a previous theme's value can't linger.
  for (const key of TOKEN_KEYS) {
    if (!(key in theme.vars)) root.style.removeProperty(`--${key}`);
  }
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(`--${key}`, value);
  }
  if (theme.font) {
    root.style.setProperty("--font-body", theme.font);
    root.style.setProperty("--font-ui", theme.font);
  }
  root.setAttribute("data-theme", theme.id);
  root.setAttribute("data-theme-layout", theme.layout ?? "book");
}

/** Persist the chosen theme id (and the full theme if it's a custom/import). */
export function saveThemeChoice(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme.id);
    if (!presetById(theme.id)) {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(theme));
    }
  } catch {
    /* storage unavailable (private mode) — non-fatal, theme still applies */
  }
}

/** Read the persisted theme (preset by id, or a stored custom/import). */
export function loadSavedTheme(): Theme | null {
  try {
    const id = localStorage.getItem(STORAGE_KEY);
    if (!id) return null;
    const preset = presetById(id);
    if (preset) return preset;
    const raw = localStorage.getItem(CUSTOM_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (isTheme(parsed)) return parsed;
    }
  } catch {
    /* corrupt storage — fall back to default */
  }
  return null;
}

/** Structural check for an imported/stored theme. */
export function isTheme(value: unknown): value is Theme {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  return (
    typeof t.id === "string" &&
    typeof t.name === "string" &&
    typeof t.vars === "object" &&
    t.vars !== null &&
    Object.values(t.vars as Record<string, unknown>).every((v) => typeof v === "string")
  );
}

/** Serialize a theme to a downloadable JSON blob (filename + url). */
export function themeToDownload(theme: Theme): { filename: string; url: string } {
  const json = JSON.stringify(theme, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  return { filename: `tome-theme-${theme.id}.json`, url: URL.createObjectURL(blob) };
}

/** Parse an imported theme file's text; throws a friendly error if invalid. */
export function parseImportedTheme(text: string): Theme {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Not valid JSON: ${(err as Error).message}`);
  }
  if (!isTheme(parsed)) {
    throw new Error("That file is not a Tome theme (needs id, name, and vars).");
  }
  return parsed;
}
