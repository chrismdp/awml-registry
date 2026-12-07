"use client";

import "@xyflow/react/dist/base.css";
import {
  EdgeLabelRenderer,
  Handle,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  useStore,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeMouseHandler,
  type NodeProps,
  type Viewport,
} from "@xyflow/react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { PartLink } from "@/server/part-links";
import {
  chevronAt,
  connections,
  DESCRIPTION,
  lineRoutes,
  pointAlong,
  type Connected,
  type Drawing,
  type DrawnLine,
  type DrawnPart,
  type DrawnScope,
  type Note,
  type Point,
  type Rect,
  type Route,
} from "./drawing";
import { LabelGraphic, LineGraphic, NoteIcon, NOTE_R, PartGraphic, roundedPath, ScopeGraphic } from "./Graphic";
import type { Inset } from "../viewport";
import { arrowAngle, buttonsAt, disjoint, JUMP, jumpMotion, jumpsOf, jumpView, previewAt, zoneOf, type Jump, type Stop } from "./jumps";
import { startPhysics, type Body, type Physics } from "./physics";
import { clickOf, DRAG, Gesture, hrefOf, Press, tapOf } from "../links";
import { notesBy, wholeNotes } from "./StaticDrawing";
import { fieldName, valueText, wasText, wordsOf } from "./changes";

// React Flow drawing what the server laid out, so a dragged part takes its
// lines with it (issue #62). It starts exactly where the server's SVG was
// (Drawing.tsx), each piece drawn by the same markup (Graphic.tsx), and
// tells the page once it shows, for the page to hide the SVG. The physics
// (physics.ts) then tidies the drawing from there, and nudges what a dragged
// part overlaps out of its way (#78). Nothing dragged is kept. The part the
// pointer is over, or the keyboard is on, or a tap lit, is lit, and everything
// not connected to it is knocked back. A part's description opens under its
// label from the chevron by it, growing the part where it is (#114). The lit
// part has a button where each of its lines meets it, which previews the part
// at the line's other end and moves the camera there (#137, jumps.ts).

// What the page's controls and keyboard ask of the drawing.
export type FlowApi = {
  zoomBy(factor: number): void;
  panBy(dx: number, dy: number): void;
  fit(): void;
  actualSize(): void;
  // A part's or box's box in the frame, for a menu beside it.
  rectOf(id: string): Rect | undefined;
  // Goes back to where a jump started, lighting the part lit there (#137).
  back(stop: Stop): void;
  // Moves the view to a part, lit, as a jump lands on one: a comparison's
  // summary shows the first such change so (#141).
  show(id: string): void;
};

// What a lit part's jump buttons do: jump, and preview a jump, or stop.
export type JumpOn = { jump: (j: Jump) => void; preview: (j: Jump | undefined) => void };

type Shared = {
  id: string;
  links: Map<string, PartLink>;
  hrefs: Record<string, string>;
  notes: Map<string, Note[]>;
  target?: string;
  // The part whose menu is open.
  menuFor?: string;
  onNote: (title: string, notes: Note[]) => void;
  // The parts whose descriptions are open, and what opens or closes one
  // (#114): none where the drawing shows labels only, as an embed does.
  open?: Set<string>;
  onOpen?: (id: string) => void;
  // The lit part's jumps (#137), carried by the lit part alone.
  jumps?: Jump[];
  jumpOn?: JumpOn;
};
type PartData = Shared & { part: DrawnPart };
type ScopeData = Shared & { scope: DrawnScope; hull?: boolean };
type NotesData = Shared & { whole: Note[] };
// `route`: how it runs, with its ends where they are; `along`: where its label
// has slid to along it, as a fraction of its length; `lit`: whether it is
// connected to the part lit; `bare`: the end whose arrowhead is hidden while a
// jump along it into the lit part is previewed (#137).
type LineData = { id: string; line: DrawnLine; route?: Route; along?: number; lit?: boolean; bare?: "start" | "end" };
type PartNode = Node<PartData, "part">;
type ScopeNode = Node<ScopeData, "scope">;
type NotesNode = Node<NotesData, "notes">;
type FlowNode = PartNode | ScopeNode | NotesNode;
type FlowEdge = Edge<LineData, "line">;

export type FlowCanvasProps = {
  drawing: Drawing;
  id: string;
  links: PartLink[];
  hrefs: Record<string, string>;
  // Where the server's SVG shows the drawing, for React Flow to start from.
  viewport: Viewport;
  // The part the address's fragment names, outlined.
  target?: string;
  // The part whose menu is open.
  menuFor?: string;
  onReady: () => void;
  onApi: (api: FlowApi) => void;
  onNote: (title: string, notes: Note[]) => void;
  // A press on a linked part, or a box on a system's map, that didn't drag.
  onFollow: (id: string, e: { ctrlKey: boolean; metaKey: boolean; button?: number }) => void;
  // A jump along a line (#137), with where it started, for Back.
  onJump: (from: Stop) => void;
  fitOf: (box: Rect) => Viewport;
  // The room a fitted drawing leaves at the frame's edges, which a jump fits a part in.
  inset: Inset;
  // What the drawing opens framed on, and is fitted to on a resize until the
  // reader moves it or fits the whole, when not the whole drawing, as a
  // comparison opens on what changed (#141).
  focus?: Rect;
  // Whether a part's description may be opened (#114): not in an embed,
  // which shows labels only.
  descriptions: boolean;
};

const NONE = new Set<string>();

type Flips = { of: Drawing; ids: Set<string> };

// The flips for the drawing shown, with `id` flipped if given. Flips made in
// another drawing are dropped, so a drawing a switch brings back starts as
// the server laid it out, as its physics does.
export function flipsOf(flips: Flips, drawing: Drawing, id?: string): Flips {
  const ids = new Set(flips.of === drawing ? flips.ids : NONE);
  if (id === undefined) return flips.of === drawing ? flips : { of: drawing, ids };
  if (!ids.delete(id)) ids.add(id);
  return { of: drawing, ids };
}

export default function FlowCanvas(p: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...p} />
    </ReactFlowProvider>
  );
}

function Canvas(p: FlowCanvasProps) {
  const { drawing, onReady, onApi, fitOf } = p;
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges] = useState<FlowEdge[]>([]);
  const physics = useRef<Physics>(undefined);
  const press = useRef(new Press());
  const gesture = useRef(new Gesture());
  const flow = useReactFlow<FlowNode, FlowEdge>();
  const initialised = useNodesInitialized();
  const ready = useRef(false);

  // The parts whose descriptions the reader has opened, or closed in a
  // drawing laid out with them open (#114), for the drawing shown: a new
  // drawing, from a switch, starts as the server laid it out, and so does
  // the one before when a switch brings it back.
  const [kept, setFlips] = useState<Flips>({ of: drawing, ids: NONE });
  const flips = flipsOf(kept, drawing);
  if (flips !== kept) setFlips(flips);
  const flipped = flips.ids;
  const open = useMemo(
    () =>
      p.descriptions
        ? new Set(drawing.parts.filter((q) => q.description && Boolean(drawing.opened) !== flipped.has(q.id)).map((q) => q.id))
        : NONE,
    [p.descriptions, drawing, flipped],
  );
  // Opens or closes a part's description, growing or shrinking it where it
  // is, and nudging what it then overlaps out of its way.
  const onOpen = useCallback(
    (id: string) => {
      const part = drawing.parts.find((q) => q.id === id);
      if (!part?.description) return;
      setFlips(flipsOf(flips, drawing, id));
      physics.current?.resize(id, open.has(id) ? part.description.closed : part.description.opened);
    },
    [drawing, flips, open],
  );
  const shared = useMemo(
    () => ({
      id: p.id,
      links: new Map(p.links.map((l) => [l.part, l])),
      hrefs: p.hrefs,
      notes: notesBy(drawing.notes),
      target: p.target,
      menuFor: p.menuFor,
      onNote: p.onNote,
      open,
      ...(p.descriptions ? { onOpen } : {}),
    }),
    [p.id, p.links, p.hrefs, drawing.notes, p.target, p.menuFor, p.onNote, open, p.descriptions, onOpen],
  );
  const latest = useRef(shared);
  const follow = useRef(p.onFollow);
  useEffect(() => {
    latest.current = shared;
    follow.current = p.onFollow;
  });

  // The page shows React Flow, and hides its SVG, once every part is drawn,
  // and the drawing then settles from there.
  useEffect(() => {
    if (!initialised || ready.current || !nodes.length) return;
    ready.current = true;
    requestAnimationFrame(() => {
      onReady();
      physics.current?.open();
    });
  }, [initialised, nodes.length, onReady]);

  // What lights a part (litOf), and the part lit.
  const [lit, setLit] = useState<string>();
  const lights = useRef<Lights>({});
  const light = useCallback((change: Lights) => setLit(litOf(Object.assign(lights.current, change))), []);
  // The line whose jump from the part lit is previewed (#137).
  const [preview, setPreview] = useState<string>();

  // Whether the reader has left the drawing fitted, so a resize fits it again.
  const fitted = useRef(true);
  // What the drawing is fitted to while the reader leaves it fitted: the
  // focus the drawing shown opened framed on (#141), until Fit fits the
  // whole, or else the whole.
  const focus = useRef(p.focus);
  useEffect(() => {
    focus.current = p.focus;
  }, [p.focus]);
  const fitView = useCallback((nodes: Node[]) => fitOf(focus.current ?? boundsOf(nodes)), [fitOf]);
  const frameOf = useCallback(() => document.querySelector<HTMLElement>(`[data-flow="${p.id}"]`), [p.id]);
  useEffect(() => {
    onApi({
      zoomBy: (factor) => {
        fitted.current = false;
        const v = flow.getViewport();
        const frame = frameOf();
        const cx = (frame?.clientWidth ?? 0) / 2;
        const cy = (frame?.clientHeight ?? 0) / 2;
        const zoom = Math.min(2.5, Math.max(0.1, v.zoom * factor));
        flow.setViewport({ zoom, x: cx - ((cx - v.x) * zoom) / v.zoom, y: cy - ((cy - v.y) * zoom) / v.zoom }, { duration: 120 });
      },
      panBy: (dx, dy) => {
        fitted.current = false;
        const v = flow.getViewport();
        flow.setViewport({ ...v, x: v.x + dx, y: v.y + dy });
      },
      fit: () => {
        fitted.current = true;
        focus.current = undefined;
        flow.setViewport(fitOf(boundsOf(flow.getNodes())), { duration: 200 });
      },
      actualSize: () => {
        fitted.current = false;
        const v = flow.getViewport();
        flow.setViewport({ ...v, zoom: 1 }, { duration: 120 });
      },
      rectOf: (id) => {
        const n = flow.getInternalNode(id);
        if (!n) return undefined;
        const v = flow.getViewport();
        const { x, y } = n.internals.positionAbsolute;
        return { x: x * v.zoom + v.x, y: y * v.zoom + v.y, width: (n.width ?? 0) * v.zoom, height: (n.height ?? 0) * v.zoom };
      },
      back: (stop) => {
        const frame = frameOf();
        if (!frame) return;
        fitted.current = false;
        opening.current = "done";
        landOn(stop.lit, stop.view, { flow, frame, light, preview: setPreview, reduced: reducedMotion() });
      },
      show: (id) => {
        const frame = frameOf();
        const n = flow.getInternalNode(id);
        if (!frame || !n) return;
        fitted.current = false;
        opening.current = "done";
        const box = { ...n.internals.positionAbsolute, width: n.width ?? 0, height: n.height ?? 0 };
        const view = jumpView(flow.getViewport(), box, { width: frame.clientWidth, height: frame.clientHeight }, p.inset);
        landOn(id, view, { flow, frame, light, preview: setPreview, reduced: reducedMotion() });
      },
    });
  }, [flow, onApi, fitOf, frameOf, light, p.inset]);

  // A drawing left fitted is fitted again when its frame changes size, as the
  // server's SVG is.
  useEffect(() => {
    const frame = frameOf();
    if (!frame) return;
    const resized = new ResizeObserver(() => fitted.current && flow.setViewport(fitView(flow.getNodes())));
    resized.observe(frame);
    return () => resized.disconnect();
  }, [flow, fitView, frameOf]);

  // The drawing, starting where the server laid it out, which the physics then
  // moves. As it settles, a drawing left fitted is fitted to where it comes to
  // rest, the view easing there with it, unless the reader drags a part or
  // moves the view first. A new drawing, from the Flow only switch, starts
  // where the server laid it out, and is fitted to the frame as it settles.
  const first = useRef(true);
  const opening = useRef<{ from: Viewport; to: Viewport } | "done">(undefined);
  // The lines routed again as a part moved, for this drawing (lineRoutes,
  // #126): the physics says which, and the lines drawn are routed by them.
  const rerouted = useMemo(() => new Set<string>(), [drawing]);
  useEffect(() => {
    let stopped = false;
    let drawn = false;
    opening.current = undefined;
    if (!first.current) fitted.current = true;
    first.current = false;
    const sim = startPhysics(
      drawing,
      (bodies, hulls, opened, along) => {
        if (stopped) return;
        const next = nodesOf(drawing, bodies, hulls, latest.current);
        if (!drawn) {
          drawn = true;
          setNodes(next);
        } else {
          const at = new Map(next.map((n) => [n.id, n]));
          setNodes((old) =>
            old.map((n) => {
              const m = at.get(n.id);
              return m ? { ...n, position: m.position, width: m.width, height: m.height } : n;
            }),
          );
        }
        // Each label where it has slid to along its line.
        setEdges((old) => {
          if (old.every((e) => e.data?.along === along.get(e.id))) return old;
          return old.map((e) => (e.data?.along === along.get(e.id) ? e : { ...e, data: { ...e.data!, along: along.get(e.id) } }));
        });
        const was = opening.current;
        if (opened === 0 || was === "done") return;
        if (fitted.current) {
          const view = was ?? { from: flow.getViewport(), to: fitView(nodesOf(drawing, sim.rest.bodies, sim.rest.hulls, latest.current)) };
          opening.current = view;
          flow.setViewport({
            x: view.from.x + (view.to.x - view.from.x) * opened,
            y: view.from.y + (view.to.y - view.from.y) * opened,
            zoom: view.from.zoom + (view.to.zoom - view.from.zoom) * opened,
          });
        }
        if (opened >= 1) opening.current = "done";
      },
      () => {},
      rerouted,
    );
    physics.current = sim;
    setEdges(linesOf(drawing, p.id));
    if (ready.current) sim.open();
    return () => {
      stopped = true;
      sim.stop();
      physics.current = undefined;
    };
    // `shared` changing (a fragment, say) restyles the nodes below, without laying out again.
  }, [drawing, p.id, setNodes, flow, fitView, rerouted]);

  // The outlined part, the open menu and the links change only what nodes
  // carry and what they are called.
  useEffect(() => {
    setNodes((old) => old.map((n) => labelled(n, shared)));
  }, [shared, setNodes]);

  // The part lit (litOf). A touch has no hover, so a tap lights a part instead,
  // and a second tap follows it (tapOf). What is connected to each part is
  // worked out once for a drawing, and lighting one marks only what is
  // connected to it, so React Flow redraws only those, and flow.css knocks back
  // the rest. The part lit has a jump button on each of its lines (#137), and
  // while one is hovered or focused, its preview shows, and a line into the
  // lit part runs into it without its arrowhead.
  const connected = useMemo(() => connections(drawing), [drawing]);
  const near = lit === undefined ? undefined : connected.get(lit);
  const served = useMemo(() => servedOf(drawing), [drawing]);
  const routed = useMemo(() => routedLines(edges, nodes, drawing, served, rerouted), [edges, nodes, drawing, served, rerouted]);
  const jumps = useMemo(
    () => (near && lit !== undefined ? jumpsOf(drawing, lit, new Map(routed.flatMap((e) => (e.data?.route ? [[e.id, e.data.route]] : []))), connected) : []),
    [drawing, lit, near, routed, connected],
  );
  const previewing = jumps.find((j) => j.line === preview);
  const jumpTo = useRef<(j: Jump) => void>(() => {});
  const jumpOn = useMemo<JumpOn>(() => ({ jump: (j) => jumpTo.current(j), preview: (j) => setPreview(j?.line) }), []);
  const shownNodes = useMemo(() => withJumps(litNodes(nodes, near), lit, jumps, jumpOn), [nodes, near, lit, jumps, jumpOn]);
  const shownEdges = useMemo(() => bareLines(litLines(routed, near), previewing), [routed, near, previewing]);

  // A jump moves the camera to the part at the other end of the line, centred
  // at the zoom shown, or less if it wouldn't fit, and lands there (landOn).
  // On a touch screen, which has no hover, the preview shows for a moment first.
  useEffect(() => {
    jumpTo.current = (j) => {
      const { touch, tap } = gesture.current.ended();
      if (touch && !tap) return;
      const go = () => {
        const n = flow.getInternalNode(j.to);
        const frame = frameOf();
        if (!n || !frame || lit === undefined) return;
        const view = flow.getViewport();
        p.onJump({ view, lit });
        fitted.current = false;
        opening.current = "done";
        const box = { ...n.internals.positionAbsolute, width: n.measured.width ?? n.width ?? 0, height: n.measured.height ?? n.height ?? 0 };
        const to = jumpView(view, box, { width: frame.clientWidth, height: frame.clientHeight }, p.inset);
        landOn(j.to, to, { flow, frame, light, preview: setPreview, reduced: reducedMotion() });
      };
      if (!touch) return go();
      setPreview(j.line);
      setTimeout(go, JUMP.touch);
    };
  });
  // The part, or box that holds nothing, an element is in.
  const partAt = (el: EventTarget | null) => {
    const id = (el as Element | null)?.closest?.(".react-flow__node")?.getAttribute("data-id");
    return id && connected.has(id) ? id : undefined;
  };

  const centre = (n: Node) => ({ x: n.position.x + (n.width ?? 0) / 2, y: n.position.y + (n.height ?? 0) / 2 });
  // React Flow gives every node this handler, so it is the same one each render, and a
  // render that changes no node redraws none. A click follows a linked part, or opens the
  // description of a part that leads nowhere (#114); a tap lights it, and a second tap does
  // what a click does. A drag, a pan or a pinch is neither.
  const onNodeClick = useCallback<NodeMouseHandler<FlowNode>>(
    (e, node) => {
      const { links, hrefs, onOpen } = latest.current;
      const { touch, tap } = gesture.current.ended();
      if (!press.current.followsClick() || (touch && !tap) || (e.target as Element).closest("button, a, .flow-jump-zone")) return;
      const does =
        node.type === "part"
          ? clickOf(links.get(node.id), node.data.part.description, Boolean(onOpen))
          : hrefOf(hrefs, node.id)
            ? "follow"
            : null;
      const t = tapOf(lights.current.tap, node.id, does !== null, touch);
      light({ tap: t.lit, jump: undefined });
      if (t.follow && does === "open") onOpen?.(node.id);
      else if (t.follow) follow.current(node.id, e);
    },
    [light],
  );
  // A tap on the background or a line puts out what a tap lit, and a click or
  // a tap there what a jump lit; a click on a node is onNodeClick's.
  const onClick = (e: MouseEvent) => {
    if ((e.target as Element).closest(".react-flow__node")) return;
    const { touch, tap } = gesture.current.ended();
    if (touch && !tap) return;
    light({ tap: tapOf(lights.current.tap, undefined, false, touch).lit, jump: undefined });
  };
  const onAuxClick = (e: MouseEvent) => {
    const id = (e.target as Element).closest(".react-flow__node")?.getAttribute("data-id");
    if (e.button !== 1 || !id || (e.target as Element).closest(".flow-jump-zone") || (!shared.links.has(id) && !hrefOf(shared.hrefs, id))) return;
    e.preventDefault();
    p.onFollow(id, e);
  };

  return (
    <ReactFlow<FlowNode, FlowEdge>
      className={near ? "flow-lit" : undefined}
      nodes={shownNodes}
      edges={shownEdges}
      onPointerOver={(e) => e.pointerType === "mouse" && light({ hover: partAt(e.target) })}
      onPointerLeave={() => light({ hover: undefined })}
      onPointerDownCapture={(e) => gesture.current.down(e)}
      onPointerMoveCapture={(e) => gesture.current.move(e)}
      onPointerCancelCapture={() => gesture.current.cancel()}
      onClick={onClick}
      onFocus={(e) => light({ focus: e.target.matches(":focus-visible") ? partAt(e.target) : undefined })}
      // The focus moving within the part lit, onto one of its jump buttons, leaves it lit.
      onBlur={(e) => partAt(e.relatedTarget) !== lights.current.focus && light({ focus: undefined })}
      onNodesChange={onNodesChange}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      defaultViewport={p.viewport}
      nodesConnectable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      disableKeyboardA11y
      zoomOnScroll={false}
      panOnScroll={false}
      preventScrolling={false}
      zoomOnDoubleClick
      minZoom={0.1}
      maxZoom={2.5}
      nodeDragThreshold={DRAG}
      proOptions={{ hideAttribution: true }}
      onNodeClick={onNodeClick}
      onAuxClick={onAuxClick}
      onMoveStart={(e) => {
        // Only the reader's own pan or zoom has an event.
        if (e) fitted.current = false;
      }}
      onNodeDragStart={(_, n) => {
        press.current.reset();
        opening.current = "done";
        physics.current?.hold(n.id, centre(n));
        // A part the mouse lit stays lit while it is dragged, wherever the pointer goes.
        if (lights.current.hover === n.id) light({ drag: n.id });
      }}
      onNodeDrag={(_, n) => {
        press.current.moved();
        physics.current?.hold(n.id, centre(n));
      }}
      onNodeDragStop={(_, n) => {
        physics.current?.drop(n.id);
        setTimeout(() => press.current.reset());
        light({ drag: undefined });
      }}
    >
      {previewing && lit !== undefined && <JumpPreview key={previewing.line} jump={previewing} jumps={jumps} lit={lit} drawing={drawing} />}
    </ReactFlow>
  );
}

// Whether the reader has asked for less motion, so the camera moves at once.
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

// The box round some nodes, in the drawing's coordinates, with the margin the
// server's layout leaves round a drawing, so Fit fits it as it first showed.
const MARGIN = 12;
function boundsOf(nodes: Node[]): Rect {
  if (!nodes.length) return { x: 0, y: 0, width: 1, height: 1 };
  const abs = new Map(nodes.map((n) => [n.id, n]));
  const at = (n: Node): Point => {
    const parent = n.parentId ? abs.get(n.parentId) : undefined;
    const base = parent ? at(parent) : { x: 0, y: 0 };
    return { x: base.x + n.position.x, y: base.y + n.position.y };
  };
  const rects = nodes.map((n) => ({ ...at(n), width: n.width ?? 0, height: n.height ?? 0 }));
  const x = Math.min(...rects.map((r) => r.x)) - MARGIN;
  const y = Math.min(...rects.map((r) => r.y)) - MARGIN;
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) + MARGIN - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) + MARGIN - y,
  };
}

// What a node is called, for someone who can't see it, and whether it leads
// anywhere: a workflow's box on a map is a link to its page; a linked part
// (#55) a link to its one workflow, or a button for the menu of several,
// saying whether it is open; a part that leads nowhere is still named by
// where it would lead.
function a11y(label: string, link: PartLink | undefined, href: string | undefined, menuOpen: boolean): Pick<Node, "focusable" | "ariaRole" | "ariaLabel" | "domAttributes"> {
  if (href) return { focusable: true, ariaRole: "link", ariaLabel: `Open ${label}` };
  if (!link) return { focusable: false };
  const named = [label, ...link.title.split("\n")].join(". ");
  if (link.to.length === 0) return { focusable: false, ariaRole: "group", ariaLabel: named };
  const several = link.to.length > 1;
  return {
    focusable: true,
    ariaRole: several ? "button" : "link",
    ariaLabel: named,
    ...(several ? { domAttributes: { "aria-haspopup": "menu", "aria-expanded": menuOpen } } : {}),
  };
}

// A node with what it carries and what it is called brought up to date.
export function labelled(n: FlowNode, shared: Shared): FlowNode {
  if (n.type === "part") {
    const label = n.data.part.lines.join(" ");
    const link = shared.links.get(n.id);
    // A changed part (#141) takes the focus, which shows its note card, and is named by what changed.
    const was = n.data.part.was;
    const named = !link && was ? { focusable: true, ariaRole: "group" as const, ariaLabel: `${label}. Changed. ${wasText(was).split("\n").join(". ")}` } : undefined;
    return { ...n, ...(named ?? a11y(label, link, undefined, shared.menuFor === n.id)), data: { ...n.data, ...shared } };
  }
  // A workflow's box on a map is a link to its page, whether or not it holds the outside actions
  // that start other workflows, round which it is drawn as the soft box of a scope.
  const href = hrefOf(shared.hrefs, n.id);
  if (n.type === "scope" && (href || (!n.data.hull && !n.data.scope.holds)))
    return { ...n, ...a11y(n.data.scope.lines.join(" ") || n.data.scope.name, undefined, href, false), data: { ...n.data, ...shared } };
  return { ...n, data: { ...n.data, ...shared } } as FlowNode;
}

// The icon for the notes of the whole drawing, where the server put it.
function notesNode(d: Drawing, shared: Shared, at: Point | undefined): NotesNode[] {
  const whole = wholeNotes(d.notes);
  if (!at || !whole.length) return [];
  return [
    {
      id: "notes-of-the-drawing",
      type: "notes",
      position: { x: at.x - NOTE_R, y: at.y - NOTE_R },
      width: 2 * NOTE_R,
      height: 2 * NOTE_R,
      draggable: false,
      selectable: false,
      focusable: false,
      data: { ...shared, whole },
    },
  ];
}

// The nodes where the physics has them, with each scope that holds parts
// drawn behind the lines as the soft box the physics keeps round wherever
// they are (physics.ts), nested scopes inside. Such a scope is the
// background its parts sit on, so dragging or pinching it pans and zooms, on
// a phone too, rather than moving it. Before the physics has moved anything,
// they are where the server's SVG has them (atServer).
export function nodesOf(d: Drawing, bodies: Body[], boxes: Map<string, Rect>, shared: Shared): FlowNode[] {
  const parts = new Map(d.parts.map((part) => [part.id, part]));
  const scopes = new Map(d.scopes.map((s) => [s.id, s]));
  const hulls = d.scopes.flatMap((s): ScopeNode[] => {
    const box = boxes.get(s.id);
    if (!box) return [];
    return [
      {
        id: s.id,
        type: "scope",
        position: { x: box.x, y: box.y },
        width: box.width,
        height: box.height,
        draggable: false,
        selectable: false,
        focusable: false,
        zIndex: -10 + s.depth,
        data: { ...shared, scope: { ...s, ...box }, hull: true },
      },
    ];
  });
  const moved = bodies.map((b): FlowNode => {
    const at = { position: { x: b.x! - b.width / 2, y: b.y! - b.height / 2 }, width: b.width, height: b.height };
    const part = parts.get(b.id);
    if (part) return { id: b.id, type: "part", ...at, data: { ...shared, part } };
    return { id: b.id, type: "scope", ...at, data: { ...shared, scope: scopes.get(b.id)! } };
  });
  // The notes of the whole drawing keep to its top-left corner, where the
  // server put them, as it moves.
  const topLeft = (rects: { x: number; y: number }[]) => ({ x: Math.min(...rects.map((r) => r.x)), y: Math.min(...rects.map((r) => r.y)) });
  const was = topLeft([...d.parts, ...d.scopes]);
  const is = topLeft([...boxes.values(), ...moved.map((n) => n.position)]);
  const corner = d.notesAt && (Number.isFinite(is.x - was.x) ? { x: d.notesAt.x + is.x - was.x, y: d.notesAt.y + is.y - was.y } : d.notesAt);
  return [...hulls, ...moved, ...notesNode(d, shared, corner)].map((n) => labelled(n, shared));
}

// What lights a part: a dragged part, until it is dropped; the part a mouse is
// over; the keyboard; a tap on a touch screen, which has no hover; and the
// part a jump along a line landed on, or Back went back to (#137).
export type Lights = { drag?: string; hover?: string; focus?: string; tap?: string; jump?: string };

// The part lit: the one being dragged; else the one a mouse is over; else the
// one the keyboard is on, which only a key moves to; else the one a tap lit;
// else the one a jump landed on.
export const litOf = (l: Lights) => l.drag ?? l.hover ?? l.focus ?? l.tap ?? l.jump;

// What a jump, or Back, lands with: the camera, the frame, what lights a part,
// what previews a jump, and whether the reader asks for less motion.
export type Landing = {
  flow: { setViewport: (view: Viewport, motion: ReturnType<typeof jumpMotion>) => unknown };
  frame: HTMLElement;
  light: (change: Lights) => void;
  preview: (line: string | undefined) => void;
  reduced: boolean;
};

// A jump landing on a part, or Back going back to one (#137): the camera moves
// to `view`, and the part alone is lit, until the pointer, the keyboard or a
// tap lights another, or a click on the background puts it out. The preview
// shown goes, and the focus, on a button that is gone once its part is lit no
// longer, goes to the frame, and on to the part once there, if it takes the focus.
export function landOn(to: string, view: Viewport, { flow, frame, light, preview, reduced }: Landing) {
  const motion = jumpMotion(reduced);
  flow.setViewport(view, motion);
  preview(undefined);
  light({ hover: undefined, focus: undefined, tap: undefined, jump: to });
  const doc = frame.ownerDocument;
  if (!frame.contains(doc.activeElement)) return;
  frame.focus({ preventScroll: true });
  setTimeout(() => {
    const part = frame.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(to)}"][tabindex="0"]`);
    if (doc.activeElement === frame) part?.focus({ preventScroll: true });
  }, motion.duration);
}

// The nodes with the lit part's jumps on the lit part (#137), and on no other.
export function withJumps(nodes: FlowNode[], lit: string | undefined, jumps: Jump[], on: JumpOn): FlowNode[] {
  if (lit === undefined || !jumps.length) return nodes;
  return nodes.map((n) => (n.id === lit ? ({ ...n, data: { ...n.data, jumps, jumpOn: on } } as FlowNode) : n));
}

// The lines with the arrowhead of the one a previewed jump runs along into the
// lit part hidden, so it runs cleanly into the part (#137).
export function bareLines(edges: FlowEdge[], previewing?: Jump): FlowEdge[] {
  if (previewing?.way !== "in") return edges;
  return edges.map((e) => (e.id === previewing.line ? { ...e, data: { ...e.data!, bare: previewing.end } } : e));
}

// The nodes while a part is lit, `near` being what is connected to it: each
// part connected to it marked `lit`, and each part whose note icon shows a
// note tied to it, whether or not the part is lit, `lit-note`. Every other
// node is left as it is, so React Flow redraws only those marked, and flow.css
// knocks back the rest. A scope is never knocked back.
export function litNodes(nodes: FlowNode[], near?: Connected): FlowNode[] {
  if (!near) return nodes;
  return nodes.map((n) => {
    const notes = n.type === "notes" ? undefined : n.data.notes.get(n.id);
    const marks = [near.parts.has(n.id) && "lit", notes?.some((note) => near.notes.has(note.id)) && "lit-note"].filter(Boolean);
    return marks.length ? { ...n, className: marks.join(" ") } : n;
  });
}

// The lines while a part is lit: each with it at one end marked, with its label.
export function litLines(edges: FlowEdge[], near?: Connected): FlowEdge[] {
  if (!near) return edges;
  return edges.map((e) => (near.lines.has(e.id) ? { ...e, data: { ...e.data!, lit: true } } : e));
}

// Where the server put each part and scope.
const servedOf =(d: Drawing) => new Map<string, Rect>([...d.parts, ...d.scopes].map((b) => [b.id, b]));

// The lines, each on the server's route.
export function linesOf(d: Drawing, id: string): FlowEdge[] {
  const routes = lineRoutes(d.lines, servedOf(d), servedOf(d));
  return d.lines.map((line) => ({
    id: line.id,
    source: line.from,
    target: line.to,
    type: "line",
    data: { id, line, route: routes.get(line.id) },
  }));
}

// The lines on the routes they take with the nodes where they are (lineRoutes
// in drawing.ts), which the physics judges labels by too. A line whose route
// is as it was is left as it is, so React Flow redraws only those that moved.
// The lines routed again, `rerouted`, are the physics' to say, from where it
// leaves the parts, so drawing them, in a render React may throw away, routes
// them in a copy (#126).
export function routedLines(edges: FlowEdge[], nodes: FlowNode[], d: Drawing, served: Map<string, Rect>, rerouted: ReadonlySet<string>): FlowEdge[] {
  const boxes = new Map(nodes.map((n) => [n.id, { ...n.position, width: n.width ?? 0, height: n.height ?? 0 }]));
  const routes = lineRoutes(d.lines, boxes, served, new Set(rerouted));
  const same = (a?: Route, b?: Route) => a === b || (a && b && a.points.length === b.points.length && a.points.every((p, i) => p.x === b.points[i].x && p.y === b.points[i].y) && a.label.x === b.label.x && a.label.y === b.label.y);
  return edges.map((e) => (same(e.data?.route, routes.get(e.id)) ? e : { ...e, data: { ...e.data!, route: routes.get(e.id) } }));
}

// How far a note icon's button, centred NOTE_R in from its node's bottom
// right corner (less 3 pixels), hangs past that corner.
const NOTE_OVER = { x: NOTE_R + 16 - 3, y: NOTE_R - 3 };

// The note marks of a part or a scope: the same icon as the server's SVG, as a
// button a keyboard reaches, a warning mark when one of its notes is a gap.
// Hovering shows the note; a click or a tap opens it.
export function NoteButton({ title, notes, at, onNote }: { title: string; notes: Note[]; at: Point; onNote: Shared["onNote"] }) {
  const [tip, setTip] = useState(false);
  const gap = notes.some((n) => n.gap);
  return (
    <>
      <button
        type="button"
        className="flow-note-mark nodrag nopan"
        style={{ left: at.x - NOTE_R, top: at.y - NOTE_R }}
        aria-label={`${gap ? "Gap in the design" : "Note"} on ${title}`}
        onClick={(e) => {
          e.stopPropagation();
          setTip(false);
          onNote(title, notes);
        }}
        onPointerEnter={(e) => e.pointerType === "mouse" && setTip(true)}
        onPointerLeave={() => setTip(false)}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && setTip(true)}
        onBlur={() => setTip(false)}
      >
        <svg width={2 * NOTE_R + 16} height={2 * NOTE_R} viewBox={`${-NOTE_R} ${-NOTE_R} ${2 * NOTE_R + 16} ${2 * NOTE_R}`} aria-hidden>
          <NoteIcon count={notes.length} gap={gap} />
        </svg>
      </button>
      <NodeToolbar isVisible={tip} position={Position.Bottom} align="end" offset={6}>
        <NoteTip notes={notes} />
      </NodeToolbar>
    </>
  );
}

// A part's notes as its icon's tooltip, as text.
export function NoteTip({ notes }: { notes: Note[] }) {
  return (
    <div className="flow-note-tip" role="tooltip">
      {notes.map((n) => (
        <p key={n.id}>{n.text}</p>
      ))}
    </div>
  );
}

// The chevron by a part's label that opens its description, and closes it
// (#114): a button a keyboard reaches, saying whether it is open.
export function DescriptionButton({ title, open, at, onOpen }: { title: string; open: boolean; at: Point; onOpen: () => void }) {
  const r = DESCRIPTION.chevron / 2;
  return (
    <button
      type="button"
      className="flow-description-mark nodrag nopan"
      style={{ left: at.x - r, top: at.y - r, width: 2 * r, height: 2 * r }}
      aria-label={`Description of ${title}`}
      aria-expanded={open}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      <svg width={2 * r} height={2 * r} viewBox={`${-r} ${-r} ${2 * r} ${2 * r}`} aria-hidden>
        <path d={open ? "M -4 -2 L 0 2 L 4 -2" : "M -2 -4 L 2 0 L -2 4"} />
      </svg>
    </button>
  );
}

// The lit part's jump buttons (#137), each on its line JUMP.pad clear of the
// part's edge, as big on the screen as the room between the lines on its side
// leaves, from JUMP.button down to JUMP.least (buttonsAt): filled for a line out and outlined for
// a line in, its arrow the way the line runs. They are the part's own, so the
// pointer or the focus on one keeps the part lit, and they never drag it or
// pan. Behind them, and behind the part, an unseen zone round the part and its
// buttons (zoneOf) is the part's own too, so the pointer on its way from the
// part to a button keeps the part lit (#142). The zone has a hole where any
// other part, box or note icon is, cut once however they overlap (disjoint), so zoomed out, where it reaches over a
// neighbour, that neighbour still lights and opens. `id` is the lit part's,
// `origin` where it is in the drawing, and `size` its size.
function JumpButtons({ id, jumps, on, origin, size }: { id: string; jumps: Jump[]; on: JumpOn; origin: Point; size: { width: number; height: number } }) {
  const zoom = useStore((s) => s.transform[2]);
  const nodes = useStore((s) => s.nodes) as FlowNode[];
  const clip = "jump-zone" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const middles = buttonsAt(jumps, zoom);
  const local = (p: Point) => ({ x: p.x - origin.x, y: p.y - origin.y });
  const zone = zoneOf({ x: 0, y: 0, width: size.width, height: size.height }, [...middles.values()].map((m) => ({ ...local(m), size: m.size })), zoom);
  const xs = zone.map((p) => p.x);
  const ys = zone.map((p) => p.y);
  const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  const rect = (r: Rect) => `M${r.x},${r.y}h${r.width}v${r.height}h${-r.width}z`;
  // Every other node's box, with its note icon where it has one, which hangs
  // over its bottom right corner; but no box drawn round the lit part, which
  // would cut the whole zone away.
  const self = { ...origin, ...size };
  const holes = nodes
    .filter((n) => n.id !== id)
    .map((n) => {
      const r = { ...n.position, width: n.width ?? 0, height: n.height ?? 0 };
      const noted = n.type !== "notes" && n.data.notes.has(n.id);
      return { ...r, width: r.width + (noted ? NOTE_OVER.x : 0), height: r.height + (noted ? NOTE_OVER.y : 0) };
    })
    .filter((r) => !(r.x <= self.x && r.y <= self.y && r.x + r.width >= self.x + self.width && r.y + r.height >= self.y + self.height))
    .map((r) => ({ ...local(r), width: r.width, height: r.height }))
    .filter((r) => r.x < box.x + box.width && r.x + r.width > box.x && r.y < box.y + box.height && r.y + r.height > box.y);
  return (
    <>
      <svg
        className="flow-jump-zone nodrag"
        aria-hidden="true"
        style={{ left: box.x, top: box.y }}
        width={box.width}
        height={box.height}
        viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
      >
        <clipPath id={clip}>
          <path clipRule="evenodd" d={[box, ...disjoint(holes)].map(rect).join("")} />
        </clipPath>
        <polygon points={zone.map((p) => `${p.x},${p.y}`).join(" ")} clipPath={`url(#${clip})`} />
      </svg>
      {jumps.flatMap((j) => {
        const m = middles.get(j.line);
        return m ? [<JumpButton key={j.line} jump={j} on={on} at={local(m)} scale={m.size / JUMP.button / zoom} />] : [];
      })}
    </>
  );
}

// One jump button, at `at` in its part, drawn JUMP.button across and scaled
// by `scale`, to its size on the screen whatever the zoom. One hovered or focused previews its
// jump, and stops when the pointer or the focus leaves it, or when it goes,
// as zooming out may hide it, with no leave or blur (#142).
function JumpButton({ jump: j, on, at, scale }: { jump: Jump; on: JumpOn; at: Point; scale: number }) {
  const previewing = useRef(false);
  const preview = (yes: boolean) => {
    previewing.current = yes;
    on.preview(yes ? j : undefined);
  };
  useEffect(() => () => void (previewing.current && on.preview(undefined)), [on]);
  return (
    <button
      type="button"
      className={`flow-jump ${j.way} nodrag nopan`}
      style={{ left: at.x, top: at.y, transform: `scale(${scale})` }}
      aria-label={`${j.way === "out" ? "Jump to" : "Jump back to"} ${j.name}`}
      onClick={(e) => {
        e.stopPropagation();
        on.jump(j);
      }}
      onPointerEnter={(e) => e.pointerType === "mouse" && preview(true)}
      onPointerLeave={() => preview(false)}
      onFocus={(e) => e.currentTarget.matches(":focus-visible") && preview(true)}
      onBlur={() => preview(false)}
    >
      <svg viewBox="0 0 12 12" aria-hidden="true" style={{ transform: `rotate(${arrowAngle(j)}deg)` }}>
        <path d="M1.5 6 H10 M6.5 2.5 L10 6 L6.5 9.5" />
      </svg>
    </button>
  );
}

// What a jump's preview shows (#137): the line's label alone in a pill, if it
// has one, and a copy of the part at the other end, in its own colours, with
// its kind and its label, or of a workflow's box on a map.
export function JumpPreviewCard({ jump, drawing }: { jump: Jump; drawing: Drawing }) {
  const part = drawing.parts.find((q) => q.id === jump.to);
  const scope = part ? undefined : drawing.scopes.find((s) => s.id === jump.to);
  const kind = part ? part.kind : "box";
  const caption = part ? part.caption : scope?.dashed ? "Scope" : "Workflow";
  return (
    <>
      {jump.label && <span className="flow-jump-pill">{jump.label}</span>}
      <span className={`flow-jump-part flow-kind-${kind}`}>
        {caption && <span className="flow-jump-caption">{caption}</span>}
        <span className="flow-jump-label">{jump.name}</span>
      </span>
    </>
  );
}

// A jump's preview, floating over the map by its button, kept inside it and
// off the lit part (previewAt). It is measured once drawn, and shown once placed.
function JumpPreview({ jump, jumps, lit, drawing }: { jump: Jump; jumps: Jump[]; lit: string; drawing: Drawing }) {
  const view = useViewport();
  const flow = useReactFlow();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setSize({ width: el.offsetWidth, height: el.offsetHeight });
  }, []);
  // A button the zoom has hidden previews nothing.
  const b = buttonsAt(jumps, view.zoom).get(jump.line);
  const n = flow.getInternalNode(lit);
  const box = n && { ...n.internals.positionAbsolute, width: n.measured.width ?? n.width ?? 0, height: n.measured.height ?? n.height ?? 0 };
  const part = box ? { x: box.x * view.zoom + view.x, y: box.y * view.zoom + view.y, width: box.width * view.zoom, height: box.height * view.zoom } : { x: 0, y: 0, width: 0, height: 0 };
  if (!b) return null;
  const at = size && previewAt({ x: b.x * view.zoom + view.x, y: b.y * view.zoom + view.y }, size, { width, height }, jump, part);
  return (
    <div ref={ref} className="flow-jump-preview" aria-hidden="true" style={at ? { left: at.x, top: at.y } : { visibility: "hidden" }}>
      <JumpPreviewCard jump={jump} drawing={drawing} />
    </div>
  );
}

function PartNodeView({ data, width, height, positionAbsoluteX, positionAbsoluteY }: NodeProps<PartNode>) {
  const open = Boolean(data.open?.has(data.part.id));
  // The part at the size it is now, which its description opening changes.
  const part = { ...data.part, width: width ?? data.part.width, height: height ?? data.part.height };
  const notes = data.notes.get(part.id);
  const label = part.lines.join(" ");
  const { onOpen } = data;
  return (
    <div className={`flow-node${data.target === part.id ? " part-target" : ""}${data.links.get(part.id)?.to.length ? " part-linked" : ""}`} style={{ width: part.width, height: part.height }}>
      <svg className="flow-node-svg" width={part.width} height={part.height}>
        {data.links.get(part.id) && <title>{data.links.get(part.id)!.title}</title>}
        <PartGraphic part={part} link={data.links.get(part.id)} open={open} />
      </svg>
      <Handle type="target" position={Position.Top} isConnectable={false} className="flow-handle" />
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="flow-handle" />
      {part.description && onOpen && <DescriptionButton title={label} open={open} at={chevronAt(part)} onOpen={() => onOpen(part.id)} />}
      {notes && <NoteButton title={label} notes={notes} at={{ x: part.width - 3, y: part.height - 3 }} onNote={data.onNote} />}
      {data.jumps && data.jumpOn && <JumpButtons id={part.id} jumps={data.jumps} on={data.jumpOn} origin={{ x: positionAbsoluteX, y: positionAbsoluteY }} size={part} />}
      {part.was && <ChangeCard was={part.was} />}
    </div>
  );
}

// A changed part's note card (#141), shown while the part is hovered or has
// the focus (flow.css): each field that changed, its old value struck
// through, and its new value with the words added to it shaded.
function ChangeCard({ was }: { was: NonNullable<DrawnPart["was"]> }) {
  return (
    <div className="flow-change-card" role="tooltip">
      {was.map((f) => (
        <div key={f.field} className="flow-change-field">
          <span className="flow-change-name">{fieldName(f.field)}</span>
          <del>{valueText(f.from)}</del>
          <span className="flow-change-now">
            {wordsOf(valueText(f.from), valueText(f.to)).map((run, i) => (run.added ? <ins key={i}>{run.text}</ins> : <span key={i}>{run.text}</span>))}
          </span>
        </div>
      ))}
    </div>
  );
}

function ScopeNodeView({ data, width = 0, height = 0, positionAbsoluteX, positionAbsoluteY }: NodeProps<ScopeNode>) {
  const scope = { ...data.scope, width, height };
  const notes = data.notes.get(scope.id);
  return (
    <div className="flow-node" style={{ width, height }}>
      <svg className="flow-node-svg" width={width} height={height}>
        <ScopeGraphic scope={scope} href={hrefOf(data.hrefs, scope.id)} hull={data.hull} />
      </svg>
      <Handle type="target" position={Position.Top} isConnectable={false} className="flow-handle" />
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="flow-handle" />
      {notes && !data.hull && <NoteButton title={scope.name} notes={notes} at={{ x: width - 3, y: height - 3 }} onNote={data.onNote} />}
      {data.jumps && data.jumpOn && <JumpButtons id={scope.id} jumps={data.jumps} on={data.jumpOn} origin={{ x: positionAbsoluteX, y: positionAbsoluteY }} size={{ width, height }} />}
    </div>
  );
}

// A line along its route (lineRoutes in drawing.ts), so it follows a dragged
// part, its label where the physics has slid it along it, `along` of the
// way, if it has. Each label is drawn above every line, as the server's SVG
// draws them, so no other line crosses over it (#78). A line connected to the
// part lit is marked, with its label, so flow.css knocks back the others,
// arrowheads and all. Its `bare` end has no arrowhead (#137).
function LineView({ data }: EdgeProps<FlowEdge>) {
  if (!data?.route) return null;
  const { line } = data;
  const route = { points: data.route.points, label: data.along === undefined ? data.route.label : pointAlong(data.route.points, data.along) };
  const lit = data.lit ? " lit" : "";
  return (
    <>
      <g className={`flow-edge${lit}`}>
        <LineGraphic id={data.id} line={line} d={roundedPath(route.points)} bare={data.bare} />
      </g>
      {line.label && (
        <EdgeLabelRenderer>
          <svg className={`flow-node-svg flow-label-svg${lit}`} width={1} height={1} aria-hidden>
            <LabelGraphic label={line.label} at={route.label} style={line.style} line={line} />
          </svg>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

// The icon of the notes of the whole drawing.
function NotesNodeView({ data }: NodeProps<NotesNode>) {
  return (
    <div className="flow-node" style={{ width: 2 * NOTE_R, height: 2 * NOTE_R }}>
      <NoteButton title="The whole drawing" notes={data.whole} at={{ x: NOTE_R, y: NOTE_R }} onNote={data.onNote} />
    </div>
  );
}

export const NODE_TYPES = { part: PartNodeView, scope: ScopeNodeView, notes: NotesNodeView };
export const EDGE_TYPES = { line: LineView };
