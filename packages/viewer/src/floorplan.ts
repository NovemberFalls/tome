/**
 * floorplan.ts — render a curated FloorMap as the landing view.
 *
 * Nodes carry absolute `x,y,w,h` in an arbitrary coordinate space (can be
 * negative). We compute the bounding box, normalize to (0,0), pad, and render
 * into an SVG `viewBox` so it always fits regardless of the source coordinates.
 * Edges are SVG lines (optionally labelled). A node with a `chapterId` is
 * clickable / keyboard-activatable → scrolls to that chapter (via layout.ts
 * delegation). A node with a `mapId` drills into that detail map (handled here
 * with a delegated listener on the mount element).
 *
 * Map navigation state:
 *   currentMapId  — the map currently rendered (set by caller or drill-in click)
 *   overviewMapId — the overview / business map id (used for the back control)
 * Both are scoped to the module so the delegated listener survives re-renders.
 *
 * Pillar grouping (business/overview map):
 *   "pillar" nodes are structural headers (no chapterId/mapId, not clickable).
 *   "contains" edges connect pillar→branch for grouping — drawn subtly or
 *   skipped in favour of the visual column-band treatment.
 *   Backward-compat: maps with no pillar nodes render as flat lists.
 */
import type { FloorMap, MapNode, MapNodeKind, TomeBundle } from "@tome/shared";
import { clear, el } from "./dom.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const PAD = 48;

/** Horizontal padding inside a node box for label text (each side). */
const LABEL_PAD = 10;
/** Minimum readable font size for auto-scaled labels. */
const LABEL_MIN_FONT = 10;
/** Normal label font size (fp-label-main). */
const LABEL_MAIN_FONT = 17;
/** Pillar header font size. */
const PILLAR_FONT = 20;

/* ── module-level nav state ─────────────────────────────────────────────── */

/** The id of the map currently shown in the floorplan mount. */
let currentMapId: string | null = null;
/** The id of the overview/business map (= cover.mapId or first map). */
let overviewMapId: string | null = null;
/** Reference to the mount element so the delegated listener can re-render. */
let mountRef: HTMLElement | null = null;
/** Reference to the bundle so the delegated listener can re-render. */
let bundleRef: TomeBundle | null = null;

/* ── kind → display label ───────────────────────────────────────────────── */

const KIND_LABELS: Partial<Record<MapNodeKind, string>> = {
  entrypoint: "ENTRANCE",
  department: "DEPARTMENT",
  branch: "BRANCH",
  store: "STORE",
  supplier: "SUPPLIER",
  records: "RECORDS",
  // "pillar" intentionally omitted — pillar nodes render as section headers,
  // not with a small kind tag. The label IS the header.
};

function kindLabel(kind: MapNodeKind): string {
  return KIND_LABELS[kind] ?? kind.toUpperCase();
}

/* ── SVG helpers ────────────────────────────────────────────────────────── */

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

interface Bounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

function computeBounds(nodes: MapNode[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  if (!isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 100;
    maxY = 100;
  }
  return { minX, minY, width: maxX - minX, height: maxY - minY };
}

function centerOf(n: MapNode, b: Bounds): { cx: number; cy: number } {
  return {
    cx: n.x - b.minX + PAD + n.w / 2,
    cy: n.y - b.minY + PAD + n.h / 2,
  };
}

/* ── label auto-fit helpers ─────────────────────────────────────────────── */

/**
 * Soft-wrap a label string into at most 2 lines for a given box width.
 * Splits first on explicit "\n", then tries to split a long single-line label
 * at a natural break (space, or hyphen) near the midpoint.
 *
 * The caller also applies textLength+lengthAdjust as a hard backstop so the
 * rendered text can never exceed the inner box width.
 */
function wrapLabel(label: string, boxWidth: number): string[] {
  // If the label already has an explicit newline, honour it.
  if (label.includes("\n")) {
    return label.split("\n").slice(0, 2);
  }

  // Estimate character capacity per line based on typical glyph width (~9px at
  // 17px font). This is a heuristic; textLength is the hard backstop.
  const innerWidth = boxWidth - LABEL_PAD * 2;
  const charsPerLine = Math.floor(innerWidth / 9);

  if (label.length <= charsPerLine) {
    return [label];
  }

  // Try to split at the last space before the midpoint.
  const mid = Math.ceil(label.length / 2);
  let splitIdx = -1;

  // Search around midpoint for a space or hyphen
  for (let i = mid; i >= 1; i--) {
    if (label[i] === " " || label[i] === "-") {
      splitIdx = i;
      break;
    }
  }
  if (splitIdx === -1) {
    // Try searching forward from midpoint
    for (let i = mid + 1; i < label.length - 1; i++) {
      if (label[i] === " " || label[i] === "-") {
        splitIdx = i;
        break;
      }
    }
  }

  if (splitIdx !== -1) {
    const breakChar = label[splitIdx];
    // Keep the hyphen at end of line 1; drop spaces
    const line1 = breakChar === "-" ? label.slice(0, splitIdx + 1) : label.slice(0, splitIdx);
    const line2 = label.slice(splitIdx + 1);
    return [line1.trim(), line2.trim()].filter(Boolean);
  }

  // No break point found — return as single line (textLength will compress it)
  return [label];
}

/**
 * Compute the font size for a label line given the node width and line length.
 * Applies a scale-down for very long lines, floored at LABEL_MIN_FONT.
 * The SVG textLength attribute is the real backstop; this just helps readability.
 */
function fitFontSize(text: string, boxWidth: number, nominalSize: number): number {
  const innerWidth = boxWidth - LABEL_PAD * 2;
  // Approximate: each char is ~0.55× the font size in width
  const estimatedWidth = text.length * nominalSize * 0.55;
  if (estimatedWidth <= innerWidth) return nominalSize;
  const scaled = Math.floor((innerWidth / estimatedWidth) * nominalSize);
  return Math.max(scaled, LABEL_MIN_FONT);
}

/**
 * Append a fitted multi-line label (up to 2 lines) to an SVG <text> element.
 * Applies textLength + lengthAdjust="spacingAndGlyphs" on each tspan as a hard
 * backstop so text never exceeds the node's inner box width.
 *
 * @param textEl     The SVG <text> element to populate
 * @param lines      Pre-wrapped lines (1 or 2)
 * @param cx         Center-x of the node in SVG coordinates
 * @param cy         Center-y for the first line
 * @param boxWidth   Node width (used to compute max textLength)
 * @param nominalSize The desired font size (before scaling)
 * @param mainClass  CSS class for line 1
 * @param subClass   CSS class for line 2 (or null to use mainClass for both)
 */
function appendFittedLines(
  textEl: SVGTextElement,
  lines: string[],
  cx: number,
  cy: number,
  boxWidth: number,
  nominalSize: number,
  mainClass: string,
  subClass: string | null,
): void {
  const innerWidth = boxWidth - LABEL_PAD * 2;
  // Vertical offset between lines based on font size
  const lineHeight = Math.max(nominalSize + 2, 16);

  lines.forEach((ln, i) => {
    const fontSize = fitFontSize(ln, boxWidth, nominalSize);
    const maxW = Math.max(innerWidth, 10);
    // Estimated rendered width at the (possibly reduced) font size
    const estimatedW = ln.length * fontSize * 0.55;
    const useTextLength = estimatedW > maxW;

    const tspan = svg("tspan", {
      x: String(cx),
      dy: i === 0 ? "0" : String(lineHeight),
      class: i === 0 ? mainClass : (subClass ?? mainClass),
      "font-size": String(fontSize),
    });
    if (useTextLength) {
      tspan.setAttribute("textLength", String(maxW));
      tspan.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    tspan.textContent = ln;
    textEl.append(tspan);
  });
}

/* ── pillar grouping helpers ─────────────────────────────────────────────── */

/**
 * Detect whether a map has a 2-level taxonomy (pillar + branch nodes).
 * Returns true when at least one "pillar" kind node is present.
 */
function hasPillars(map: FloorMap): boolean {
  return map.nodes.some((n) => n.kind === "pillar");
}

/**
 * For each pillar node, compute the bounding SVG rect that covers it and all
 * branch nodes in the same pillar column. Used to draw the subtle column band.
 */
interface PillarBand {
  pillarNode: MapNode;
  /** SVG-space rectangle for the column band (normalized + padded). */
  svgX: number;
  svgY: number;
  svgW: number;
  svgH: number;
}

function computePillarBands(map: FloorMap, b: Bounds): PillarBand[] {
  const bands: PillarBand[] = [];
  const pillarNodes = map.nodes.filter((n) => n.kind === "pillar");

  for (const pn of pillarNodes) {
    // Find all branch nodes that share this pillar (by pillar field or by column x).
    const branches = map.nodes.filter(
      (n) => n.kind === "branch" && n.pillar === pn.pillar,
    );

    // Compute a rectangle that encloses the pillar header and all its branches.
    // Add a 16px horizontal margin and 16px vertical margin.
    const BAND_MARGIN = 16;
    const allInColumn = [pn, ...branches];
    let colMinX = Infinity;
    let colMinY = Infinity;
    let colMaxX = -Infinity;
    let colMaxY = -Infinity;
    for (const n of allInColumn) {
      colMinX = Math.min(colMinX, n.x);
      colMinY = Math.min(colMinY, n.y);
      colMaxX = Math.max(colMaxX, n.x + n.w);
      colMaxY = Math.max(colMaxY, n.y + n.h);
    }

    const svgX = colMinX - b.minX + PAD - BAND_MARGIN;
    const svgY = colMinY - b.minY + PAD - BAND_MARGIN;
    const svgW = colMaxX - colMinX + BAND_MARGIN * 2;
    const svgH = colMaxY - colMinY + BAND_MARGIN * 2;

    bands.push({ pillarNode: pn, svgX, svgY, svgW, svgH });
  }
  return bands;
}

/* ── internal map render (shared) ───────────────────────────────────────── */

function renderMap(mount: HTMLElement, bundle: TomeBundle, mapId: string): void {
  clear(mount);

  const maps = bundle.maps ?? [];
  const overviewId = overviewMapId ?? bundle.book.cover.mapId ?? maps[0]?.id ?? null;
  const map: FloorMap | undefined = maps.find((m) => m.id === mapId) ?? maps[0];

  if (!map) {
    mount.append(
      el("p", { class: "floorplan-empty" }, ["No floor plan available in this bundle."]),
    );
    return;
  }

  currentMapId = map.id;

  /* ── header ─────────────────────────────────────────────────────────── */

  const heading = el("div", { class: "floorplan-head" });

  // Back control: shown when we are on a detail map (not the overview).
  const isDetail = overviewId !== null && map.id !== overviewId;
  if (isDetail && overviewId) {
    const overviewMap = maps.find((m) => m.id === overviewId);
    const overviewTitle = overviewMap?.title ?? "Overview";
    const back = el(
      "button",
      {
        class: "fp-back-btn",
        type: "button",
        "aria-label": `Back to ${overviewTitle}`,
        "data-mapid": overviewId,
      },
      [`← ${overviewTitle}`],
    );
    heading.append(back);
  }

  heading.append(el("h2", { class: "floorplan-title" }, [map.title ?? "Floor plan"]));

  const hintText = isDetail
    ? "Click a node to jump to its chapter."
    : "Click a branch to drill into its dependency flow.";
  heading.append(el("p", { class: "floorplan-hint" }, [hintText]));
  mount.append(heading);

  /* ── SVG viewport ───────────────────────────────────────────────────── */

  const b = computeBounds(map.nodes);
  const vbW = b.width + PAD * 2;
  const vbH = b.height + PAD * 2;

  const root = svg("svg", {
    class: "floorplan-svg",
    viewBox: `0 0 ${vbW} ${vbH}`,
    role: "img",
    "aria-label": map.title ?? "Floor plan",
    preserveAspectRatio: "xMidYMid meet",
  });
  // An inline SVG with a viewBox carries no intrinsic size; with
  // `width:100%; height:auto` it collapses to ~0px tall and the business map is
  // invisible. Give it the viewBox's aspect ratio so `width:100%` derives a
  // real, visible height. `aspect-ratio` is honoured by all current browsers;
  // the CSS still bounds it (min/max-height) so tall/short maps stay sensible.
  root.style.aspectRatio = `${vbW} / ${vbH}`;

  // Arrow marker for dependency edges.
  const defs = svg("defs");
  const marker = svg("marker", {
    id: "fp-arrow",
    viewBox: "0 0 10 10",
    refX: "9",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto-start-reverse",
  });
  marker.append(svg("path", { d: "M 0 0 L 10 5 L 0 10 z", class: "fp-arrowhead" }));
  defs.append(marker);
  root.append(defs);

  const nodeById = new Map(map.nodes.map((n) => [n.id, n]));

  /* ── pillar column bands (background layer, overview maps only) ─────── */

  const mapHasPillars = hasPillars(map);
  if (mapHasPillars) {
    const bandLayer = svg("g", { class: "fp-pillar-bands" });
    const bands = computePillarBands(map, b);
    for (const band of bands) {
      const bandRect = svg("rect", {
        x: String(band.svgX),
        y: String(band.svgY),
        width: String(band.svgW),
        height: String(band.svgH),
        rx: "14",
        class: `fp-pillar-band fp-pillar-band-${band.pillarNode.pillar ?? "unknown"}`,
      });
      bandLayer.append(bandRect);
    }
    root.append(bandLayer);
  }

  /* ── edges (render under nodes) ────────────────────────────────────── */

  const edgeLayer = svg("g", { class: "fp-edges" });
  for (const e of map.edges ?? []) {
    // "contains" edges (pillar→branch) are skipped: the visual column bands
    // already convey the grouping without adding cluttering lines.
    if (e.kind === "contains") continue;

    const from = nodeById.get(e.from);
    const to = nodeById.get(e.to);
    if (!from || !to) continue;
    const a = centerOf(from, b);
    const z = centerOf(to, b);
    const line = svg("line", {
      x1: String(a.cx),
      y1: String(a.cy),
      x2: String(z.cx),
      y2: String(z.cy),
      class: `fp-edge fp-edge-${e.kind ?? "flow"}`,
      "marker-end": "url(#fp-arrow)",
    });
    edgeLayer.append(line);
    if (e.label) {
      const t = svg("text", {
        x: String((a.cx + z.cx) / 2),
        y: String((a.cy + z.cy) / 2 - 4),
        class: "fp-edge-label",
        "text-anchor": "middle",
      });
      t.textContent = e.label;
      edgeLayer.append(t);
    }
  }
  root.append(edgeLayer);

  /* ── nodes ─────────────────────────────────────────────────────────── */

  const nodeLayer = svg("g", { class: "fp-nodes" });
  for (const n of map.nodes) {
    const x = n.x - b.minX + PAD;
    const y = n.y - b.minY + PAD;

    // Pillar nodes are structural headers — never clickable.
    const isPillar = n.kind === "pillar";

    // A non-pillar node is clickable if it has a chapterId (chapter-jump) or a
    // mapId (map drill-in). Branch nodes use mapId; entrypoint/department use chapterId.
    const hasChapter = Boolean(n.chapterId);
    const hasMapId = Boolean(n.mapId);
    const clickable = !isPillar && (hasChapter || hasMapId);

    const classes = [
      "fp-node",
      `fp-kind-${n.kind}`,
      clickable ? "fp-clickable" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const g = svg("g", { class: classes });

    if (n.chapterId) g.setAttribute("data-chapter", n.chapterId);
    if (n.mapId) g.setAttribute("data-mapid", n.mapId);

    if (clickable) {
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "link");
      const actionLabel = hasMapId
        ? `${n.label.replace(/\n/g, " ")} — open flow map`
        : `${n.label.replace(/\n/g, " ")} — open chapter`;
      g.setAttribute("aria-label", actionLabel);
    }

    /* ── rect ───────────────────────────────────────────────────────── */

    const rectAttrs: Record<string, string> = {
      x: String(x),
      y: String(y),
      width: String(n.w),
      height: String(n.h),
      rx: isPillar ? "12" : "10",
      class: "fp-rect",
    };
    const rect = svg("rect", rectAttrs);
    if (n.color) rect.setAttribute("data-color", n.color);
    g.append(rect);

    /* ── label ──────────────────────────────────────────────────────── */

    if (isPillar) {
      // Pillar header: render label as a prominent section heading centered in
      // the header rect, NO kind tag.
      const lines = wrapLabel(n.label, n.w);
      const lineCount = lines.length;
      // Center vertically: start above center by half of total text block height
      const lineH = PILLAR_FONT + 3;
      const totalH = lineCount * lineH;
      const startY = y + n.h / 2 - totalH / 2 + PILLAR_FONT / 2;

      const pillarText = svg("text", {
        x: String(x + n.w / 2),
        y: String(startY),
        class: "fp-pillar-label",
        "text-anchor": "middle",
        "dominant-baseline": "middle",
      });
      appendFittedLines(
        pillarText,
        lines,
        x + n.w / 2,
        startY,
        n.w,
        PILLAR_FONT,
        "fp-pillar-label-text",
        null,
      );
      g.append(pillarText);
    } else {
      // Regular node: main label + optional sub, then kind tag.
      const rawLines = n.label.split("\n");
      // If only one line and it might be long, try soft-wrapping it.
      const lines =
        rawLines.length === 1
          ? wrapLabel(rawLines[0], n.w)
          : rawLines.slice(0, 2);

      const lineCount = lines.length;
      const lineH = LABEL_MAIN_FONT + 2;
      const totalTextH = lineCount * lineH;
      // Center in the node, biased slightly upward to leave room for kind tag
      const startY = y + n.h / 2 - totalTextH / 2 + LABEL_MAIN_FONT / 2;

      const text = svg("text", {
        x: String(x + n.w / 2),
        y: String(startY),
        class: "fp-label",
        "text-anchor": "middle",
      });
      appendFittedLines(
        text,
        lines,
        x + n.w / 2,
        startY,
        n.w,
        LABEL_MAIN_FONT,
        "fp-label-main",
        "fp-label-sub",
      );
      g.append(text);

      // Kind tag: mapped to clean display label.
      const kindTag = svg("text", {
        x: String(x + 10),
        y: String(y + 18),
        class: "fp-kind-tag",
      });
      kindTag.textContent = kindLabel(n.kind);
      g.append(kindTag);
    }

    nodeLayer.append(g);
  }
  root.append(nodeLayer);

  mount.append(root);
}

/* ── delegated listener setup (idempotent) ──────────────────────────────── */

const DELEGATE_BOUND = "__fpDelegateBound";
type DelegatableEl = HTMLElement & { [DELEGATE_BOUND]?: boolean };

function ensureDelegatedListener(mount: HTMLElement): void {
  const m = mount as DelegatableEl;
  if (m[DELEGATE_BOUND]) return;
  m[DELEGATE_BOUND] = true;

  // One delegated listener covers both button (back) and SVG <g> (node) clicks.
  // Matches elements with data-mapid. Chapter navigation (.fp-clickable[data-chapter])
  // is handled exclusively by layout.ts delegation — we never touch it here.
  mount.addEventListener("click", (e) => {
    const target = e.target as Element;
    const node = target.closest<Element>("[data-mapid]");
    if (!node) return;
    const mapId = node.getAttribute("data-mapid");
    if (!mapId || !bundleRef || !mountRef) return;

    const maps = bundleRef.maps ?? [];
    if (!maps.find((m) => m.id === mapId)) return; // guard: missing map

    renderMap(mountRef, bundleRef, mapId);
  });

  // Keyboard support for SVG <g> nodes with data-mapid.
  mount.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key !== "Enter" && ke.key !== " ") return;
    const target = ke.target as Element;
    const node = target.closest<Element>("[data-mapid]");
    if (!node) return;
    const mapId = node.getAttribute("data-mapid");
    if (!mapId || !bundleRef || !mountRef) return;

    const maps = bundleRef.maps ?? [];
    if (!maps.find((m) => m.id === mapId)) return;

    ke.preventDefault();
    renderMap(mountRef, bundleRef, mapId);
  });
}

/* ── public entry point ─────────────────────────────────────────────────── */

/**
 * Render a map. Picks `preferredId` if given, else the cover's mapId, else the
 * first map. Returns true if something was rendered.
 *
 * Backward-compat: an old bundle with no maps array renders a graceful empty
 * state; a bundle with a single map and no mapId on nodes renders that single
 * map with no branch nav and no crash; a map with no pillar nodes renders as a
 * flat layout without column bands.
 */
export function renderFloorplan(
  mount: HTMLElement,
  bundle: TomeBundle,
  preferredId?: string,
): boolean {
  const maps = bundle.maps ?? [];
  if (maps.length === 0) {
    clear(mount);
    mount.append(
      el("p", { class: "floorplan-empty" }, ["No floor plan available in this bundle."]),
    );
    return false;
  }

  // Establish overview map id (the one to return to from the back control).
  const wantId = preferredId ?? bundle.book.cover.mapId ?? maps[0].id;
  overviewMapId = wantId;

  // Store refs so the delegated listener can re-render on map switches.
  mountRef = mount;
  bundleRef = bundle;

  // Wire the delegated map-switch listener once per mount.
  ensureDelegatedListener(mount);

  renderMap(mount, bundle, wantId);
  return true;
}
