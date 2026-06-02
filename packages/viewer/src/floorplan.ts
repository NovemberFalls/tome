/**
 * floorplan.ts — render a curated FloorMap as the landing view.
 *
 * Nodes carry absolute `x,y,w,h` in an arbitrary coordinate space (can be
 * negative). We compute the bounding box, normalize to (0,0), pad, and render
 * into an SVG `viewBox` so it always fits regardless of the source coordinates.
 * Edges are SVG lines (optionally labelled). A node with a `chapterId` is
 * clickable / keyboard-activatable → scrolls to that chapter.
 */
import type { FloorMap, MapNode, TomeBundle } from "@tome/shared";
import { clear, el } from "./dom.js";

/** Mirror of chapter.ts `chapterAnchorId` — kept in sync deliberately. */
function chapterAnchorIdFor(chapterId: string): string {
  return `ch-anchor-${chapterId}`;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const PAD = 48;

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

/** Scroll the book column to a chapter and update the hash. */
function jumpToChapter(chapterId: string): void {
  const anchorId = chapterAnchorIdFor(chapterId);
  const anchor = document.getElementById(anchorId);
  if (anchor) {
    anchor.scrollIntoView({ behavior: "smooth", block: "start" });
    history.replaceState(null, "", `#${anchorId}`);
  }
}

/**
 * Render a map. Picks `preferredId` if given, else the cover's mapId, else the
 * first map. Returns true if something was rendered.
 */
export function renderFloorplan(
  mount: HTMLElement,
  bundle: TomeBundle,
  preferredId?: string,
): boolean {
  clear(mount);
  const maps = bundle.maps ?? [];
  if (maps.length === 0) {
    mount.append(
      el("p", { class: "floorplan-empty" }, ["No floor plan available in this bundle."]),
    );
    return false;
  }

  const wantId = preferredId ?? bundle.book.cover.mapId;
  const map: FloorMap = maps.find((m) => m.id === wantId) ?? maps[0];

  const heading = el("div", { class: "floorplan-head" });
  heading.append(el("h2", { class: "floorplan-title" }, [map.title ?? "Floor plan"]));
  heading.append(
    el("p", { class: "floorplan-hint" }, [
      "Click a building to jump into its chapter.",
    ]),
  );
  mount.append(heading);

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
  // `width:100%; height:auto` it collapses to ~0px tall and the campus is
  // invisible. Give it the viewBox's aspect ratio so `width:100%` derives a
  // real, visible height. `aspect-ratio` is honoured by all current browsers;
  // the CSS still bounds it (min/max-height) so tall/short maps stay sensible.
  root.style.aspectRatio = `${vbW} / ${vbH}`;

  // Arrow marker for edges.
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

  // Edges first (under nodes).
  const edgeLayer = svg("g", { class: "fp-edges" });
  for (const e of map.edges ?? []) {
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

  // Nodes.
  const nodeLayer = svg("g", { class: "fp-nodes" });
  for (const n of map.nodes) {
    const x = n.x - b.minX + PAD;
    const y = n.y - b.minY + PAD;
    const clickable = Boolean(n.chapterId);
    const g = svg("g", {
      class: `fp-node fp-kind-${n.kind}${clickable ? " fp-clickable" : ""}`,
    });
    if (n.chapterId) g.setAttribute("data-chapter", n.chapterId);
    if (clickable) {
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "link");
      g.setAttribute("aria-label", `${n.label.replace(/\n/g, " ")} — open chapter`);
      const go = () => jumpToChapter(n.chapterId as string);
      g.addEventListener("click", go);
      g.addEventListener("keydown", (ev: Event) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === "Enter" || ke.key === " ") {
          ke.preventDefault();
          go();
        }
      });
    }
    const rect = svg("rect", {
      x: String(x),
      y: String(y),
      width: String(n.w),
      height: String(n.h),
      rx: "10",
      class: "fp-rect",
    });
    if (n.color) rect.setAttribute("data-color", n.color);
    g.append(rect);

    // Multi-line label (split on \n).
    const lines = n.label.split("\n");
    const text = svg("text", {
      x: String(x + n.w / 2),
      y: String(y + n.h / 2 - (lines.length - 1) * 9),
      class: "fp-label",
      "text-anchor": "middle",
    });
    lines.forEach((ln, i) => {
      const tspan = svg("tspan", {
        x: String(x + n.w / 2),
        dy: i === 0 ? "0" : "18",
        class: i === 0 ? "fp-label-main" : "fp-label-sub",
      });
      tspan.textContent = ln;
      text.append(tspan);
    });
    g.append(text);

    const kindTag = svg("text", {
      x: String(x + 10),
      y: String(y + 18),
      class: "fp-kind-tag",
    });
    kindTag.textContent = n.kind;
    g.append(kindTag);

    nodeLayer.append(g);
  }
  root.append(nodeLayer);

  mount.append(root);
  return true;
}
