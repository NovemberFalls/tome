/**
 * Tiny POSIX path utilities — pure JS over `/`, no `node:path`.
 *
 * The engine works entirely in POSIX relPaths (the walk normalises platform
 * separators to `/` once, at the only place a native separator can appear), so
 * core only ever needs `/`-based joining/splitting. This keeps every core
 * module browser-safe. `cli.ts` (Node-only) may still use `node:path`.
 *
 * Semantics match `node:path/posix` for the inputs the engine produces:
 * relative, `/`-separated, no Windows drive letters. `..`/`.` are collapsed.
 */

/** Join segments with `/`, collapsing `.`/`..` and redundant separators. */
export function join(...parts: string[]): string {
  const joined = parts.filter((p) => p.length > 0).join("/");
  if (joined === "") return ".";
  return normalize(joined);
}

/**
 * Normalise a POSIX path: collapse `//`, resolve `.` and `..` segments. A
 * leading `/` is preserved; a trailing `/` is dropped (except the root). An
 * empty result becomes `.`.
 */
function normalize(p: string): string {
  if (p === "") return ".";
  const isAbsolute = p.startsWith("/");
  const segments = p.split("/");
  const out: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") {
        out.pop();
      } else if (!isAbsolute) {
        out.push("..");
      }
      // For absolute paths, `..` above root is discarded (matches posix).
      continue;
    }
    out.push(seg);
  }
  const body = out.join("/");
  if (isAbsolute) return "/" + body;
  return body === "" ? "." : body;
}

/** Directory portion of a path (everything before the last `/`). */
export function dirname(p: string): string {
  const norm = stripTrailingSlash(p);
  const i = norm.lastIndexOf("/");
  if (i === -1) return ".";
  if (i === 0) return "/";
  return norm.slice(0, i);
}

/** Final path segment; if `ext` is given and matches, it is removed. */
function basename(p: string, ext?: string): string {
  const norm = stripTrailingSlash(p);
  const i = norm.lastIndexOf("/");
  const base = i === -1 ? norm : norm.slice(i + 1);
  if (ext && base !== ext && base.endsWith(ext)) {
    return base.slice(0, base.length - ext.length);
  }
  return base;
}

/** Extension including the dot (e.g. `.ts`), or `""` if none. */
export function extname(p: string): string {
  const base = basename(p);
  const dot = base.lastIndexOf(".");
  // A leading dot (dotfile) or no dot → no extension.
  if (dot <= 0) return "";
  return base.slice(dot);
}

function stripTrailingSlash(p: string): string {
  if (p.length > 1 && p.endsWith("/")) return p.replace(/\/+$/, "");
  return p;
}
