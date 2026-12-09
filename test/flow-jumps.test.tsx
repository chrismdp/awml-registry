// Jumping along a line (#137): once React Flow draws the drawing (src/components/flow/FlowCanvas.tsx),
// the part lit has a round button where each of its lines meets it, filled for a line out and
// outlined for a line in, its arrow pointing the way the line runs. Hovering or focusing one
// previews the part at the other end; activating it moves the camera there and lights that part,
// and Back, first in the map controls, walks the jumps back. The geometry is in
// src/components/flow/jumps.ts.
import fs from "node:fs";
import path from "node:path";
import { Position, ReactFlow } from "@xyflow/react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BackControl } from "@/components/Drawing";
import { connections, type Drawing, type Rect } from "@/components/flow/drawing";
import { bareLines, EDGE_TYPES, JumpPreviewCard, landOn, linesOf, litLines, litNodes, litOf, NODE_TYPES, nodesOf, withJumps, type Lights } from "@/components/flow/FlowCanvas";
import { arrowAngle, buttonAt, buttonsAt, disjoint, historyOf, JUMP, jumped, jumpMotion, jumpsOf, jumpView, previewAt, wentBack, zoneOf, type History, type Jump, type Stop } from "@/components/flow/jumps";
import { atServer } from "@/components/flow/physics";
import { notesBy } from "@/components/flow/StaticDrawing";
import { layOut } from "@/server/drawing";
import { COMPACT_INSET, INSET, type Viewport } from "@/components/viewport";
import { laidOut } from "./drawn";
import { example } from "./helpers";

vi.mock("@xyflow/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@xyflow/react")>()),
  EdgeLabelRenderer: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const css = fs.readFileSync(path.join(__dirname, "../src/components/flow/flow.css"), "utf8");

// A week's dinners: a trigger and a shopping list into the plan, and the plan and a person's
// check of it, a line with an arrow at each end, drawn out of the plan.
const dinners = JSON.stringify({
  view: "security",
  groups: [],
  parts: [
    { id: "start", kind: "trigger", label: "A new week" },
    { id: "plan", kind: "ai", label: "Plan the week's dinners", decider: "ai" },
    { id: "list", kind: "context", label: "Shopping list" },
    { id: "check", kind: "person", label: "Check the plan", decider: "person" },
  ],
  lines: [
    { from: "start", to: "plan", kind: "flow", points: "to", label: "the week" },
    { from: "list", to: "plan", kind: "data", points: "to" },
    { from: "plan", to: "check", kind: "flow", points: "both", label: "back and forth" },
  ],
  comments: [],
  places: [],
});

// The routes the lines take where the server put everything.
const routesOf = (d: Drawing) => new Map(linesOf(d, "t").map((e) => [e.id, e.data!.route!]));

async function laid(source = dinners) {
  const { full } = laidOut(await layOut(source));
  const near = connections(full);
  return { full, near, jumps: (lit: string) => jumpsOf(full, lit, routesOf(full), near) };
}

// The drawing as React Flow draws it while `lit` is lit, with its jump buttons, and the jump
// `previewing` previewed.
async function drawn(lit: string, previewing?: Jump) {
  const { full, near, jumps } = await laid();
  const { bodies, hulls } = atServer(full);
  const shared = { id: "t", links: new Map(), hrefs: {}, notes: notesBy(full.notes), onNote: () => {} };
  const handles = [
    { type: "source" as const, position: Position.Bottom, x: 0, y: 0 },
    { type: "target" as const, position: Position.Top, x: 0, y: 0 },
  ];
  const on = { jump: () => {}, preview: () => {} };
  const nodes = withJumps(litNodes(nodesOf(full, bodies, hulls, shared), near.get(lit)), lit, jumps(lit), on).map((n) => ({ ...n, handles }));
  const edges = bareLines(litLines(linesOf(full, "t"), near.get(lit)), previewing);
  return renderToStaticMarkup(
    <ReactFlow className="flow-lit" nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} width={800} height={600} />,
  );
}

// Each jump button's opening tag, and the rotation of its arrow.
const buttons = (html: string) =>
  [...html.matchAll(/<button type="button" class="flow-jump ([a-z]+)[^"]*"[^>]*aria-label="([^"]+)"[^>]*>[^]*?rotate\(([-\d.]+)deg\)/g)].map((m) => ({
    way: m[1],
    label: m[2].replaceAll("&#x27;", "'"),
    angle: Number(m[3]),
  }));
const lineAt = (html: string, id: string) => {
  const at = html.indexOf(`data-testid="rf__edge-${id}"`);
  const next = html.indexOf('data-testid="rf__edge-', at + 1);
  return /<path class="flow-line[^>]*>/.exec(html.slice(at, next < 0 ? undefined : next))![0];
};
const inside = (p: { x: number; y: number }, r: Rect) => p.x > r.x && p.x < r.x + r.width && p.y > r.y && p.y < r.y + r.height;
const onEdge = (p: { x: number; y: number }, r: Rect) =>
  ((Math.abs(p.x - r.x) < 0.5 || Math.abs(p.x - r.x - r.width) < 0.5) && p.y >= r.y - 0.5 && p.y <= r.y + r.height + 0.5) ||
  ((Math.abs(p.y - r.y) < 0.5 || Math.abs(p.y - r.y - r.height) < 0.5) && p.x >= r.x - 0.5 && p.x <= r.x + r.width + 0.5);

describe("a lit part's jump buttons", () => {
  it("are one per line with it at either end, on the line at the lit part's edge, just outside it", async () => {
    const { full, jumps } = await laid();
    const plan = full.parts.find((p) => p.id === "plan")!;
    const lit = jumps("plan");
    expect(lit.map((j) => [j.line, j.to, j.way])).toEqual([
      ["line-0", "start", "in"],
      ["line-1", "list", "in"],
      ["line-2", "check", "out"],
    ]);
    const routes = routesOf(full);
    for (const j of lit) {
      const points = routes.get(j.line)!.points;
      // The lit part's end of the line, on its edge.
      expect(j.at).toEqual(j.end === "start" ? points[0] : points.at(-1));
      expect(onEdge(j.at, plan), j.line).toBe(true);
      // The button's middle on the line, half a button and JUMP.pad from the edge, so a gap
      // of JUMP.pad lies between the button and the part (#142).
      const c = buttonAt(j, 1);
      expect(Math.hypot(c.x - j.at.x, c.y - j.at.y)).toBeCloseTo(JUMP.button / 2 + JUMP.pad);
      expect(inside(c, plan), j.line).toBe(false);
      // Half as far in the drawing at twice the zoom, so it is as far out on the screen, and a
      // smaller button as far clear of the edge.
      expect(Math.hypot(buttonAt(j, 2).x - j.at.x, buttonAt(j, 2).y - j.at.y)).toBeCloseTo((JUMP.button / 2 + JUMP.pad) / 2);
      expect(Math.hypot(buttonAt(j, 1, 12).x - j.at.x, buttonAt(j, 1, 12).y - j.at.y)).toBeCloseTo(6 + JUMP.pad);
    }
  });

  it("are filled for a line out and outlined for a line in, named by where they go, each arrow pointing the way its line runs", async () => {
    const { jumps } = await laid();
    const html = await drawn("plan");
    expect(buttons(html)).toEqual(
      jumps("plan").map((j) => ({ way: j.way, label: `${j.way === "out" ? "Jump to" : "Jump back to"} ${j.name}`, angle: arrowAngle(j) })),
    );
    expect(buttons(html).map((b) => b.label)).toEqual(["Jump back to A new week", "Jump back to Shopping list", "Jump to Check the plan"]);
    for (const j of jumps("plan")) {
      // The way the line runs: out of the lit part for a line out, into it for a line in.
      const runs = j.way === "out" ? j.dir : { x: -j.dir.x, y: -j.dir.y };
      const a = (arrowAngle(j) * Math.PI) / 180;
      expect(Math.cos(a)).toBeCloseTo(runs.x);
      expect(Math.sin(a)).toBeCloseTo(runs.y);
    }
    // Only the lit part has them; the check, at the other end of a line, has none.
    const from = html.indexOf('data-id="check"');
    const next = html.indexOf('data-id="', from + 1);
    const check = html.slice(from, next < 0 ? undefined : next);
    expect(check).toContain("flow-node-svg");
    expect(check).not.toContain("flow-jump");
    // They never start a drag or a pan.
    expect(html.match(/class="flow-jump (in|out) nodrag nopan"/g)).toHaveLength(3);
    // In the stylesheet: 24 pixels round, filled ink with a white arrow for a line out, white with an ink border for a line in.
    expect(css).toMatch(/\.flow-jump \{[^}]*width: 24px; height: 24px;[^}]*border: 2px solid #16171b;[^}]*border-radius: 999px;/);
    expect(css).toContain(".flow-jump.out { background: #16171b; color: #fff; }");
    expect(css).toContain(".flow-jump.in { background: #fff; color: #16171b; }");
    expect(css).toContain(".flow-jump svg { width: 12px; height: 12px; }");
    expect(css).toContain(".flow-jump:hover, .flow-jump:focus-visible { box-shadow: 0 0 0 5px rgba(22, 23, 27, 0.18); }");
  });

  it("give no button to a line whose other end is the lit part itself, and name only what the drawing shows", async () => {
    const loop = JSON.stringify({
      view: "security",
      groups: [],
      parts: [
        { id: "a", kind: "code", label: "Again", decider: "code" },
        { id: "b", kind: "code", label: "Then", decider: "code" },
      ],
      lines: [
        { from: "a", to: "a", kind: "flow", points: "to" },
        { from: "a", to: "b", kind: "flow", points: "to" },
      ],
      comments: [],
      places: [],
    });
    const { jumps } = await laid(loop);
    expect(jumps("a").map((j) => j.to)).toEqual(["b"]);
    // On a system's map, every button names a part or a workflow's box the map draws.
    const map = await laid(example("bakery-map.graph.json"));
    const drawnIds = new Set([...map.full.parts, ...map.full.scopes].map((b) => b.id));
    for (const id of map.near.keys()) for (const j of map.jumps(id)) expect(drawnIds.has(j.to), `${id} → ${j.to}`).toBe(true);
    expect(map.jumps("w2").map((j) => j.to).sort()).toEqual(["s1", "w2_low"]);
  });

  it("are gone when no part is lit", async () => {
    const { full, near } = await laid();
    const { bodies, hulls } = atServer(full);
    const shared = { id: "t", links: new Map(), hrefs: {}, notes: notesBy(full.notes), onNote: () => {} };
    const nodes = withJumps(litNodes(nodesOf(full, bodies, hulls, shared), undefined), undefined, [], { jump: () => {}, preview: () => {} });
    const html = renderToStaticMarkup(<ReactFlow nodes={nodes} edges={linesOf(full, "t")} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} width={800} height={600} />);
    expect(html).not.toContain("flow-jump");
    expect(near.size).toBeGreaterThan(0);
  });
});

// Lands on `to`, by a jump or by Back, in a frame whose focus is on a jump button when
// `focused`, with `before` lit: what the landing did to the lights, the view and how it
// moved there, the preview shown, and the focus.
function landing(to: string, { focused = true, reduced = false, before = { hover: "plan", tap: "start", focus: "list" } as Lights } = {}) {
  const lights: Lights = { ...before };
  const moves: { view: Viewport; duration: number }[] = [];
  let preview: string | undefined = "line-2";
  const part = { focus: vi.fn() };
  const button = {};
  const doc: { activeElement: unknown } = { activeElement: null };
  const frame = {
    ownerDocument: doc,
    contains: (el: unknown) => el === frame || el === button,
    focus: vi.fn(() => (doc.activeElement = frame)),
    querySelector: (selector: string) => (selector.includes(`data-id="${to}"`) ? part : null),
  };
  doc.activeElement = focused ? button : null;
  // A browser's CSS.escape, which Node hasn't, for the ids here, which need none.
  vi.stubGlobal("CSS", { escape: (id: string) => id });
  landOn(to, { x: 1, y: 2, zoom: 1.5 }, {
    flow: { setViewport: (view, motion) => moves.push({ view, duration: motion.duration }) },
    frame: frame as unknown as HTMLElement,
    light: (change) => Object.assign(lights, change),
    preview: (line) => (preview = line),
    reduced,
  });
  return { lights, moves, preview: () => preview, frame, part };
}

describe("a lit part, and the part a jump lands on", () => {
  // A node's classes, and the classes of the box inside it.
  const classesOf = (html: string, id: string) => {
    const tag = new RegExp(`<div class="([^"]*)"[^>]*data-id="${id}"[^>]*>\\s*<div class="([^"]*)"`).exec(html)!;
    return { node: tag[1].split(" "), box: tag[2].split(" ") };
  };

  it("gets no ring or outline: it is marked lit, and only the fade of what isn't connected changes", async () => {
    const html = await drawn("plan");
    expect(classesOf(html, "plan").node).toContain("lit");
    expect(classesOf(html, "plan").box).toEqual(["flow-node"]);
    // No rule outlines, rings or shadows a lit part: the stylesheet's only rules for being lit
    // knock back what isn't.
    const rules = [...css.replace(/\/\*[^]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, s, b]) => ({ s: s.trim(), b }));
    const litRules = rules.filter((r) => /\.lit\b/.test(r.s.replace(/:not\(\.lit(-note)?\)/g, "")));
    expect(litRules).toEqual([]);
  });

  it("is lit by landing on it, as hovering it would light it, and gives way to a part the pointer then lights", () => {
    const { lights } = landing("check");
    expect(litOf(lights)).toBe("check");
    expect(litOf({ ...lights, hover: "start" })).toBe("start");
    expect(litOf({ jump: "check" })).toBe("check");
  });
});

describe("a jump button hovered or focused", () => {
  it("previews the line's label alone in a pill, above a copy of the part at the other end", async () => {
    const { full, jumps } = await laid();
    const out = jumps("plan").find((j) => j.line === "line-2")!;
    const html = renderToStaticMarkup(<JumpPreviewCard jump={out} drawing={full} />);
    expect(html).toBe(
      '<span class="flow-jump-pill">back and forth</span>' +
        '<span class="flow-jump-part flow-kind-person"><span class="flow-jump-caption">Person</span><span class="flow-jump-label">Check the plan</span></span>',
    );
    for (const word of ["To ", "From", "Click", "→", "←"]) expect(html).not.toContain(word);
    // A line with no label has no pill.
    const list = jumps("plan").find((j) => j.line === "line-1")!;
    expect(renderToStaticMarkup(<JumpPreviewCard jump={list} drawing={full} />)).toBe(
      '<span class="flow-jump-part flow-kind-context"><span class="flow-jump-caption">Data</span><span class="flow-jump-label">Shopping list</span></span>',
    );
    // A workflow's box on a map is drawn as its box is.
    const map = await laid(example("bakery-map.graph.json"));
    const box = map.jumps("s1").find((j) => j.to === "w2")!;
    expect(renderToStaticMarkup(<JumpPreviewCard jump={box} drawing={map.full} />)).toMatch(
      /<span class="flow-jump-part flow-kind-box"><span class="flow-jump-caption">Workflow<\/span><span class="flow-jump-label">[^<]+<\/span><\/span>$/,
    );
    // In the stylesheet: the pill dark and blurred, the part's own colours on a deep shadow, 8 pixels below the pill.
    const pill = /\.flow-jump-pill \{([^}]*)\}/.exec(css)![1];
    for (const set of ["margin-bottom: 8px;", "padding: 5px 12px;", "border-radius: 999px;", "background: rgba(22, 23, 27, 0.72);", "color: #fff;", "font-size: 13px;", "backdrop-filter: blur(6px);"])
      expect(pill).toContain(set);
    expect(css).toMatch(/\.flow-jump-part \{[^}]*border-radius: 12px;[^}]*box-shadow: 0 4px 10px rgba\(22, 23, 27, 0.18\), 0 22px 48px rgba\(22, 23, 27, 0.38\);/);
    expect(css).toContain(".flow-jump-label { font-size: 16px;");
    expect(css).toContain(".flow-jump-part.flow-kind-person { background: var(--person-fill); border-color: var(--person-line); }");
  });

  it("hides, for a line in, that line's arrowhead where it meets the lit part, and puts it back after", async () => {
    const { jumps } = await laid();
    const week = jumps("plan").find((j) => j.line === "line-0")!;
    expect(lineAt(await drawn("plan"), "line-0")).toContain("marker-end=");
    expect(lineAt(await drawn("plan", week), "line-0")).not.toContain("marker-end=");
    // The other lines keep theirs.
    expect(lineAt(await drawn("plan", week), "line-2")).toContain("marker-end=");
    // A line out keeps its arrowhead while previewed.
    const out = jumps("plan").find((j) => j.line === "line-2")!;
    expect(lineAt(await drawn("plan", out), "line-2")).toBe(lineAt(await drawn("plan"), "line-2"));
  });

  it("sits below the button for a line out, above it for a line running up out of the lit part, and inside the map", () => {
    const size = { width: 160, height: 80 };
    const frame = { width: 800, height: 600 };
    const jump = (way: "in" | "out", dir: { x: number; y: number }) => ({ way, dir }) as Jump;
    const gap = JUMP.button / 2 + JUMP.gap;
    // A lit part above the button, its bottom just above the button.
    expect(previewAt({ x: 300, y: 200 }, size, frame, jump("out", { x: 0, y: 1 }), { x: 250, y: 120, width: 100, height: 68 })).toEqual({ x: 220, y: 200 + gap });
    // A line in from above: above the button, centred on the line, clear of the lit part below.
    expect(previewAt({ x: 300, y: 300 }, size, frame, jump("in", { x: 0, y: -1 }), { x: 250, y: 312, width: 100, height: 68 })).toEqual({ x: 220, y: 300 - gap - 80 });
    // Kept inside the frame, JUMP.margin from its edges, and above the button when there's no room below it.
    expect(previewAt({ x: 10, y: 300 }, size, frame, jump("out", { x: 0, y: 1 }), { x: -40, y: 220, width: 100, height: 68 })).toEqual({ x: JUMP.margin, y: 300 + gap });
    expect(previewAt({ x: 300, y: 560 }, size, frame, jump("out", { x: 1, y: 0 }), { x: 100, y: 520, width: 188, height: 68 })).toEqual({ x: 220, y: 520 - JUMP.gap - 80 });
  });

  it("drops below the lit part, still centred on the button, for a line out of its side", () => {
    const size = { width: 160, height: 80 };
    const frame = { width: 800, height: 600 };
    // The line leaves the part's right side 40px above its bottom.
    const part = { x: 188, y: 160, width: 100, height: 80 };
    const at = previewAt({ x: 300, y: 200 }, size, frame, { dir: { x: 1, y: 0 } }, part);
    expect(at).toEqual({ x: 220, y: part.y + part.height + JUMP.gap });
    // A line out of the left side, with no room below in the frame: above the part instead.
    const low = { x: 512, y: 480, width: 100, height: 80 };
    expect(previewAt({ x: 500, y: 520 }, size, frame, { dir: { x: -1, y: 0 } }, low)).toEqual({ x: 420, y: low.y - JUMP.gap - 80 });
  });

  it("never covers the lit part, for the lines of a real drawing, nor for lines out of its sides", async () => {
    const { full, jumps } = await laid();
    const plan = full.parts.find((p) => p.id === "plan")!;
    const frame = { width: 2000, height: 2000 };
    const sides = [
      { line: "side-right", at: { x: plan.x + plan.width, y: plan.y + 20 }, dir: { x: 1, y: 0 } },
      { line: "side-left", at: { x: plan.x, y: plan.y + plan.height / 2 }, dir: { x: -1, y: 0 } },
    ] as Jump[];
    for (const j of [...jumps("plan"), ...sides]) {
      const at = previewAt(buttonAt(j, 1), { width: 120, height: 60 }, frame, j, plan);
      const overlaps = at.x < plan.x + plan.width && at.x + 120 > plan.x && at.y < plan.y + plan.height && at.y + 60 > plan.y;
      expect(overlaps, j.line).toBe(false);
    }
  });
});

describe("jump buttons on one side of the lit part (#142)", () => {
  // Four lines into a part's top, 14px apart, as the server spaces them, and one into its bottom.
  const top = [0, 1, 2, 3].map((k) => ({ line: `t${k}`, at: { x: 100 + 14 * k, y: 50 }, dir: { x: 0, y: -1 } }));
  const bottom = { line: "b", at: { x: 104, y: 120 }, dir: { x: 0, y: 1 } };
  const sizes = (jumps: typeof top, zoom: number) => Object.fromEntries([...buttonsAt(jumps, zoom)].map(([line, b]) => [line, b.size]));

  it("are each on its line, JUMP.pad clear of the part, never moved along the side", () => {
    for (const zoom of [2, 1, 0.5, 0.25]) for (const [line, b] of buttonsAt([...top, bottom], zoom)) expect(b).toEqual(buttonAt([...top, bottom].find((j) => j.line === line)!, zoom, b.size));
  });

  it("shrink where lines crowd, so every line keeps its button at any zoom", () => {
    // 28px apart on the screen: full size.
    expect(sizes(top, 2)).toEqual({ t0: JUMP.button, t1: JUMP.button, t2: JUMP.button, t3: JUMP.button });
    // 14px apart, as the server spaces lines, at 100%: JUMP.space apart.
    expect(sizes(top, 1)).toEqual({ t0: 12, t1: 12, t2: 12, t3: 12 });
    // 7px apart at 50%, and down to JUMP.least, never gone.
    expect(sizes(top, 0.5)).toEqual({ t0: 5, t1: 5, t2: 5, t3: 5 });
    expect(sizes(top, 0.1)).toEqual({ t0: JUMP.least, t1: JUMP.least, t2: JUMP.least, t3: JUMP.least });
  });

  it("never touch each other on the screen while there is room for them", () => {
    for (const zoom of [2, 1.5, 1, 0.8, 0.7, 0.5, 0.45]) {
      const shown = [...buttonsAt(top, zoom).values()].sort((a, b) => a.x - b.x);
      for (let k = 1; k < shown.length; k++) expect((shown[k].x - shown[k - 1].x) * zoom - shown[k].size).toBeGreaterThanOrEqual(JUMP.space - 1e-6);
    }
  });

  it("only ever grow as the zoom rises", () => {
    const uneven = [0, 20, 30, 33, 70].map((x, k) => ({ line: `u${k}`, at: { x, y: 50 }, dir: { x: 0, y: -1 } }));
    let before: Record<string, number> = {};
    for (let zoom = 0.1; zoom <= 10; zoom *= 1.1) {
      const now = sizes(uneven, zoom);
      expect(Object.keys(now)).toHaveLength(5);
      for (const [line, size] of Object.entries(before)) expect(now[line]).toBeGreaterThanOrEqual(size);
      before = now;
    }
  });

  it("are one size round the part, the size its most crowded side leaves, at any zoom", () => {
    const side = [{ line: "l", at: { x: 90, y: 80 }, dir: { x: -1, y: 0 } }];
    for (const zoom of [2, 1, 0.5, 0.1]) {
      const crowded = sizes(top, zoom).t0;
      expect(sizes([...top, bottom, ...side], zoom)).toEqual({ t0: crowded, t1: crowded, t2: crowded, t3: crowded, b: crowded, l: crowded });
    }
    // A side with one line each: nothing crowds, so full size.
    expect(sizes([top[0], bottom], 0.1)).toEqual({ t0: JUMP.button, b: JUMP.button });
  });
});

describe("the zone round a lit part and its buttons (#142)", () => {
  const inside = (zone: { x: number; y: number }[], p: { x: number; y: number }) =>
    zone.every((a, k) => {
      const b = zone[(k + 1) % zone.length];
      return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= -1e-9;
    });
  const part = { x: 0, y: 0, width: 200, height: 60 };

  it("holds the part, every button and the way from the part to each, at any zoom", () => {
    for (const zoom of [2, 1, 0.5]) {
      const out = (JUMP.button / 2 + JUMP.pad) / zoom;
      const buttons = [{ x: -40 / zoom, y: 60 + out }, { x: 100, y: -out }, { x: 220, y: 30 }];
      const zone = zoneOf(part, buttons, zoom);
      for (const b of buttons) {
        for (let t = 0; t <= 1; t += 0.1) expect(inside(zone, { x: 100 + (b.x - 100) * t, y: 30 + (b.y - 30) * t })).toBe(true);
        expect(inside(zone, { x: b.x + JUMP.button / 2 / zoom, y: b.y })).toBe(true);
      }
    }
  });

  it("is cut once wherever another part, box or note icon is, however they overlap", () => {
    // A scope's box with a part in it, and a note icon hanging over that part and past the box.
    const boxes = [
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 20, y: 20, width: 40, height: 30 },
      { x: 50, y: 40, width: 70, height: 20 },
    ];
    const cut = disjoint(boxes);
    // An even-odd fill of a frame round them all and the cuts: a point is cut when it is in
    // exactly one cut, which is so wherever it is in any box, and nowhere else.
    const count = (p: { x: number; y: number }) => cut.filter((r) => p.x > r.x && p.x < r.x + r.width && p.y > r.y && p.y < r.y + r.height).length;
    for (let x = -5; x < 130; x += 3.7)
      for (let y = -5; y < 110; y += 3.7) {
        const inBox = boxes.some((r) => x > r.x && x < r.x + r.width && y > r.y && y < r.y + r.height);
        expect(count({ x, y }), `${x},${y}`).toBe(inBox ? 1 : 0);
      }
  });

  it("reaches only JUMP.reach past the part where no button is", () => {
    const zone = zoneOf(part, [], 1);
    expect(inside(zone, { x: 100, y: 60 + JUMP.reach - 1 })).toBe(true);
    expect(inside(zone, { x: 100, y: 60 + JUMP.reach + 1 })).toBe(false);
  });

  it("is drawn behind the lit part's buttons, unseen, and a click in it follows nothing", async () => {
    const html = await drawn("plan");
    expect(html).toMatch(/<svg class="flow-jump-zone nodrag"[^>]*aria-hidden="true"[^>]*><clipPath id="([^"]+)"><path clip-rule="evenodd" d="[^"]+"><\/path><\/clipPath><polygon points="[^"]+" clip-path="url\(#\1\)"><\/polygon><\/svg><button type="button" class="flow-jump /);
    expect(css).toMatch(/\.flow-jump-zone polygon \{ fill: transparent; stroke: none; pointer-events: all;/);
    expect(fs.readFileSync(path.join(__dirname, "../src/components/flow/FlowCanvas.tsx"), "utf8")).toContain('closest("button, a, .flow-jump-zone")');
  });
});

describe("activating a jump button", () => {
  it("centres the part at the other end, keeping the zoom", () => {
    const box = { x: 100, y: 200, width: 100, height: 50 };
    expect(jumpView({ x: 0, y: 0, zoom: 1.5 }, box, { width: 800, height: 600 }, INSET)).toEqual({ zoom: 1.5, x: 400 - 150 * 1.5, y: 300 - 225 * 1.5 });
  });

  it("zooms out just enough to fit a part that wouldn't fit", () => {
    const wide = { x: 0, y: 0, width: 1520, height: 50 };
    const v = jumpView({ x: 0, y: 0, zoom: 1 }, wide, { width: 800, height: 600 }, INSET);
    // The room the frame leaves a fitted drawing, 760 pixels across.
    expect(v.zoom).toBeCloseTo(0.5);
    expect(v.x + (wide.x + wide.width / 2) * v.zoom).toBeCloseTo(400);
  });

  it("zooms out only as far as a compact frame's room needs, in an embed", () => {
    // 776 pixels across: the room a compact frame 800 wide leaves, but not a full-size one.
    const wide = { x: 0, y: 0, width: 776, height: 50 };
    expect(jumpView({ x: 0, y: 0, zoom: 1 }, wide, { width: 800, height: 600 }, COMPACT_INSET).zoom).toBe(1);
    expect(jumpView({ x: 0, y: 0, zoom: 1 }, wide, { width: 800, height: 600 }, INSET).zoom).toBeCloseTo(760 / 776);
  });

  it("lands there, lighting the part, with no preview left, the focus moving to the frame, and to the part once there", () => {
    vi.useFakeTimers();
    try {
      const l = landing("check");
      expect(l.moves).toEqual([{ view: { x: 1, y: 2, zoom: 1.5 }, duration: JUMP.duration }]);
      expect(l.preview()).toBeUndefined();
      expect(l.frame.focus).toHaveBeenCalledOnce();
      expect(l.part.focus).not.toHaveBeenCalled();
      vi.advanceTimersByTime(JUMP.duration);
      expect(l.part.focus).toHaveBeenCalledOnce();
      // The focus elsewhere on the page stays where it is.
      const away = landing("check", { focused: false });
      vi.advanceTimersByTime(JUMP.duration);
      expect(away.frame.focus).not.toHaveBeenCalled();
      expect(away.part.focus).not.toHaveBeenCalled();
      // At once, for a reader who asks for less motion.
      expect(landing("check", { reduced: true }).moves[0].duration).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves in one quick ease out, or at once when the reader asks for less motion", () => {
    const eased = jumpMotion(false);
    expect(eased.duration).toBe(JUMP.duration);
    expect(JUMP.duration).toBe(400);
    expect(eased.ease!(0)).toBe(0);
    expect(eased.ease!(1)).toBe(1);
    expect(eased.ease!(0.5)).toBeGreaterThan(0.5);
    expect(jumpMotion(true)).toEqual({ duration: 0 });
  });
});

describe("Back", () => {
  const stop = (lit: string): Stop => ({ view: { x: lit.length, y: 0, zoom: 1 }, lit });

  it("is disabled and grey with nothing to go back to", () => {
    const html = renderToStaticMarkup(<BackControl onBack={() => {}} />);
    expect(html).toMatch(/^<span class="flow-back"><button type="button" class="flow-back-button" aria-label="Back, nothing to go back to" disabled="">/);
    expect(html).not.toContain("flow-back-tip");
    expect(css).toContain(".flow-pills .flow-back-button:disabled { color: #9ba1ac; background: transparent; cursor: default; }");
  });

  it("after a jump, names where it goes back to, with a tooltip above the pill", () => {
    const html = renderToStaticMarkup(<BackControl to="Plan the week's dinners" onBack={() => {}} />);
    expect(html).toContain('aria-label="Back to Plan the week&#x27;s dinners"');
    expect(html).not.toContain("disabled");
    expect(html).toContain('<span class="flow-back-tip" aria-hidden="true">Back to <strong>Plan the week&#x27;s dinners</strong> <kbd>⌫</kbd></span>');
    expect(css).toContain(".flow-pills .flow-back-button:not(:disabled) { background: #eef0f3; color: var(--ink); }");
  });

  it("walks back over several jumps, each to the view and the part lit before it, keeping a short history", async () => {
    const { full } = await laid();
    let h: History = { drawing: full, stops: [] };
    h = jumped(h, stop("a"));
    h = jumped(h, stop("bb"));
    let back = wentBack(h);
    expect(back.to).toEqual(stop("bb"));
    back = wentBack(back.history);
    expect(back.to).toEqual(stop("a"));
    expect(wentBack(back.history)).toEqual({ history: { drawing: full, stops: [] } });
    for (let i = 0; i < 30; i++) h = jumped(h, stop("x".repeat(i + 1)));
    expect(h.stops).toHaveLength(JUMP.history);
    expect(wentBack(h).to).toEqual(stop("x".repeat(30)));
  });

  it("forgets the jumps when Flow only or Descriptions shows another layout, whose parts sit elsewhere, and when it switches back", async () => {
    const drawings = laidOut(await layOut(dinners));
    const h = jumped({ drawing: drawings.full, stops: [] }, stop("list"));
    expect(historyOf(h, drawings.full)).toBe(h);
    const flowOnly = historyOf(h, drawings.flow);
    expect(flowOnly).toEqual({ drawing: drawings.flow, stops: [] });
    expect(wentBack(flowOnly).to).toBeUndefined();
    expect(historyOf(flowOnly, drawings.full).stops).toEqual([]);
  });

  it("lands as a jump does, so going back from a jump button, gone once its part is lit no longer, leaves no preview and keeps the focus in the frame", () => {
    vi.useFakeTimers();
    try {
      // Back to the plan, a jump from which had lit the check.
      const l = landing("plan", { before: { jump: "check" } });
      expect(litOf(l.lights)).toBe("plan");
      expect(l.moves).toEqual([{ view: { x: 1, y: 2, zoom: 1.5 }, duration: JUMP.duration }]);
      expect(l.preview()).toBeUndefined();
      expect(l.frame.focus).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(JUMP.duration);
      expect(l.part.focus).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
