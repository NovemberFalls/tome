/**
 * The small DETERMINISTIC slice of the business ontology used by the structural
 * scan to pick a `businessTitle` for a chapter from a directory name.
 *
 * This is NOT narration — it is a fixed lookup table. The full lexicon lives in
 * docs/BUSINESS_ONTOLOGY.md; we only need title mapping here. We never invent
 * prose or a "why" from this table. No `node:`.
 */

/** Ordered rules: first matching keyword (substring) wins. */
const DIR_TITLE_RULES: ReadonlyArray<{ match: RegExp; title: string }> = [
  { match: /\b(auth|security|guard|login|session|permission)\b/i, title: "The Bouncer" },
  { match: /\b(db|database|models?|schema|store|stores|persistence|entities)\b/i, title: "The Records Room" },
  { match: /\b(routes?|router|handlers?|controllers?|endpoints?|api)\b/i, title: "The Order Desk" },
  { match: /\b(services?|workers?|jobs?|tasks?|queue|queues)\b/i, title: "The Workers" },
  { match: /\b(config|settings|constants|env)\b/i, title: "The Policy Manual" },
  { match: /\b(middleware|interceptors?)\b/i, title: "The Front Desk" },
  { match: /\b(utils?|helpers?|lib|common|shared)\b/i, title: "The Supply Closet" },
  { match: /\b(cli|bin|commands?)\b/i, title: "The Front Desk" },
  { match: /\b(client|api-client|integrations?|providers?|adapters?)\b/i, title: "The Suppliers" },
  { match: /\b(logging|logger|errors?|monitoring|telemetry)\b/i, title: "The Complaint Desk" },
];

/** Title for the opening / bootstrap chapter of a surface. */
export const OPENING_TITLE = "Opening for Business";

/**
 * Map a directory name to a business title. Returns a neutral title derived
 * from the dir name when no rule matches — never invents flavour text.
 */
export function businessTitleForDir(dirName: string): string {
  for (const rule of DIR_TITLE_RULES) {
    if (rule.match.test(dirName)) return rule.title;
  }
  // Neutral fallback: "The <Dirname> Department".
  const pretty = titleCase(dirName.replace(/[-_]+/g, " ").trim());
  return pretty ? `The ${pretty} Department` : "A Department";
}

function titleCase(s: string): string {
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
