/**
 * The small DETERMINISTIC slice of the business ontology used by the structural
 * scan. Provides the canonical title for the opening chapter and the business
 * lexicon constants consumed by narrate.ts.
 *
 * The old `DIR_TITLE_RULES` / `businessTitleForDir` mapping (dir-name → title)
 * has been removed: the book spine is now derived from the user-journey flow
 * (LLM-discovered or deterministically one-per-surface), not the file tree.
 * Chapter titles come directly from flow step titles, which are user-facing
 * verb phrases, not directory names. No `node:`.
 */

/** Title for the opening / bootstrap chapter — always the first step. */
export const OPENING_TITLE = "Opening for Business";
