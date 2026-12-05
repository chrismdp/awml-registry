import type { Inset, Size, Viewport } from "../viewport";
import type { Drawing, Point, Rect, Route } from "./drawing";

// Jumping along a line (#137): the part lit has a round button where each of
// its lines meets it, which moves the camera to the part at the line's other
// end, and lights it. Back walks the jumps back. This is the geometry; the
// buttons and the preview are drawn in FlowCanvas.tsx, and Back in Drawing.tsx.

// A button's size and how far its middle sits out from the lit part's edge,
// on the screen; the gap between it and its preview, and the preview's least
// distance from the frame's edges; how long the camera takes; how long a
// touch shows the preview before it jumps; and how many jumps Back keeps.
export const JUMP = { button: 24, out: 12, gap: 8, margin: 8, duration: 400, touch: 350, history: 10 };

// A jump along one of the lit part's lines to the part at its other end,
// `to`, named `name`: "out" when the line runs out of the lit part, "in" when
// it runs into it. `at` is where the line meets the lit part, at the route's
// `end`, and `dir` the way the line leaves it from there.
export type Jump = { line: string; to: string; name: string; way: "out" | "in"; end: "start" | "end"; at: Point; dir: Point; label?: string };

// Where a jump started: the view, and the part lit, for Back.
export type Stop = { view: Viewport; lit: string };

// What a part, or a box that holds nothing, is called.
export function nameOf(d: Pick<Drawing, "parts" | "scopes">, id: string): string {
  const part = d.parts.find((p) => p.id === id);
  if (part) return part.lines.join(" ");
  const scope = d.scopes.find((s) => s.id === id);
  return scope ? scope.lines.join(" ") || scope.name : id;
}

// The lit part's jumps: one for each line with it at one end and, at the
// other, a part or box that can be lit, which is only ever one the drawing
// shows. A line's way is the way its arrow points, or from its start to its
// end when it points both ways or neither. Each line is looked at once.
export function jumpsOf(d: Pick<Drawing, "parts" | "scopes" | "lines">, lit: string, routes: Map<string, Route>, lightable: { has(id: string): boolean }): Jump[] {
  const jumps: Jump[] = [];
  for (const line of d.lines) {
    if (line.from === line.to || (line.from !== lit && line.to !== lit)) continue;
    const start = line.from === lit;
    const to = start ? line.to : line.from;
    const points = routes.get(line.id)?.points;
    if (!lightable.has(to) || !points || points.length < 2) continue;
    const along = start ? points : [...points].reverse();
    const at = along[0];
    const next = along.find((p) => Math.hypot(p.x - at.x, p.y - at.y) > 0.01);
    if (!next) continue;
    const length = Math.hypot(next.x - at.x, next.y - at.y);
    const backwards = line.arrowStart && !line.arrowEnd;
    jumps.push({
      line: line.id,
      to,
      name: nameOf(d, to),
      way: start !== backwards ? "out" : "in",
      end: start ? "start" : "end",
      at,
      dir: { x: (next.x - at.x) / length, y: (next.y - at.y) / length },
      ...(line.label ? { label: line.label.lines.join(" ") } : {}),
    });
  }
  return jumps;
}

// A jump button's middle, in the drawing, at `zoom`: on its line, JUMP.out
// on the screen out from the lit part's edge.
export const buttonAt = (j: Pick<Jump, "at" | "dir">, zoom: number): Point => ({ x: j.at.x + (j.dir.x * JUMP.out) / zoom, y: j.at.y + (j.dir.y * JUMP.out) / zoom });

// Which way a button's arrow points, in degrees from pointing right: the way
// its line runs, out of the lit part or into it, to a hundredth of a degree.
export function arrowAngle(j: Pick<Jump, "way" | "dir">) {
  const runs = j.way === "out" ? j.dir : { x: -j.dir.x, y: -j.dir.y };
  return Math.round((Math.atan2(runs.y, runs.x) * 18000) / Math.PI) / 100 + 0;
}

// Where a preview of `size` goes in the frame, its top left, for the button
// whose middle is at `button` in the frame: centred on it, just below it, or
// just above it when its line runs up out of the lit part, so it never covers
// the part the reader is on; and inside the frame.
export function previewAt(button: Point, size: Size, frame: Size, j: Pick<Jump, "dir">): Point {
  const gap = JUMP.button / 2 + JUMP.gap;
  const above = Math.abs(j.dir.y) >= Math.abs(j.dir.x) && j.dir.y < 0;
  const inside = (at: number, length: number, room: number) => Math.max(JUMP.margin, Math.min(at, room - JUMP.margin - length));
  return {
    x: inside(button.x - size.width / 2, size.width, frame.width),
    y: inside(above ? button.y - gap - size.height : button.y + gap, size.height, frame.height),
  };
}

// The view a jump lands on: `box`, the part at the other end, centred in the
// frame, at the zoom of `view`, or less when that wouldn't fit it in the room
// a fitted drawing leaves, inside `inset`, the frame's own (INSET, or an
// embed's COMPACT_INSET).
export function jumpView(view: Viewport, box: Rect, frame: Size, inset: Inset): Viewport {
  const room = { width: frame.width - inset.left - inset.right, height: frame.height - inset.top - inset.bottom };
  const zoom = Math.max(0.1, Math.min(view.zoom, room.width / box.width, room.height / box.height));
  return { zoom, x: frame.width / 2 - (box.x + box.width / 2) * zoom, y: frame.height / 2 - (box.y + box.height / 2) * zoom };
}

// How the camera moves on a jump, or back: one quick ease out, or at once for
// a reader who asks for less motion.
const easeOut = (t: number) => 1 - (1 - t) ** 3;
export const jumpMotion = (reduced: boolean): { duration: number; ease?: (t: number) => number } =>
  reduced ? { duration: 0 } : { duration: JUMP.duration, ease: easeOut };

// The jumps Back walks back, the latest last, made on the drawing shown. Flow
// only and Descriptions show another layout, whose parts sit elsewhere or
// aren't drawn, so a switch forgets them, and a switch back doesn't bring them back.
export type History = { drawing: Drawing; stops: Stop[] };
export const historyOf = (h: History, drawing: Drawing): History => (h.drawing === drawing ? h : { drawing, stops: [] });

// The history with `stop` the latest, keeping the last few.
export const jumped = (h: History, stop: Stop): History => ({ ...h, stops: [...h.stops, stop].slice(-JUMP.history) });

// Where Back goes, the latest jump's start, if any, and the history without it.
export const wentBack = (h: History): { to?: Stop; history: History } => {
  const to = h.stops.at(-1);
  return to ? { to, history: { ...h, stops: h.stops.slice(0, -1) } } : { history: h };
};
