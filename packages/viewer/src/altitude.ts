/**
 * altitude.ts — the 3-stop altitude slider (exec / contributor / deep).
 *
 * Altitude is *additive filtering*: a chapter is one ordered list of blocks,
 * each carrying `data-level`. Moving the slider only sets
 * `document.body.dataset.tier`; the CSS in styles.css hides every block whose
 * level is above the chosen tier. No reflow, no flicker, no re-render.
 */
import type { Level } from "@tome/shared";
import { el } from "./dom.js";

const TIERS: readonly Level[] = ["exec", "contributor", "deep"];

const LABELS: Record<Level, { name: string; hint: string }> = {
  exec: { name: "Executive", hint: "the through-line" },
  contributor: { name: "Contributor", hint: "+ the mechanics" },
  deep: { name: "Deep internals", hint: "+ line by line" },
};

export function getTier(): Level {
  const t = document.body.dataset.tier as Level | undefined;
  return t && TIERS.includes(t) ? t : "contributor";
}

export function setTier(tier: Level): void {
  document.body.dataset.tier = tier;
}

/** Mount the slider control into `mount`. Returns nothing; wires itself. */
export function mountAltitudeSlider(mount: HTMLElement, initial: Level = "contributor"): void {
  setTier(initial);

  const wrap = el("div", { class: "altitude" });
  const label = el("label", { class: "altitude-label", for: "altitude-range" }, [
    "Altitude",
  ]);

  const range = el("input", {
    type: "range",
    id: "altitude-range",
    class: "altitude-range",
    min: "0",
    max: String(TIERS.length - 1),
    step: "1",
    value: String(TIERS.indexOf(initial)),
    "aria-valuemin": "0",
    "aria-valuemax": String(TIERS.length - 1),
    list: "altitude-stops",
  }) as HTMLInputElement;

  const datalist = el("datalist", { id: "altitude-stops" });
  TIERS.forEach((t, i) => {
    datalist.append(el("option", { value: String(i), label: LABELS[t].name }));
  });

  const readout = el("div", { class: "altitude-readout", "aria-live": "polite" });

  const ticks = el("div", { class: "altitude-ticks", "aria-hidden": "true" });
  TIERS.forEach((t) => {
    ticks.append(el("span", { class: "altitude-tick" }, [LABELS[t].name]));
  });

  function sync(): void {
    const idx = Math.min(Math.max(Number(range.value), 0), TIERS.length - 1);
    const tier = TIERS[idx];
    setTier(tier);
    range.setAttribute("aria-valuenow", String(idx));
    range.setAttribute("aria-valuetext", LABELS[tier].name);
    readout.textContent = `${LABELS[tier].name} — ${LABELS[tier].hint}`;
  }

  range.addEventListener("input", sync);
  range.addEventListener("change", sync);

  wrap.append(label, range, ticks, datalist, readout);
  mount.append(wrap);
  sync();
}
