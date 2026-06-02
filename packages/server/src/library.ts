/**
 * Tome library store — the persistent "shelf" of generated books.
 *
 * Unlike Obsidian's one-vault-at-a-time model, Tome lets a user build MANY books
 * and cycle between them on demand. Each book is persisted on disk under a base
 * data dir as its own slug folder:
 *
 *   <dataDir>/library/<slug>/book.tome.json   — the full TomeBundle
 *   <dataDir>/library/<slug>/meta.json         — the lightweight shelf card (BookMeta)
 *
 * The base dir defaults to `$TOME_DATA_DIR` or `~/.tome`, but is INJECTABLE
 * (`LibraryDeps.baseDir`) so tests + the smoke test run against a temp dir and
 * spend nothing.
 *
 * Identity: a shelf entry is keyed by the ABSOLUTE `sourcePath` it was built
 * from. Scanning a folder then narrating the SAME folder updates ONE entry
 * (preserving `createdAt`) rather than creating a duplicate. New folders get a
 * fresh, deduped slug derived from the project name.
 *
 * Node-only (built-ins only): `node:fs/promises`, `node:os`, `node:path`.
 */

import { readFile, writeFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type { TomeBundle } from "@tome/shared";

/** The lightweight shelf card the front-end lists. Keep this shape clean. */
export interface BookMeta {
  /** URL-safe folder name + the key the viewer loads by. */
  slug: string;
  /** Display title (project name, falling back to cover title). */
  title: string;
  /** Where the book came from (`source.ref` — a folder path or repo ref). */
  source: string;
  /** Absolute path on disk the book was built from — the identity key. */
  sourcePath: string;
  /** Dominant language detected by the scan. */
  primaryLanguage: string;
  /** Number of chapters in the book. */
  chapters: number;
  /** True once ANY chapter has been narrated (status === "complete"). */
  narrated: boolean;
  /** Model name stamped into the bundle (e.g. "opus"). */
  model: string;
  /** Model provider (e.g. "claude-cli" | "anthropic"). */
  provider: string;
  /** Quality tier stamped into the bundle. */
  qualityTier: string;
  /**
   * User-applied tags for shelf filtering. Always present (defaults to `[]`).
   * Sanitized on write (trimmed, deduped, empties dropped, length/count capped)
   * and PRESERVED across a re-scan/narrate of the same book. Set via `setTags`.
   */
  tags: string[];
  /** ISO-8601 — when this shelf entry was first created (preserved on update). */
  createdAt: string;
  /** ISO-8601 — when this shelf entry was last written. */
  updatedAt: string;
}

/** Injectable dependencies — chiefly the base data dir, so tests isolate. */
export interface LibraryDeps {
  /**
   * Base data dir. Books live under `<baseDir>/library/<slug>/`. Defaults to
   * `$TOME_DATA_DIR` or `~/.tome` when omitted.
   */
  baseDir?: string;
}

const BUNDLE_FILE = "book.tome.json";
const META_FILE = "meta.json";

/** Max characters per tag (anything longer is truncated). */
const MAX_TAG_LEN = 50;
/** Max number of tags kept per book (the rest are dropped). */
const MAX_TAGS = 50;

/**
 * Normalize a raw tag list into a clean, persistable set:
 *   - coerce to strings, trim whitespace,
 *   - drop empties,
 *   - truncate over-long tags to `MAX_TAG_LEN`,
 *   - case-insensitive dedupe (first spelling wins, order preserved),
 *   - cap the count at `MAX_TAGS`.
 * Non-array / nullish input yields `[]`. Pure (no I/O).
 */
export function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().slice(0, MAX_TAG_LEN);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Resolve the default base data dir from the environment / home directory. */
export function defaultBaseDir(): string {
  return process.env.TOME_DATA_DIR ?? join(homedir(), ".tome");
}

/** The `library/` dir under the (resolved) base data dir. */
function libraryDir(deps?: LibraryDeps): string {
  return join(deps?.baseDir ?? defaultBaseDir(), "library");
}

/**
 * Turn a human name into a lowercase kebab slug, stripped of anything that is
 * not a safe path segment. Strips diacritics' tails conservatively by keeping
 * only `[a-z0-9]` runs joined with `-`. Guarantees a non-empty result.
 *
 *   "Klikor, the Business" → "klikor-the-business"
 *   "  ../weird//name  "    → "weird-name"
 */
export function slugify(name: string): string {
  const slug = (name ?? "")
    .toLowerCase()
    .normalize("NFKD")
    // Drop combining marks (accents) left by NFKD decomposition.
    .replace(/[̀-ͯ]/g, "")
    // Anything that is not a-z/0-9 becomes a separator.
    .replace(/[^a-z0-9]+/g, "-")
    // Collapse + trim separators.
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "book";
}

/**
 * A slug is valid iff it is a single safe path segment: lowercase kebab only,
 * never empty, no separators, no `.`/`..`. Used to reject traversal on
 * load/delete where the slug comes from the outside (a URL).
 */
export function isSafeSlug(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

/** Read+parse a JSON file, returning null if it is missing or malformed. */
async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** True if a chapter has been narrated to completion. */
function isNarrated(bundle: TomeBundle): boolean {
  return (bundle.book?.chapters ?? []).some((c) => c.status === "complete");
}

/**
 * Find the slug of an existing book whose meta records the same absolute
 * `sourcePath`. Returns null if none — i.e. this is a new shelf entry.
 */
async function findSlugBySourcePath(
  sourcePath: string,
  deps?: LibraryDeps,
): Promise<string | null> {
  const metas = await listBooks(deps);
  const hit = metas.find((m) => m.sourcePath === sourcePath);
  return hit ? hit.slug : null;
}

/**
 * Derive a fresh slug from the desired base, deduped against existing slugs:
 *   "klikor" → "klikor", then "klikor-2", "klikor-3", …
 * `taken` is the set of slugs already on the shelf (excluding the one we own).
 */
function dedupeSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Upsert a book onto the shelf, keyed by absolute `sourcePath`.
 *
 * - If an existing entry shares this `sourcePath`, its slug + `createdAt` are
 *   reused (the bundle + meta are overwritten in place).
 * - Otherwise a new deduped slug is derived from the project name (or cover
 *   title) and a fresh entry is created.
 *
 * Returns the written meta. The bundle is written to `book.tome.json`.
 */
export async function saveBook(
  bundle: TomeBundle,
  opts: { sourcePath: string },
  deps?: LibraryDeps,
): Promise<BookMeta> {
  const sourcePath = resolve(opts.sourcePath);
  const libDir = libraryDir(deps);

  // Gather existing slugs once for both reuse + dedup.
  const existing = await listBooks(deps);
  const existingForSource = existing.find((m) => m.sourcePath === sourcePath);

  let slug: string;
  let createdAt: string;
  let tags: string[];
  if (existingForSource) {
    // Same folder → update the one entry; preserve its slug + createdAt + tags.
    slug = existingForSource.slug;
    createdAt = existingForSource.createdAt;
    // PRESERVE user tags across a re-scan/narrate. Old metas may lack the field
    // (back-compat) → sanitize defaults that to [].
    tags = sanitizeTags(existingForSource.tags);
  } else {
    const desired = bundle.project?.name || bundle.book?.cover?.title || "book";
    const taken = new Set(existing.map((m) => m.slug));
    // slugify already strips unsafe chars; dedupe is the only thing left.
    slug = dedupeSlug(slugify(desired), taken);
    createdAt = new Date().toISOString();
    tags = [];
  }

  // Defense in depth: the slug is derived, but never let it escape libDir.
  if (!isSafeSlug(slug)) {
    throw new Error(`refusing to save book with unsafe slug: ${JSON.stringify(slug)}`);
  }

  const now = new Date().toISOString();
  const meta: BookMeta = {
    slug,
    title: bundle.project?.name || bundle.book?.cover?.title || slug,
    source: bundle.source?.ref ?? sourcePath,
    sourcePath,
    primaryLanguage: bundle.project?.primaryLanguage ?? "unknown",
    chapters: bundle.book?.chapters?.length ?? 0,
    narrated: isNarrated(bundle),
    model: bundle.model?.name ?? "unknown",
    provider: bundle.model?.provider ?? "unknown",
    qualityTier: bundle.model?.qualityTier ?? "sketch",
    tags,
    createdAt,
    updatedAt: now,
  };

  const bookDir = join(libDir, slug);
  await mkdir(bookDir, { recursive: true });
  await writeFile(join(bookDir, BUNDLE_FILE), JSON.stringify(bundle, null, 2), "utf8");
  await writeFile(join(bookDir, META_FILE), JSON.stringify(meta, null, 2), "utf8");

  return meta;
}

/**
 * List every book's meta, newest-updated first. A malformed or partial slug dir
 * (missing/unreadable `meta.json`) is tolerated and skipped rather than fatal.
 */
export async function listBooks(deps?: LibraryDeps): Promise<BookMeta[]> {
  const libDir = libraryDir(deps);

  let entries: { name: string; isDir: boolean }[];
  try {
    const dirents = await readdir(libDir, { withFileTypes: true });
    entries = dirents.map((d) => ({ name: d.name, isDir: d.isDirectory() }));
  } catch {
    // No library dir yet → empty shelf.
    return [];
  }

  const metas: BookMeta[] = [];
  for (const entry of entries) {
    if (!entry.isDir || !isSafeSlug(entry.name)) continue;
    const meta = await readJson<BookMeta>(join(libDir, entry.name, META_FILE));
    // Skip malformed/partial dirs; only trust a meta that names a slug.
    if (meta && typeof meta.slug === "string" && typeof meta.updatedAt === "string") {
      // Back-compat: old metas predate `tags` → present them as []. Also
      // sanitize a (possibly hand-edited) on-disk value so callers see a clean
      // string[].
      meta.tags = sanitizeTags(meta.tags);
      metas.push(meta);
    }
  }

  // Newest-updated first.
  metas.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return metas;
}

/**
 * Load a book's full bundle by slug, or null if it does not exist. The slug is
 * validated as a single safe path segment FIRST — a `..`/`a/b` slug is rejected
 * (returns null) so a crafted URL cannot read outside the library dir.
 */
export async function loadBook(slug: string, deps?: LibraryDeps): Promise<TomeBundle | null> {
  if (!isSafeSlug(slug)) return null;
  return readJson<TomeBundle>(join(libraryDir(deps), slug, BUNDLE_FILE));
}

/**
 * Load a book's meta by slug, or null. Same slug validation as `loadBook`.
 */
export async function loadMeta(slug: string, deps?: LibraryDeps): Promise<BookMeta | null> {
  if (!isSafeSlug(slug)) return null;
  return readJson<BookMeta>(join(libraryDir(deps), slug, META_FILE));
}

/**
 * Replace a book's tags. Validates the slug FIRST (a `..`/`a/b` slug returns
 * null, never touching disk outside the library dir), loads the existing meta
 * (null if no such book), sanitizes the incoming tags (trim, dedupe, drop
 * empties, cap length + count), bumps `updatedAt`, and rewrites `meta.json`.
 *
 * Returns the updated meta, or null if the slug is unsafe or the book is
 * missing. Only `meta.json` is touched — the bundle is left untouched.
 */
export async function setTags(
  slug: string,
  tags: string[],
  deps?: LibraryDeps,
): Promise<BookMeta | null> {
  if (!isSafeSlug(slug)) return null;
  const metaPath = join(libraryDir(deps), slug, META_FILE);
  const existing = await readJson<BookMeta>(metaPath);
  if (!existing || typeof existing.slug !== "string") return null;

  const updated: BookMeta = {
    ...existing,
    // Re-default any legacy/missing fields so the rewritten meta is well-formed.
    tags: sanitizeTags(tags),
    updatedAt: new Date().toISOString(),
  };
  await writeFile(metaPath, JSON.stringify(updated, null, 2), "utf8");
  return updated;
}

/**
 * Delete a book's slug dir. Returns true if something was removed, false if the
 * slug is invalid or the dir did not exist. Slug is validated FIRST.
 */
export async function deleteBook(slug: string, deps?: LibraryDeps): Promise<boolean> {
  if (!isSafeSlug(slug)) return false;
  const bookDir = join(libraryDir(deps), slug);
  try {
    // Confirm it exists so we can report an honest boolean.
    await stat(bookDir);
  } catch {
    return false;
  }
  await rm(bookDir, { recursive: true, force: true });
  return true;
}
