/**
 * TypeScript types for the `.tome` bundle — the contract between the Tome
 * engine (producer) and viewer (consumer).
 *
 * These mirror `schema/tome-bundle.schema.json` (JSON Schema draft-07) and
 * `docs/BUNDLE_SCHEMA.md`. The JSON Schema remains the source of truth for
 * machine validation; these types are the source of truth for code. Keep them
 * in lockstep — `validate.ts` checks the same referential invariants the
 * zero-dep `scripts/validate-bundle.mjs` checks.
 */

export const SCHEMA_VERSION = "1.0" as const;

export type Level = "exec" | "contributor" | "deep";
/** Reading order of altitudes — index = how much detail is revealed. */
export const LEVEL_ORDER: readonly Level[] = ["exec", "contributor", "deep"];

export type QualityTier = "sketch" | "standard" | "high" | "opus-grade";
export type SourceType = "folder" | "github";
export type ChapterStatus = "pending" | "generating" | "complete";
export type BlockType =
  | "heading"
  | "prose"
  | "mermaid"
  | "callout"
  | "code"
  | "table";
export type CalloutKind = "note" | "why" | "warning" | "tip" | "cite";
export type ProvenanceType = "comment" | "git" | "inferred" | "unknown";

export interface Generator {
  name: string;
  version: string;
  /** ISO-8601 date-time. */
  generatedAt: string;
}

export interface ModelStamp {
  provider: string;
  name: string;
  qualityTier: QualityTier;
}

export interface SourceStamp {
  type: SourceType;
  ref: string;
  commit?: string | null;
  branch?: string | null;
  dirty?: boolean;
}

export interface ProjectInfo {
  name: string;
  summary?: string;
  analogy: "business";
  primaryLanguage: string;
  languages?: string[];
  surfaceCount?: number;
}

export interface EntryPoint {
  file: string;
  symbol?: string | null;
}

/**
 * Business pillar: the two high-level divisions every business has. Frontend
 * surfaces face the customer (app, website, extension). Backend surfaces run
 * the operations (service, API, integration). Every surface belongs to exactly
 * one pillar; the classification is deterministic (no LLM).
 */
export type Pillar = "frontend" | "backend";

/** One "branch" of the business — a single entry point / deployable surface. */
export interface Surface {
  id: string;
  name: string;
  role?: string;
  /** Which business division this surface belongs to. Optional for compat. */
  pillar?: Pillar;
  path?: string;
  language?: string;
  entryPoints: EntryPoint[];
  chapterIds?: string[];
}

export interface Provenance {
  type: ProvenanceType;
  /** e.g. "server.js:243" or "commit a3f1c". */
  ref?: string;
}

/**
 * A single unit of a chapter. `type` selects which optional fields are used;
 * `level` gates visibility behind the altitude slider (shown when reader tier ≥
 * this). `id` is stable (path-style, e.g. "ch-02/b07") so annotations survive
 * regeneration.
 */
export interface Block {
  id: string;
  type: BlockType;
  level: Level;
  contentHash?: string;

  // heading
  text?: string;
  depth?: number;

  // prose / table — markdown (prose may embed `[label](tome:cite/<id>)` markers)
  markdown?: string;

  // mermaid
  diagram?: string;

  // callout
  kind?: CalloutKind;
  title?: string;
  provenance?: Provenance;

  // code exhibit
  citationId?: string;
  language?: string;
  code?: string;
  caption?: string;

  /** Escape hatch: per-level prose overrides keyed by level. */
  variants?: Partial<Record<Level, string>>;
}

export interface Chapter {
  id: string;
  surfaceId?: string;
  order: number;
  title?: string;
  businessTitle: string;
  status: ChapterStatus;
  contentHash?: string;
  blocks: Block[];
  citationIds?: string[];
}

export interface Citation {
  file: string;
  startLine: number;
  endLine: number;
  symbol?: string | null;
  language?: string;
  snippetStartLine?: number;
  snippet: string;
  commit?: string | null;
}

/**
 * One step in the customer's journey through the product — the FLOW lens, and
 * the navigational spine of the book. Steps are ordered: what the user does,
 * in sequence (e.g. "Launch the app" → "Pair your phone" → "Create a profile").
 *
 * A user journey cannot be derived from the file tree, so steps are LLM-derived.
 * Each step ties the three lenses together:
 *   - `chapterId`    → the NARRATIVE chapter telling this step's story.
 *   - `citationIds`  → the real code (file:line) that implements the step.
 *   - `graphNodeIds` → the DEPENDENCY drill-in: graph nodes this step exercises.
 *
 * The bundle carries pure semantics (no x/y geometry); the viewer lays steps
 * out from `order`, so the journey re-flows responsively.
 */
export interface FlowStep {
  id: string;
  /** Journey position, 0-based and contiguous. */
  order: number;
  /** User-facing verb phrase, e.g. "Create a profile". */
  title: string;
  /** One-line, user-facing summary of what happens in this step. */
  summary?: string;
  /** The narrative chapter that tells this step's story. */
  chapterId: string;
  /** Which surface/branch this step primarily belongs to. */
  surfaceId?: string;
  /** Citations proving the code path that implements this step. */
  citationIds?: string[];
  /** Dependency-graph node ids (files/modules) this step exercises. */
  graphNodeIds?: string[];
}

export type GraphNodeType = "module" | "file" | "service" | "package";

export interface GraphNode {
  id: string;
  label?: string;
  type: GraphNodeType;
  surfaceId?: string;
  metrics?: {
    loc?: number;
    fanIn?: number;
    fanOut?: number;
  };
}

export type GraphEdgeType = "import" | "call" | "depends";

export interface GraphEdge {
  from: string;
  to: string;
  type: GraphEdgeType;
  weight?: number;
}

export interface DependencyGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export type Confidence = "high" | "medium" | "low";

export interface ManifestDependency {
  name: string;
  version?: string | null;
  importedAs?: string[];
  /** `file:line` evidence proving the dependency (esp. for reconstructed ones). */
  evidence?: string[];
  confidence?: Confidence;
}

export interface Manifest {
  surfaceId?: string;
  ecosystem: string;
  /** false ⇒ this manifest was reconstructed from imports. */
  existed: boolean;
  path?: string;
  dependencies: ManifestDependency[];
}

export interface GlossaryEntry {
  term: string;
  businessTerm?: string;
  definition: string;
}

export interface OutlineNode {
  title: string;
  chapterId?: string;
  children?: OutlineNode[];
}

export interface Cover {
  title: string;
  blurb?: string;
}

export interface Book {
  cover: Cover;
  chapters: Chapter[];
}

/** The complete `.tome` bundle. */
export interface TomeBundle {
  schemaVersion: typeof SCHEMA_VERSION;
  generator: Generator;
  model: ModelStamp;
  source: SourceStamp;
  project: ProjectInfo;
  surfaces: Surface[];
  book: Book;
  citations: Record<string, Citation>;
  /**
   * The customer-journey spine — the FLOW lens and the book's home view.
   * Ordered steps; each links to its narrative chapter and the code that
   * implements it. This is the navigational backbone (replaces the old
   * import-graph floor-plan as the landing view).
   */
  flow?: FlowStep[];
  graph?: DependencyGraph;
  manifests?: Manifest[];
  glossary?: GlossaryEntry[];
  outline?: OutlineNode[];
}

// ── Streaming event protocol (`.tome.ndjson`) ──────────────────────────────
// The snapshot bundle is the fold of these events.

export type TomeEvent =
  | { type: "meta"; project: ProjectInfo; model: ModelStamp; source: SourceStamp; generator: Generator }
  | { type: "surface"; surface: Surface }
  | { type: "flow"; flow: FlowStep[] }
  | { type: "graph"; graph: DependencyGraph }
  | { type: "manifest"; manifest: Manifest }
  | { type: "chapter_start"; chapter: Pick<Chapter, "id" | "title" | "businessTitle" | "order" | "surfaceId"> }
  | { type: "citation"; id: string; citation: Citation }
  | { type: "block"; chapterId: string; block: Block }
  | { type: "chapter_done"; id: string; contentHash?: string }
  | { type: "done" }
  | { type: "error"; scope: string; message: string };
