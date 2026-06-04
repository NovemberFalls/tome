/**
 * themeSwitcher.ts — the always-available topbar theme switcher.
 *
 * Renders the four presets as a pill group (codex `.themes` style) that applies
 * + persists a theme instantly, in BOTH launcher and static mode and at every
 * step of the flow. Re-skinning is pure token-swapping (themes.ts), so the live
 * book, the altitude filter, and the citation card all survive a switch.
 *
 * `onChange` lets a caller (e.g. the onboarding theme step) keep its own
 * selected-state in sync when the switch is used mid-flow.
 */
import type { Theme } from "./themes.js";
import { PRESET_THEMES, applyTheme, saveThemeChoice, loadSavedTheme, DEFAULT_THEME_ID } from "./themes.js";
import { clear, el } from "./dom.js";

let buttons = new Map<string, HTMLButtonElement>();
const changeListeners = new Set<(t: Theme) => void>();

/** Subscribe to theme changes coming from the switcher. Returns an unsubscribe. */
export function onThemeChange(fn: (t: Theme) => void): () => void {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

/** Reflect the active theme id in the switcher (called after any apply). */
export function reflectActiveTheme(id: string): void {
  for (const [tid, btn] of buttons) {
    const on = tid === id;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-checked", String(on));
  }
}

/**
 * Mount the switcher into `mount`. Applies a theme on click and notifies any
 * listeners. The active pill reflects the currently-saved theme.
 */
export function mountThemeSwitcher(mount: HTMLElement): void {
  clear(mount);
  buttons = new Map();

  const group = el("div", {
    class: "themes",
    role: "radiogroup",
    "aria-label": "Theme",
  });

  const activeId = (loadSavedTheme() ?? null)?.id ?? DEFAULT_THEME_ID;

  for (const theme of PRESET_THEMES) {
    const btn = el(
      "button",
      {
        type: "button",
        class: "theme-pill",
        role: "radio",
        "aria-checked": String(theme.id === activeId),
        "aria-label": `${theme.name} theme`,
        "data-theme-val": theme.id,
      },
      [theme.name],
    ) as HTMLButtonElement;
    btn.addEventListener("click", () => selectTheme(theme));
    buttons.set(theme.id, btn);
    group.append(btn);
  }

  mount.append(group);
  reflectActiveTheme(activeId);
}

/** Apply + persist a theme and broadcast it (used by the pills). */
export function selectTheme(theme: Theme): void {
  applyTheme(theme);
  saveThemeChoice(theme);
  reflectActiveTheme(theme.id);
  for (const fn of changeListeners) fn(theme);
}
