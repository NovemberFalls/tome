/**
 * flowView.ts — render the customer journey (bundle.flow) as the home / landing
 * view, and expose a dependency drill-in for each step from bundle.graph.
 *
 * ─── THREE LENSES ────────────────────────────────────────────────────────────
 *   NARRATIVE   → chapters (rendered by render/chapter.ts + render/blocks.ts)
 *   FLOW        → THIS MODULE — the customer's journey, rendered as the home view
 *   DEPENDENCY  → drill-in panel triggered per-step from bundle.graph
 *
 * ─── LAYOUT ─────────────────────────────────────────────────────────────────
 * The bundle carries NO geometry — it only carries `order`. The viewer computes
 * layout from that order:
 *
 *   • Steps are arranged LEFT→RIGHT across a single horizontal lane.
 *   • Each step is a fixed-width card (STEP_W × STEP_H) with a rounded rect and
 *     two-line label (title + optional summary).
 *   • Cards are connected by horizontal arrows in step order.
 *   • The SVG viewBox auto-fits to the full step sequence from `order`, so any
 *     number of steps fills the container.
 *   • On narrow viewports the SVG scales down via `width:100%;height:auto` plus
 *     an explicit `aspect-ratio` assignment.
 *
 * ─── INTERACTIONS ────────────────────────────────────────────────────────────
 *   • Clicking a step card (or pressing Enter/Space) scrolls to its chapter via
 *     layout.ts delegation — the card carries `data-chapter={step.chapterId}` and
 *     class `fv-clickable` so the delegated listener in layout.ts picks it up.
 *   • A "How it's coded" button inside each step card opens the DEPENDENCY
 *     drill-in panel that renders the step's code path from bundle.graph.
 *   • live.ts marks narration state on `.fv-node[data-chapter]` using the
 *     `data-chapter` + `data-state` attribute contract.
 *
 * ─── GRACEFUL DEGRADATION ────────────────────────────────────────────────────
 *   • bundle.flow absent or empty → show a placeholder message.
 *   • bundle.graph absent or step.graphNodeIds absent → hide the drill-in button.
 *   • Bundles without `flow` render a graceful empty state (see below).
 */
import type { DependencyGraph, FlowStep, GraphNode, TomeBundle } from "@tome/shared";
import { clear, el } from "./dom.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/* ── Layout constants ───────────────────────────────────────────────────── */

/** Width of each step card in SVG units. */
const STEP_W = 200;
/** Height of each step card in SVG units. */
const STEP_H = 90;
/** Horizontal gap between step cards. */
const STEP_GAP = 64;
/** Padding around the full lane (left/right/top/bottom). */
const PAD = 48;
/** Corner radius for step cards. */
const CARD_RX = 12;

/** Horizontal padding inside a card for label text (each side). */
const LABEL_PAD = 12;
/** Main title font size. */
const TITLE_FONT = 15;
/** Summary font size. */
const SUMMARY_FONT = 11;
/** Minimum readable font size. */
const LABEL_MIN_FONT = 10;

/* ── Dependency graph layout constants ───────────────────────────────────── */

/** Width of each graph-node box in the drill-in panel. */
const G_W = 160;
/** Height of each graph-node box in the drill-in panel. */
const G_H = 60;
/** Horizontal gap between graph-node columns. */
const G_GAP_X = 60;
/** Vertical gap between graph-node rows. */
const G_GAP_Y = 36;
/** Padding around the graph SVG. */
const G_PAD = 36;

/* ── module-level state ─────────────────────────────────────────────────── */

/** Reference to the mount element for the delegated listener. */
let mountRef: HTMLElement | null = null;
/** Reference to the bundle for the delegated listener. */
let bundleRef: TomeBundle | null = null;

/* ── SVG helpers ────────────────────────────────────────────────────────── */

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/* ── Label helpers ──────────────────────────────────────────────────────── */

/**
 * Soft-wrap a label into at most 2 lines. Honours explicit "\n", then tries to
 * split near the midpoint, then falls back to a single line (textLength is the
 * hard backstop).
 */
function wrapLabel(label: string, boxWidth: number): string[] {
  if (label.includes("\n")) return label.split("\n").slice(0, 2);

  const innerWidth = boxWidth - LABEL_PAD * 2;
  const charsPerLine = Math.floor(innerWidth / 8);

  if (label.length <= charsPerLine) return [label];

  const mid = Math.ceil(label.length / 2);
  let splitIdx = -1;
  for (let i = mid; i >= 1; i--) {
    if (label[i] === " " || label[i] === "-") { splitIdx = i; break; }
  }
  if (splitIdx === -1) {
    for (let i = mid + 1; i < label.length - 1; i++) {
      if (label[i] === " " || label[i] === "-") { splitIdx = i; break; }
    }
  }
  if (splitIdx !== -1) {
    const breakChar = label[splitIdx];
    const line1 = breakChar === "-" ? label.slice(0, splitIdx + 1) : label.slice(0, splitIdx);
    const line2 = label.slice(splitIdx + 1);
    return [line1.trim(), line2.trim()].filter(Boolean);
  }
  return [label];
}

function fitFontSize(text: string, boxWidth: number, nominalSize: number): number {
  const innerWidth = boxWidth - LABEL_PAD * 2;
  const estimatedWidth = text.length * nominalSize * 0.55;
  if (estimatedWidth <= innerWidth) return nominalSize;
  const scaled = Math.floor((innerWidth / estimatedWidth) * nominalSize);
  return Math.max(scaled, LABEL_MIN_FONT);
}

/**
 * Append fitted, textLength-capped tspans to a <text> element.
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
  const lineHeight = Math.max(nominalSize + 3, 16);

  lines.forEach((ln, i) => {
    const fontSize = fitFontSize(ln, boxWidth, nominalSize);
    const maxW = Math.max(innerWidth, 10);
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

/* ── Step card rendering ────────────────────────────────────────────────── */

/**
 * Compute the x position (left edge) of step card at index i.
 */
function stepX(i: number): number {
  return PAD + i * (STEP_W + STEP_GAP);
}

/** Vertical position (top edge) of every step card — single lane. */
const STEP_Y = PAD;

/**
 * Render one step card as an SVG <g> element with:
 *  - a rect (the card body)
 *  - a step-number badge
 *  - a title (wrapped to 2 lines)
 *  - a summary (single-line, clipped)
 *  - data-chapter for chapter-jump delegation + live narration state marking
 *  - a "dep" drill-in trigger if graphNodeIds are present
 */
function renderStepCard(
  step: FlowStep,
  index: number,
  hasDrillIn: boolean,
): SVGGElement {
  const x = stepX(index);
  const y = STEP_Y;
  const cx = x + STEP_W / 2;

  const g = svg("g", {
    class: "fv-node fv-clickable",
    "data-chapter": step.chapterId,
    "data-step-id": step.id,
    tabindex: "0",
    role: "link",
    "aria-label": `Step ${step.order + 1}: ${step.title} — open chapter`,
  });

  /* ── card rect ──────────────────────────────────────────────────────── */

  const rect = svg("rect", {
    x: String(x),
    y: String(y),
    width: String(STEP_W),
    height: String(STEP_H),
    rx: String(CARD_RX),
    class: "fv-rect",
  });
  g.append(rect);

  /* ── step number badge (top-left) ───────────────────────────────────── */

  const badgeR = 11;
  const badgeCx = x + badgeR + 10;
  const badgeCy = y + badgeR + 8;
  const badge = svg("circle", {
    cx: String(badgeCx),
    cy: String(badgeCy),
    r: String(badgeR),
    class: "fv-badge-circle",
  });
  g.append(badge);

  const badgeNum = svg("text", {
    x: String(badgeCx),
    y: String(badgeCy),
    class: "fv-badge-num",
    "text-anchor": "middle",
    "dominant-baseline": "central",
    "font-size": "11",
  });
  badgeNum.textContent = String(step.order + 1);
  g.append(badgeNum);

  /* ── title ──────────────────────────────────────────────────────────── */

  // If a summary exists, reserve vertical space for it and the title fits above.
  // If no summary, center the title vertically in the card.
  const hasSummary = Boolean(step.summary);
  const titleLines = wrapLabel(step.title, STEP_W);
  const titleLineH = TITLE_FONT + 3;
  const totalTitleH = titleLines.length * titleLineH;

  // Vertical block: title block + optional summary line, centered in card
  const summaryH = hasSummary ? SUMMARY_FONT + 4 : 0;
  const contentH = totalTitleH + summaryH;
  // Center in the card, biased 4px lower to give the badge visual room
  let titleStartY = y + STEP_H / 2 - contentH / 2 + TITLE_FONT / 2 + 4;

  const titleText = svg("text", {
    x: String(cx),
    y: String(titleStartY),
    class: "fv-title",
    "text-anchor": "middle",
  });
  appendFittedLines(
    titleText,
    titleLines,
    cx,
    titleStartY,
    STEP_W,
    TITLE_FONT,
    "fv-title-main",
    "fv-title-wrap",
  );
  g.append(titleText);

  /* ── summary ────────────────────────────────────────────────────────── */

  if (hasSummary && step.summary) {
    const summaryY = titleStartY + totalTitleH + 4;
    const summaryText = svg("text", {
      x: String(cx),
      y: String(summaryY),
      class: "fv-summary",
      "text-anchor": "middle",
      "font-size": String(SUMMARY_FONT),
    });
    const maxW = STEP_W - LABEL_PAD * 2;
    const estimated = step.summary.length * SUMMARY_FONT * 0.55;
    const tspan = svg("tspan", {
      x: String(cx),
      dy: "0",
      class: "fv-summary-text",
      "font-size": String(SUMMARY_FONT),
    });
    if (estimated > maxW) {
      tspan.setAttribute("textLength", String(maxW));
      tspan.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    tspan.textContent = step.summary;
    summaryText.append(tspan);
    g.append(summaryText);
  }

  /* ── dependency drill-in trigger (bottom-right of card) ─────────────── */

  if (hasDrillIn) {
    // Small "< >" code icon button rendered inside the SVG card at bottom-right.
    // Uses a foreignObject so it's a real <button> (accessible, keyboard-focusable
    // independently of the card <g>). The `data-dep-step` links it to its step.
    const fo = svg("foreignObject", {
      x: String(x + STEP_W - 36),
      y: String(y + STEP_H - 26),
      width: "28",
      height: "20",
    });
    // We use innerHTML on the foreignObject body (SVG spec requires HTML namespace
    // inside foreignObject). The button is a native element with its own tabindex.
    const btn = document.createElementNS("http://www.w3.org/1999/xhtml", "button") as HTMLButtonElement;
    btn.className = "fv-dep-btn";
    btn.type = "button";
    btn.setAttribute("data-dep-step", step.id);
    btn.setAttribute("aria-label", `View code for: ${step.title}`);
    btn.setAttribute("tabindex", "0");
    btn.textContent = "<>";
    fo.append(btn);
    g.append(fo);
  }

  return g;
}

/* ── Dependency drill-in panel ──────────────────────────────────────────── */

/**
 * Build and show the dependency drill-in panel for a given flow step.
 * Renders the subgraph of `step.graphNodeIds` from `bundle.graph`, with direct
 * edges between those nodes. Appended to `mount` as a sibling panel.
 *
 * If graph data is absent or graphNodeIds is empty, the function is a no-op
 * (the button that calls it is not rendered in that case — this is a double guard).
 */
function showDependencyPanel(
  step: FlowStep,
  graph: DependencyGraph,
  mount: HTMLElement,
): void {
  // Remove any existing panel first (only one is open at a time).
  mount.querySelector(".fv-dep-panel")?.remove();

  const nodeIds = new Set(step.graphNodeIds ?? []);
  if (nodeIds.size === 0) return;

  // Collect the subgraph: nodes whose id is in graphNodeIds.
  const subNodes = graph.nodes.filter((n) => nodeIds.has(n.id));
  if (subNodes.length === 0) return;

  // Collect direct edges where both endpoints are in the subgraph.
  const subEdges = graph.edges.filter(
    (e) => nodeIds.has(e.from) && nodeIds.has(e.to),
  );

  /* ── panel container ──────────────────────────────────────────────── */

  const panel = el("div", {
    class: "fv-dep-panel",
    role: "region",
    "aria-label": `Dependency view for: ${step.title}`,
  });

  /* ── panel header ─────────────────────────────────────────────────── */

  const head = el("div", { class: "fv-dep-head" });
  const closeBtn = el("button", {
    type: "button",
    class: "fv-dep-close icon-btn",
    "aria-label": "Close dependency view",
  }, ["✕"]);
  const headTitle = el("div", { class: "fv-dep-head-text" });
  headTitle.append(
    el("span", { class: "fv-dep-kicker" }, ["How it's coded"]),
    el("h3", { class: "fv-dep-title" }, [step.title]),
  );
  head.append(headTitle, closeBtn);
  panel.append(head);

  closeBtn.addEventListener("click", () => {
    panel.remove();
    // Return focus to the drill-in trigger for this step.
    const trigger = mount.querySelector<HTMLButtonElement>(
      `[data-dep-step="${step.id}"]`,
    );
    trigger?.focus();
  });

  /* ── graph SVG ────────────────────────────────────────────────────── */

  const svgEl = renderGraphSvg(subNodes, subEdges);
  const svgWrap = el("div", { class: "fv-dep-svg-wrap" });
  svgWrap.append(svgEl);
  panel.append(svgWrap);

  // Degrade gracefully: show a note if only nodes but no edges exist.
  if (subEdges.length === 0 && subNodes.length > 0) {
    panel.append(
      el("p", { class: "fv-dep-note" }, [
        `${subNodes.length} module${subNodes.length > 1 ? "s" : ""} — no direct edges between them in this step.`,
      ]),
    );
  }

  mount.append(panel);
}

/**
 * Render the dependency subgraph nodes and edges as an SVG.
 * Layout: a simple grid — nodes are laid out left-to-right in rows of up to 4.
 * Metrics (loc / fanIn / fanOut) appear as a small footer line inside each box.
 */
function renderGraphSvg(
  nodes: GraphNode[],
  edges: Array<{ from: string; to: string; type: string; weight?: number }>,
): SVGSVGElement {
  const COLS = Math.min(nodes.length, 4);
  const ROWS = Math.ceil(nodes.length / COLS);

  const vbW = COLS * G_W + (COLS - 1) * G_GAP_X + G_PAD * 2;
  const vbH = ROWS * G_H + (ROWS - 1) * G_GAP_Y + G_PAD * 2;

  const root = svg("svg", {
    class: "fv-dep-svg",
    viewBox: `0 0 ${vbW} ${vbH}`,
    role: "img",
    "aria-label": "Dependency graph",
    preserveAspectRatio: "xMidYMid meet",
  });
  root.style.aspectRatio = `${vbW} / ${vbH}`;

  // Arrow marker.
  const defs = svg("defs");
  const marker = svg("marker", {
    id: "fv-dep-arrow",
    viewBox: "0 0 10 10",
    refX: "9",
    refY: "5",
    markerWidth: "6",
    markerHeight: "6",
    orient: "auto-start-reverse",
  });
  marker.append(svg("path", { d: "M 0 0 L 10 5 L 0 10 z", class: "fv-dep-arrowhead" }));
  defs.append(marker);
  root.append(defs);

  // Compute node positions (grid layout).
  const nodePos = new Map<string, { x: number; y: number }>();
  nodes.forEach((n, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const x = G_PAD + col * (G_W + G_GAP_X);
    const y = G_PAD + row * (G_H + G_GAP_Y);
    nodePos.set(n.id, { x, y });
  });

  // Edges layer.
  const edgeLayer = svg("g", { class: "fv-dep-edges" });
  for (const e of edges) {
    const from = nodePos.get(e.from);
    const to = nodePos.get(e.to);
    if (!from || !to) continue;
    const x1 = from.x + G_W / 2;
    const y1 = from.y + G_H / 2;
    const x2 = to.x + G_W / 2;
    const y2 = to.y + G_H / 2;
    const line = svg("line", {
      x1: String(x1),
      y1: String(y1),
      x2: String(x2),
      y2: String(y2),
      class: `fv-dep-edge fv-dep-edge-${e.type}`,
      "marker-end": "url(#fv-dep-arrow)",
    });
    edgeLayer.append(line);
  }
  root.append(edgeLayer);

  // Node layer.
  const nodeLayer = svg("g", { class: "fv-dep-nodes" });
  for (const n of nodes) {
    const pos = nodePos.get(n.id);
    if (!pos) continue;

    const g = svg("g", { class: `fv-dep-node fv-dep-kind-${n.type}` });

    const rect = svg("rect", {
      x: String(pos.x),
      y: String(pos.y),
      width: String(G_W),
      height: String(G_H),
      rx: "8",
      class: "fv-dep-rect",
    });
    g.append(rect);

    // Label: the node id (file name) or label if present.
    const rawLabel = n.label ?? n.id;
    // Show only the basename for readability (file paths can be long).
    const labelText = rawLabel.includes("/")
      ? rawLabel.split("/").pop() ?? rawLabel
      : rawLabel;
    const labelLines = wrapLabel(labelText, G_W);
    const labelCx = pos.x + G_W / 2;
    const hasMetrics = Boolean(n.metrics && (n.metrics.loc ?? n.metrics.fanIn ?? n.metrics.fanOut));
    const labelCy = hasMetrics
      ? pos.y + G_H / 2 - 10
      : pos.y + G_H / 2;

    const labelEl = svg("text", {
      x: String(labelCx),
      y: String(labelCy),
      class: "fv-dep-label",
      "text-anchor": "middle",
    });
    appendFittedLines(
      labelEl,
      labelLines,
      labelCx,
      labelCy,
      G_W,
      12,
      "fv-dep-label-main",
      "fv-dep-label-sub",
    );
    g.append(labelEl);

    // Metrics line.
    if (hasMetrics && n.metrics) {
      const parts: string[] = [];
      if (n.metrics.loc != null) parts.push(`${n.metrics.loc} loc`);
      if (n.metrics.fanIn != null) parts.push(`in:${n.metrics.fanIn}`);
      if (n.metrics.fanOut != null) parts.push(`out:${n.metrics.fanOut}`);
      const metricsEl = svg("text", {
        x: String(labelCx),
        y: String(pos.y + G_H - 9),
        class: "fv-dep-metrics",
        "text-anchor": "middle",
        "font-size": "9",
      });
      metricsEl.textContent = parts.join(" · ");
      g.append(metricsEl);
    }

    nodeLayer.append(g);
  }
  root.append(nodeLayer);

  return root;
}

/* ── Connecting arrows between step cards ────────────────────────────────── */

/**
 * Render the horizontal connector arrows between adjacent step cards.
 * Each arrow runs from the right edge of card[i] to the left edge of card[i+1].
 */
function renderConnectors(count: number): SVGGElement {
  const g = svg("g", { class: "fv-connectors" });
  for (let i = 0; i < count - 1; i++) {
    const fromX = stepX(i) + STEP_W;
    const toX = stepX(i + 1);
    const midY = STEP_Y + STEP_H / 2;

    // Horizontal line from right edge of card[i] to left edge of card[i+1].
    const line = svg("line", {
      x1: String(fromX),
      y1: String(midY),
      x2: String(toX),
      y2: String(midY),
      class: "fv-connector",
      "marker-end": "url(#fv-arrow)",
    });
    g.append(line);
  }
  return g;
}

/* ── SVG arrow marker shared defs ───────────────────────────────────────── */

function buildDefs(): SVGDefsElement {
  const defs = svg("defs");
  const marker = svg("marker", {
    id: "fv-arrow",
    viewBox: "0 0 10 10",
    refX: "9",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto-start-reverse",
  });
  marker.append(svg("path", { d: "M 0 0 L 10 5 L 0 10 z", class: "fv-arrowhead" }));
  defs.append(marker);
  return defs;
}

/* ── Main render function ───────────────────────────────────────────────── */

/**
 * Render the flow-spine home view into `mount`.
 *
 * Steps are sorted by `order`, laid out left-to-right, connected by arrows.
 * Each step card is clickable (jumps to its chapter via layout.ts delegation)
 * and — if graphNodeIds are present — exposes a "<>" drill-in button.
 *
 * Returns true if something was rendered, false on empty/missing flow.
 */
function renderFlowView(mount: HTMLElement, bundle: TomeBundle): boolean {
  clear(mount);

  const steps = [...(bundle.flow ?? [])].sort((a, b) => a.order - b.order);

  if (steps.length === 0) {
    mount.append(
      el("p", { class: "fv-empty" }, [
        "No customer journey available in this bundle yet.",
      ]),
    );
    return false;
  }

  /* ── header ─────────────────────────────────────────────────────────── */

  const head = el("div", { class: "fv-head" });
  head.append(el("h2", { class: "fv-title-heading" }, ["The Journey"]));
  head.append(
    el("p", { class: "fv-hint" }, [
      "Click a step to jump to its chapter. " +
        (bundle.graph ? 'Use "<>" to explore the code path for that step.' : ""),
    ]),
  );
  mount.append(head);

  /* ── SVG viewport ───────────────────────────────────────────────────── */

  const totalW = stepX(steps.length - 1) + STEP_W + PAD;
  const totalH = STEP_Y + STEP_H + PAD;

  const root = svg("svg", {
    class: "fv-svg",
    viewBox: `0 0 ${totalW} ${totalH}`,
    role: "img",
    "aria-label": "Customer journey flow",
    preserveAspectRatio: "xMidYMid meet",
  });
  root.style.aspectRatio = `${totalW} / ${totalH}`;

  root.append(buildDefs());

  // Connecting arrows (render before cards so they appear under them).
  root.append(renderConnectors(steps.length));

  // Step cards.
  const cardLayer = svg("g", { class: "fv-cards" });
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const hasDrillIn = Boolean(
      bundle.graph && step.graphNodeIds && step.graphNodeIds.length > 0,
    );
    cardLayer.append(renderStepCard(step, i, hasDrillIn));
  }
  root.append(cardLayer);

  mount.append(root);

  return true;
}

/* ── Delegated listener setup (idempotent) ──────────────────────────────── */

const DELEGATE_BOUND = "__fvDelegateBound";
type DelegatableEl = HTMLElement & { [DELEGATE_BOUND]?: boolean };

/**
 * Wire ONE delegated listener on `mount` that handles:
 *   - click / Enter / Space on [data-dep-step] (the "<>" drill-in button) →
 *     showDependencyPanel.
 *
 * Chapter-jump clicks for `.fv-clickable[data-chapter]` are handled by the
 * delegated listener registered in layout.ts on #reader. This module only
 * handles dep drill-in.
 */
function ensureDelegatedListener(mount: HTMLElement): void {
  const m = mount as DelegatableEl;
  if (m[DELEGATE_BOUND]) return;
  m[DELEGATE_BOUND] = true;

  // Dependency drill-in: delegated on mount (stable even across re-renders of
  // the SVG content inside it).
  mount.addEventListener("click", (e) => {
    const target = e.target as Element;
    const btn = target.closest<HTMLButtonElement>("[data-dep-step]");
    if (!btn) return;
    e.stopPropagation(); // don't also trigger the card chapter-jump
    const stepId = btn.getAttribute("data-dep-step");
    if (!stepId || !bundleRef || !mountRef) return;
    const step = (bundleRef.flow ?? []).find((s) => s.id === stepId);
    if (!step || !bundleRef.graph) return;
    showDependencyPanel(step, bundleRef.graph, mountRef);
    // Move focus into the newly-opened panel's close button.
    window.requestAnimationFrame(() => {
      const closeBtn = mountRef?.querySelector<HTMLButtonElement>(".fv-dep-close");
      closeBtn?.focus();
    });
  });

  // Keyboard: Enter/Space on dep button.
  mount.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key !== "Enter" && ke.key !== " ") return;
    const target = ke.target as Element;
    const btn = target.closest<HTMLButtonElement>("[data-dep-step]");
    if (!btn) return;
    ke.preventDefault();
    btn.click();
  });
}

/* ── Public entry point ─────────────────────────────────────────────────── */

/**
 * Render the flow-spine home view.
 *
 * Called by render/book.ts inside `renderBookColumn`. Returns true if something
 * was rendered.
 *
 * Backward-compat: bundles without `flow` render a graceful empty state;
 * bundles without `graph` hide the drill-in affordance but still render steps.
 */
export function renderFlowSpine(
  mount: HTMLElement,
  bundle: TomeBundle,
): boolean {
  mountRef = mount;
  bundleRef = bundle;

  ensureDelegatedListener(mount);

  return renderFlowView(mount, bundle);
}
