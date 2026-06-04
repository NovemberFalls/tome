/**
 * themePicker.ts — step 3 of the launcher flow: pick a layout/theme.
 *
 * Renders the four presets (CLI default first) as live, clickable cards that
 * apply instantly on selection, plus Export (download the active theme JSON) and
 * Import (upload a theme JSON). The selection persists. A "Continue" button
 * advances to the folder picker; the chosen theme stays applied for the session.
 */
import type { Theme } from "./themes.js";
import {
  PRESET_THEMES,
  applyTheme,
  saveThemeChoice,
  themeToDownload,
  parseImportedTheme,
} from "./themes.js";
import { reflectActiveTheme, onThemeChange } from "./themeSwitcher.js";
import { clear, el } from "./dom.js";

export interface ThemePickerOptions {
  /** The currently-active theme id (highlighted). */
  activeId: string;
  /** Called whenever the user selects/imports a theme (already applied). */
  onApply: (theme: Theme) => void;
  /** Called when the user presses Continue. */
  onContinue: (theme: Theme) => void;
}

export function mountThemePicker(mount: HTMLElement, opts: ThemePickerOptions): void {
  let active: Theme =
    PRESET_THEMES.find((t) => t.id === opts.activeId) ?? PRESET_THEMES[0];

  clear(mount);
  mount.hidden = false;

  const card = el("div", { class: "theme-step" });
  card.append(el("p", { class: "step-kicker" }, ["Step 2 · Appearance"]));
  card.append(el("h2", { class: "step-title" }, ["Pick a theme"]));
  card.append(
    el("p", { class: "step-blurb" }, [
      "Themes are data — palette and type, applied as CSS variables. The CLI theme is the default. Your choice is saved and shareable.",
    ]),
  );

  const grid = el("div", { class: "theme-grid", role: "radiogroup", "aria-label": "Theme" });
  const cardEls = new Map<string, HTMLButtonElement>();

  function select(theme: Theme): void {
    active = theme;
    applyTheme(theme);
    saveThemeChoice(theme);
    for (const [id, btn] of cardEls) {
      const on = id === theme.id;
      btn.classList.toggle("selected", on);
      btn.setAttribute("aria-checked", String(on));
    }
    // Keep the always-on topbar switcher pill in sync with this onboarding step.
    reflectActiveTheme(theme.id);
    opts.onApply(theme);
  }

  // If the user uses the always-on topbar switcher during this step, mirror it
  // into the picker (update `active` + the selected card) so Continue is correct.
  const unsubscribe = onThemeChange((theme) => {
    active = theme;
    for (const [id, btn] of cardEls) {
      const on = id === theme.id;
      btn.classList.toggle("selected", on);
      btn.setAttribute("aria-checked", String(on));
    }
  });

  for (const theme of PRESET_THEMES) {
    const btn = el(
      "button",
      {
        type: "button",
        class: "theme-card",
        role: "radio",
        "aria-checked": String(theme.id === active.id),
        "aria-label": `${theme.name} theme`,
      },
      [],
    ) as HTMLButtonElement;
    if (theme.id === active.id) btn.classList.add("selected");

    btn.append(swatch(theme));
    btn.append(el("span", { class: "theme-card-name" }, [theme.name]));
    if (theme.blurb) btn.append(el("span", { class: "theme-card-blurb" }, [theme.blurb]));

    btn.addEventListener("click", () => select(theme));
    cardEls.set(theme.id, btn);
    grid.append(btn);
  }
  card.append(grid);

  // ── Export / Import row ──
  const tools = el("div", { class: "theme-tools" });

  const exportBtn = el("button", { type: "button", class: "btn btn-small" }, [
    "Export theme",
  ]) as HTMLButtonElement;
  exportBtn.addEventListener("click", () => {
    const { filename, url } = themeToDownload(active);
    const a = el("a", { href: url, download: filename }) as HTMLAnchorElement;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  const importInput = el("input", {
    type: "file",
    accept: ".json,application/json",
    class: "theme-import-input",
    style: "display:none",
  }) as HTMLInputElement;
  const importBtn = el("button", { type: "button", class: "btn btn-small" }, [
    "Import theme",
  ]) as HTMLButtonElement;
  const importErr = el("span", { class: "theme-import-err", role: "alert" });
  importBtn.addEventListener("click", () => importInput.click());
  importInput.addEventListener("change", () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file) return;
    void file
      .text()
      .then((text) => {
        const theme = parseImportedTheme(text);
        importErr.textContent = "";
        // Add the imported theme as a card if it's new, then select it.
        if (!cardEls.has(theme.id)) {
          const btn = el(
            "button",
            {
              type: "button",
              class: "theme-card",
              role: "radio",
              "aria-checked": "false",
              "aria-label": `${theme.name} theme (imported)`,
            },
            [swatch(theme), el("span", { class: "theme-card-name" }, [theme.name])],
          ) as HTMLButtonElement;
          btn.addEventListener("click", () => select(theme));
          cardEls.set(theme.id, btn);
          grid.append(btn);
        }
        select(theme);
      })
      .catch((e: unknown) => {
        importErr.textContent = (e as Error).message;
      });
  });

  tools.append(exportBtn, importBtn, importInput, importErr);
  card.append(tools);

  // ── Continue ──
  const continueBtn = el("button", { type: "button", class: "btn btn-primary btn-hero" }, [
    "Continue",
  ]) as HTMLButtonElement;
  continueBtn.addEventListener("click", () => {
    unsubscribe();
    opts.onContinue(active);
  });
  card.append(continueBtn);

  mount.append(card);
}

/** A tiny preview swatch using the theme's own palette. */
function swatch(theme: Theme): HTMLElement {
  const v = theme.vars;
  const box = el("span", { class: "theme-swatch", "aria-hidden": "true" });
  box.style.background = v.paper ?? "#000";
  box.style.color = v.ink ?? "#fff";
  box.style.borderColor = v.rule ?? "#333";
  box.style.fontFamily = v.mono ?? v.sans ?? "monospace";
  const dot = el("span", { class: "theme-swatch-accent" });
  dot.style.background = v.accent ?? "#888";
  const dot2 = el("span", { class: "theme-swatch-accent" });
  dot2.style.background = v.link ?? v["accent-soft"] ?? "#888";
  box.append(el("span", { class: "theme-swatch-aa" }, ["Aa"]), dot, dot2);
  return box;
}
