/**
 * Heuristic import extraction for JS/TS. Deterministic, no LLM, no `node:`.
 *
 * The extraction sits behind an `ImportParser` interface so a real tree-sitter
 * WASM parser can replace `HeuristicParser` later without touching any caller.
 *
 * TODO(E1.12): tree-sitter WASM parser — swap in a `TreeSitterParser`
 * implementing `ImportParser` for exact (non-regex) import resolution.
 */

import { dirname, join } from "./path.js";

/** One raw import specifier found in a source file. */
export interface RawImport {
  /** The literal module specifier as written (e.g. "./foo" or "express"). */
  spec: string;
  /** 1-based line number where the import appears. */
  line: number;
}

/** Pluggable import extractor. Heuristic today, tree-sitter tomorrow. */
export interface ImportParser {
  /** True if this parser handles a file (by language id). */
  handles(language: string): boolean;
  /** Extract import specifiers from `src` (the file's text). */
  extract(relPath: string, src: string, language: string): RawImport[];
}

const JS_TS_LANGS = new Set(["typescript", "javascript"]);

/**
 * Regex-based JS/TS import extractor. Catches the four shapes that cover the
 * overwhelming majority of real code:
 *   - `import ... from "x"`  / bare `import "x"`
 *   - `export ... from "x"`
 *   - `require("x")`
 *   - dynamic `import("x")`
 *
 * It is line-oriented so we can attach an accurate line number to each hit.
 * String content inside comments can produce a rare false positive; that is an
 * acceptable trade for a deterministic, dependency-free pass (tree-sitter will
 * remove it in E1.12).
 */
export class HeuristicParser implements ImportParser {
  // `import x from "spec"`, `import "spec"`, `export {…} from "spec"`
  private static readonly FROM_RE =
    /(?:^|[\s;])(?:import|export)\b[^'"`\n]*?\bfrom\s*['"]([^'"]+)['"]/;
  private static readonly BARE_IMPORT_RE = /(?:^|[\s;])import\s*['"]([^'"]+)['"]/;
  // `require("spec")` and dynamic `import("spec")` — may appear mid-line.
  private static readonly CALL_RE = /\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

  handles(language: string): boolean {
    return JS_TS_LANGS.has(language);
  }

  extract(_relPath: string, src: string, _language: string): RawImport[] {
    const out: RawImport[] = [];
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const lineNo = i + 1;

      const fromMatch = HeuristicParser.FROM_RE.exec(line);
      if (fromMatch?.[1]) out.push({ spec: fromMatch[1], line: lineNo });

      // bare `import "x"` (no `from`) — only if the `from` form didn't match.
      if (!fromMatch) {
        const bare = HeuristicParser.BARE_IMPORT_RE.exec(line);
        if (bare?.[1]) out.push({ spec: bare[1], line: lineNo });
      }

      HeuristicParser.CALL_RE.lastIndex = 0;
      let call: RegExpExecArray | null;
      while ((call = HeuristicParser.CALL_RE.exec(line)) !== null) {
        if (call[1]) out.push({ spec: call[1], line: lineNo });
      }
    }
    return out;
  }
}

export type ImportKind = "relative" | "bare" | "builtin";

export interface ClassifiedImport extends RawImport {
  kind: ImportKind;
  /**
   * For a relative import: the resolved in-repo target relPath, or null if it
   * couldn't be resolved to a walked file. For bare/builtin: null.
   */
  resolved: string | null;
  /**
   * For a bare import: the distribution/package name (scope + first segment).
   * For relative/builtin: null.
   */
  packageName: string | null;
}

/** Node builtins we recognise so they aren't mistaken for npm packages. */
const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "cluster", "console", "crypto", "dgram",
  "dns", "domain", "events", "fs", "http", "http2", "https", "net", "os",
  "path", "perf_hooks", "process", "punycode", "querystring", "readline",
  "repl", "stream", "string_decoder", "timers", "tls", "tty", "url", "util",
  "v8", "vm", "worker_threads", "zlib",
]);

/** Is a specifier relative (`.` / `..`) rather than a bare package? */
export function isRelative(spec: string): boolean {
  return spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..";
}

/**
 * Reduce a bare specifier to its distribution name:
 *   "lodash/fp"        → "lodash"
 *   "@scope/pkg/sub"   → "@scope/pkg"
 *   "node:fs"          → "fs"  (handled as builtin upstream)
 */
export function distributionName(spec: string): string {
  let s = spec;
  if (s.startsWith("node:")) s = s.slice("node:".length);
  if (s.startsWith("@")) {
    const parts = s.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : s;
  }
  return s.split("/")[0] ?? s;
}

/**
 * Classify + resolve a single raw import.
 *
 * @param fromRel   relPath of the importing file (POSIX).
 * @param raw       the extracted import.
 * @param fileSet   set of all in-repo relPaths (POSIX) for resolution.
 */
export function classifyImport(
  fromRel: string,
  raw: RawImport,
  fileSet: ReadonlySet<string>,
): ClassifiedImport {
  const spec = raw.spec;

  if (spec.startsWith("node:") || NODE_BUILTINS.has(spec)) {
    return { ...raw, kind: "builtin", resolved: null, packageName: null };
  }

  if (isRelative(spec)) {
    const resolved = resolveRelative(fromRel, spec, fileSet);
    return { ...raw, kind: "relative", resolved, packageName: null };
  }

  return {
    ...raw,
    kind: "bare",
    resolved: null,
    packageName: distributionName(spec),
  };
}

/** Candidate extensions / index files tried when resolving a relative import. */
const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];
const INDEX_FILES = RESOLVE_EXTS.map((e) => `index${e}`);

/**
 * Resolve a relative specifier against the importing file's directory, trying
 * the file directly, then with each candidate extension, then as a directory
 * with an index file. Returns the matched in-repo relPath or null.
 */
export function resolveRelative(
  fromRel: string,
  spec: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const baseDir = dirname(fromRel);
  // Strip a trailing ".js"/".jsx"/... that NodeNext-style code writes for TS.
  const specNoExt = stripJsExt(spec);
  const targetBase = join(baseDir, specNoExt);

  // 1. exact (already had an extension that exists in-repo)
  const exact = join(baseDir, spec);
  if (fileSet.has(exact)) return exact;

  // 2. targetBase + each extension
  for (const ext of RESOLVE_EXTS) {
    const cand = `${targetBase}${ext}`;
    if (fileSet.has(cand)) return cand;
  }

  // 3. directory index
  for (const idx of INDEX_FILES) {
    const cand = join(targetBase, idx);
    if (fileSet.has(cand)) return cand;
  }

  return null;
}

/** TS code under NodeNext writes `./foo.js` for `foo.ts`; normalise that. */
function stripJsExt(spec: string): string {
  const m = /\.(js|jsx|mjs|cjs)$/.exec(spec);
  return m ? spec.slice(0, -m[0].length) : spec;
}
