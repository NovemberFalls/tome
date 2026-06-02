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

export type MapNodeKind =
  | "branch"
  | "department"
  | "entrypoint"
  | "store"
  | "supplier"
  | "records"
  /**
   * A top-level grouping node in the business overview map. Represents one of
   * the two business divisions: "Frontend" or "Backend". Pillar nodes carry no
   * `chapterId` or `mapId` of their own — they are structural headers only.
   * Branch nodes (the surfaces) reference their pillar via the `pillar` field
   * on `MapNode`; edge kind "contains" connects pillar→branch.
   */
  | "pillar";

export interface MapNode {
  id: string;
  label: string;
  kind: MapNodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  color?: string;
  chapterId?: string;
  surfaceId?: string;
  /**
   * Links this node to a detail map (used by overview branch nodes to drill
   * into their per-branch flow map). Optional — existing maps are unaffected.
   */
  mapId?: string;
  /**
   * Which business pillar this node belongs to. Set on `kind:"branch"` nodes
   * in the overview map so the viewer can group/colour branches without
   * traversing edges. Also set on `kind:"pillar"` nodes themselves (redundant
   * but explicit). Optional for compat with existing bundles.
   */
  pillar?: Pillar;
}

export type MapEdgeKind = "flow" | "supply" | "depends" | "contains";

export interface MapEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  kind?: MapEdgeKind;
}

/** A curated spatial floor-plan — the business map or a per-surface view. */
export interface FloorMap {
  id: string;
  title?: string;
  scope?: "business" | "surface";
  surfaceId?: string;
  nodes: MapNode[];
  edges: MapEdge[];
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
  mapId?: string;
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
  maps?: FloorMap[];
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
  | { type: "map"; map: FloorMap }
  | { type: "graph"; graph: DependencyGraph }
  | { type: "manifest"; manifest: Manifest }
  | { type: "chapter_start"; chapter: Pick<Chapter, "id" | "title" | "businessTitle" | "order" | "surfaceId"> }
  | { type: "citation"; id: string; citation: Citation }
  | { type: "block"; chapterId: string; block: Block }
  | { type: "chapter_done"; id: string; contentHash?: string }
  | { type: "done" }
  | { type: "error"; scope: string; message: string };
