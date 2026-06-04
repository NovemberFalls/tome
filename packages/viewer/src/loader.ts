/**
 * loader.ts — obtain the `.tome` bundle JSON.
 *
 * Resolution order:
 *   1. `?src=<url>` query param → fetch that URL.
 *   2. default → fetch("./bundle.json") (the shipped fixture).
 * A drag-drop / <input type=file> fallback (see `readBundleFromFile`) lets a
 * user open any `*.tome.json` from disk without a server.
 *
 * NOTE: we import the bundle types **type-only** — tsc erases these, so no bare
 * `@tome/shared` specifier ever reaches the browser. Validation here is a tiny
 * hand-rolled shape check (we deliberately do NOT import the runtime validator).
 */
import type { TomeBundle } from "@tome/shared";

/**
 * Structural sanity check. Covers every top-level field the renderer actually
 * dereferences (`model`, `source`, `project`, `surfaces`, `book.chapters`,
 * `citations`) so a malformed hand-crafted `.tome.json` fails loudly HERE
 * rather than throwing deep inside `renderCover` (which reads
 * `model.qualityTier` / `source.ref`). Engine output always satisfies this.
 */
export function looksLikeBundle(value: unknown): value is TomeBundle {
  const isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null;
  if (!isObj(value)) return false;
  const b = value;
  return (
    typeof b.schemaVersion === "string" &&
    isObj(b.model) &&
    isObj(b.source) &&
    isObj(b.project) &&
    Array.isArray(b.surfaces) &&
    isObj(b.book) &&
    Array.isArray((b.book as Record<string, unknown>).chapters) &&
    isObj(b.citations)
  );
}

function assertBundle(value: unknown, origin: string): TomeBundle {
  if (!looksLikeBundle(value)) {
    throw new Error(
      `The file from ${origin} does not look like a .tome bundle ` +
        `(missing schemaVersion / model / source / project / surfaces / ` +
        `book.chapters / citations).`,
    );
  }
  return value;
}

/** Where should we load from, given the current URL? */
export function bundleSourceUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const src = params.get("src");
    if (src && src.trim().length > 0) return src.trim();
  } catch {
    /* no window (SSR-ish) — fall through */
  }
  return "./bundle.json";
}

/** Fetch + parse + sanity-check the bundle from a URL. */
export async function loadBundle(url = bundleSourceUrl()): Promise<TomeBundle> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) {
    throw new Error(`Failed to fetch bundle from ${url}: HTTP ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as unknown;
  return assertBundle(json, url);
}

/** Read + parse a bundle from a user-selected File (drag-drop or file input). */
export async function readBundleFromFile(file: File): Promise<TomeBundle> {
  const text = await file.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file.name} is not valid JSON: ${(err as Error).message}`);
  }
  return assertBundle(json, file.name);
}
