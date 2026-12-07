"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import type { PartLink } from "@/server/part-links";
import { undrawnText, type Drawing as Laid, type Drawings, type Note, type Rect, type Undrawn } from "./flow/drawing";
import type { FlowApi, FlowCanvasProps } from "./flow/FlowCanvas";
import { Arrowheads } from "./flow/Graphic";
import { historyOf, jumped, nameOf, wentBack, type History, type Stop } from "./flow/jumps";
import { StaticDrawing } from "./flow/StaticDrawing";
import { destination, followOf, followsOnKey, hrefOf, partClickedAgain, partInHash } from "./links";
import { PartMenu } from "./PartLinks";
import { COMPACT_INSET, fit, INSET, STEP, viewOf, type Box, type Viewport } from "./viewport";

// React Flow, loaded once the page runs, to take over from the server's SVG.
const FlowCanvas = dynamic<FlowCanvasProps>(() => import("./flow/FlowCanvas"), { ssr: false });

export const FRAME_LABEL = "Workflow drawing. Drag a part to move it; drag the background, or use the arrow keys, to move the drawing; pinch, Ctrl+scroll or + and − to zoom.";

// A drawing of a workflow or a system's map, laid out by the server
// (src/server/drawing.ts). The server's SVG shows it first, so it needs no
// scripts; once the page runs, React Flow takes over from just where the SVG
// was, to drag its parts, pan and zoom; a drag moves only what the dragged
// part overlaps (#78). Its switches: Flow only (#51), and Descriptions (#114),
// when a part has one, which opens every part's description. A part's notes
// are behind an icon (#60), and its description behind a chevron by its label.
// A part linked to other workflows (#55), and a workflow's box on a system's
// map (#61), opens what it leads to. A lit part's lines jump the camera to the
// part at their other end, and Back, or Backspace, goes back (#137).
//
// A drawing embedded on another site (#75) may start with Flow only on, opens
// every link in a new tab, never in its frame, and is `compact`: smaller
// switches, leaving a small frame more of itself. It is given no layout with
// descriptions open, so it shows labels only, with no Descriptions switch.
//
// A comparison of two versions (#141) draws the newer marked with what
// changed, and gives `changes`: the drawing of just what was added or changed
// and the parts they join to, or why there is none, and whether its Changes
// only switch starts on. With it off, the drawing opens framed on what
// changed, and a link to a part's fragment moves the view to that part.
export function Drawing({
  drawings,
  links = [],
  hrefs = {},
  label = FRAME_LABEL,
  startFlowOnly = false,
  newTab = false,
  compact = false,
  changes,
}: {
  drawings: Drawings;
  links?: PartLink[];
  hrefs?: Record<string, string>;
  label?: string;
  startFlowOnly?: boolean;
  newTab?: boolean;
  compact?: boolean;
  changes?: { drawings: Drawings | Undrawn | null; on: boolean };
}) {
  const id = "flow" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const frame = useRef<HTMLDivElement>(null);
  const [flowOnly, setFlowOnly] = useState(startFlowOnly);
  const [described, setDescribed] = useState(false);
  const [changesOnly, setChangesOnly] = useState(changes?.on ?? false);
  const [start, setStart] = useState<Viewport>();
  const [live, setLive] = useState(false);
  const [note, setNote] = useState<{ title: string; notes: Note[] }>();
  const [menu, setMenu] = useState<{ link: PartLink; node: Box }>();
  const [target, setTarget] = useState<string>();
  const api = useRef<FlowApi>(undefined);
  // Changes only shows its own layouts (#141), or says why it has none.
  const only = changesOnly ? changes?.drawings : undefined;
  const blank = only === null ? NOTHING_CHANGED : only && "undrawn" in only ? undrawnText(only, "workflow") : undefined;
  const base = only && !("undrawn" in only) ? only : drawings;
  // The Descriptions switch shows the layouts with every description open (#114).
  const layouts = described && base.open ? base.open : base;
  const drawing = flowOnly ? layouts.flow : layouts.full;
  // A comparison's whole drawing opens framed on what changed.
  const focus = useMemo(() => (changes && !only ? changedIn(drawing) : undefined), [changes, only, drawing]);
  // Where each jump along a line started, for Back (#137), forgotten when a
  // switch shows another layout.
  const [jumps, setJumps] = useState<History>({ drawing, stops: [] });
  const history = historyOf(jumps, drawing);
  if (history !== jumps) setJumps(history);

  // Once React Flow has loaded, it starts just where the server's SVG shows
  // the drawing, whichever drawing the switch shows by then.
  const shown = useRef(focus ?? drawing.box);
  useEffect(() => {
    shown.current = focus ?? drawing.box;
  });
  useEffect(() => {
    let mounted = true;
    import("./flow/FlowCanvas").then(() => {
      const f = frame.current;
      const svg = f?.querySelector("svg.flow-static");
      if (!mounted || !f || !svg) return;
      const at = f.getBoundingClientRect();
      const r = svg.getBoundingClientRect();
      setStart(viewOf({ x: r.left - at.left, y: r.top - at.top, width: r.width, height: r.height }, shown.current));
    });
    return () => {
      mounted = false;
    };
  }, []);

  // The part the address's fragment names is outlined; in a comparison, the
  // view moves to it when a link names it, again when a link the address
  // already ends in is followed again, and when the page opens with one (#141).
  const shows = Boolean(changes);
  useEffect(() => {
    const read = () => setTarget(partInHash(window.location.hash) ?? undefined);
    const followed = () => {
      read();
      const part = partInHash(window.location.hash);
      if (shows && part) api.current?.show(part);
    };
    const clicked = (e: Event) => {
      const link = e.target instanceof Element ? e.target.closest("a") : null;
      const part = partClickedAgain(link?.getAttribute("href") ?? null, window.location.hash);
      if (shows && part) api.current?.show(part);
    };
    read();
    window.addEventListener("hashchange", followed);
    document.addEventListener("click", clicked);
    return () => {
      window.removeEventListener("hashchange", followed);
      document.removeEventListener("click", clicked);
    };
  }, [shows]);
  useEffect(() => {
    const part = partInHash(window.location.hash);
    if (live && shows && part) api.current?.show(part);
  }, [live, shows]);

  const inset = compact ? COMPACT_INSET : INSET;
  const fitOf = useCallback(
    (box: Rect) => fit({ width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 }, box, inset),
    [inset],
  );
  const onReady = useCallback(() => setLive(true), []);
  const onApi = useCallback((a: FlowApi) => (api.current = a), []);
  const onNote = useCallback((title: string, notes: Note[]) => setNote({ title, notes }), []);
  const onJump = useCallback((from: Stop) => setJumps((h) => jumped(h, from)), []);
  // Goes back to where the latest jump started, and forgets it.
  const latest = history.stops.at(-1);
  function back() {
    const { to, history: rest } = wentBack(history);
    if (!to) return;
    setJumps(rest);
    api.current?.back(to);
  }

  // Follows a linked part or a workflow's box: to its one page, here or in a
  // new tab, or opens or closes the menu of several.
  const onFollow = useCallback(
    (part: string, e: { ctrlKey: boolean; metaKey: boolean; button?: number }) => {
      const link = links.find((l) => l.part === part);
      const to = hrefOf(hrefs, part) ?? (link ? destination(link) : null);
      const f = followOf(to, e, menu?.link.part === part, newTab);
      const node = api.current?.rectOf(part);
      if (f === "close") closeMenu();
      else if (f === "menu" && link && node) setMenu({ link, node });
      else if (f && f !== "menu" && f.newTab) window.open(f.to, "_blank", "noopener");
      else if (f && f !== "menu") window.location.assign(f.to);
    },
    // closeMenu reads only the menu, which is a dependency.
    [hrefs, links, menu, newTab],
  );

  // Closes the menu, giving the focus back to the part it opened from.
  function closeMenu() {
    const part = menu?.link.part;
    setMenu(undefined);
    if (part) frame.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(part)}"]`)?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const el = e.target as HTMLElement;
    // A key on a button in a part, such as its chevron or its note mark, is the button's.
    const node = el.closest?.("button") ? null : el.closest?.(".react-flow__node");
    if (node && followsOnKey(e.key, node.getAttribute("role"))) {
      onFollow(node.getAttribute("data-id") ?? "", e);
      e.preventDefault();
      return;
    }
    if (el.closest?.("dialog, .part-menu") || e.ctrlKey || e.metaKey || e.altKey) return;
    // Backspace goes back, wherever the focus is in the drawing, a jump button included.
    if (e.key === "Backspace") {
      back();
      e.preventDefault();
      return;
    }
    if (el.closest?.("button, a")) return;
    const a = api.current;
    if (!a) return;
    const step = 60;
    if (e.key === "ArrowUp") a.panBy(0, step);
    else if (e.key === "ArrowDown") a.panBy(0, -step);
    else if (e.key === "ArrowLeft") a.panBy(step, 0);
    else if (e.key === "ArrowRight") a.panBy(-step, 0);
    else if (e.key === "+" || e.key === "=") a.zoomBy(STEP);
    else if (e.key === "-") a.zoomBy(1 / STEP);
    else if (e.key === "0") a.actualSize();
    else if (e.key === "f" || e.key === "F") a.fit();
    else return;
    e.preventDefault();
  }

  // A part Tab reaches is moved into view, as little as it takes, a margin
  // inside the frame. A click or a tap that focuses one leaves the drawing be.
  function onFocus(e: FocusEvent<HTMLDivElement>) {
    const el = e.target as HTMLElement;
    const id = el.closest?.(".react-flow__node")?.getAttribute("data-id");
    const r = id ? api.current?.rectOf(id) : undefined;
    const f = frame.current;
    if (!r || !f || !el.matches(":focus-visible")) return;
    const margin = 16;
    const by = (at: number, size: number, room: number) =>
      at < margin || size > room - 2 * margin ? margin - at : Math.min(0, room - margin - (at + size));
    const dx = by(r.x, r.width, f.clientWidth);
    const dy = by(r.y, r.height, f.clientHeight);
    if (dx || dy) api.current?.panBy(dx, dy);
  }

  // A press anywhere outside the menu closes it, but on the part it opened
  // from, whose click closes it, as a button's would.
  useEffect(() => {
    if (!menu) return;
    const onPress = (e: Event) => {
      const at = e.target as Element | null;
      if (!at?.closest?.(`.part-menu, .react-flow__node[data-id="${CSS.escape(menu.link.part)}"]`)) setMenu(undefined);
    };
    document.addEventListener("pointerdown", onPress);
    return () => document.removeEventListener("pointerdown", onPress);
  }, [menu]);

  return (
    <div
      ref={frame}
      className={`flow-frame${compact ? " compact" : ""}${live ? " live" : ""}`}
      data-flow={id}
      role="group"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      <svg className="flow-defs" width={0} height={0} aria-hidden>
        <Arrowheads id={id} />
      </svg>
      {blank !== undefined && <p className="cannot-draw flow-blank">{blank}</p>}
      {/* With Changes only on and nothing to draw, the whole drawing is still
          sent, hidden, so React Flow can start from where it shows. */}
      <StaticDrawing drawing={drawing} id={id} links={links} hrefs={hrefs} hidden={live || blank !== undefined} defs={false} newTab={newTab} view={focus} />
      {start && blank === undefined && (
        <div className="flow-canvas" style={live ? undefined : { visibility: "hidden" }}>
          <FlowCanvas
            focus={focus}
            drawing={drawing}
            id={id}
            links={links}
            hrefs={hrefs}
            viewport={start}
            target={target}
            menuFor={menu?.link.part}
            onReady={onReady}
            onApi={onApi}
            onNote={onNote}
            onFollow={onFollow}
            onJump={onJump}
            fitOf={fitOf}
            inset={inset}
            descriptions={Boolean(base.open)}
          />
        </div>
      )}
      <div className="flow-controls flow-switches">
        {changes && (
          <button type="button" className="flow-toggle" aria-pressed={changesOnly} onClick={() => setChangesOnly(!changesOnly)}>
            Changes only
          </button>
        )}
        {base.open && (
          <button type="button" className="flow-toggle" aria-pressed={described} onClick={() => setDescribed(!described)}>
            Descriptions
          </button>
        )}
        <button type="button" className="flow-toggle" aria-pressed={flowOnly} onClick={() => setFlowOnly(!flowOnly)}>
          Flow only
        </button>
      </div>
      <div className="flow-controls flow-zoom-controls">
        <div className="flow-pills flow-zoom" role="group" aria-label="Map controls">
          <BackControl to={latest && nameOf(drawing, latest.lit)} onBack={back} />
          <span className="flow-zoom-rule" aria-hidden="true" />
          <Control label="Zoom out" onClick={() => api.current?.zoomBy(1 / STEP)}>
            −
          </Control>
          <Control label="Show at 100%" onClick={() => api.current?.actualSize()}>
            100%
          </Control>
          <Control label="Zoom in" onClick={() => api.current?.zoomBy(STEP)}>
            +
          </Control>
          <span className="flow-zoom-rule" aria-hidden="true" />
          <Control label="Fit the whole drawing" onClick={() => api.current?.fit()}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path
                d="M2.5 6.5 V2.5 H6.5 M11.5 2.5 H15.5 V6.5 M15.5 11.5 V15.5 H11.5 M6.5 15.5 H2.5 V11.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </Control>
        </div>
      </div>
      <NoteDialog shown={note} onClose={() => setNote(undefined)} />
      {menu && <PartMenu link={menu.link} node={menu.node} onClose={closeMenu} newTab={newTab} />}
    </div>
  );
}

// What Changes only says when no part or line in the drawing was added or
// changed (#141), as a scope or a note changed alone isn't marked.
const NOTHING_CHANGED = "No part or line in the drawing was added or changed.";

// The box round what a comparison marks as changed in a drawing (#141): its
// added and changed parts, and its marked lines, with room round them, or
// none when nothing is marked.
function changedIn(d: Laid): Rect | undefined {
  const rects: Rect[] = [
    ...d.parts.filter((p) => p.change),
    ...d.lines.filter((l) => l.change || l.newError).flatMap((l) => [...l.points.map((p) => ({ ...p, width: 0, height: 0 })), ...(l.label ? [{ ...l.label, x: l.label.x - l.label.width / 2, y: l.label.y - l.label.height / 2 }] : [])]),
  ];
  if (!rects.length) return undefined;
  const room = 48;
  const x = Math.min(...rects.map((r) => r.x)) - room;
  const y = Math.min(...rects.map((r) => r.y)) - room;
  return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) + room - x, height: Math.max(...rects.map((r) => r.y + r.height)) + room - y };
}

function Control({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

// Back (#137), first in the map controls: grey and disabled with no jump to go
// back from, and otherwise named by the part it goes back to, with a tooltip
// above the pill saying so, and that Backspace does it too.
export function BackControl({ to, onBack }: { to?: string; onBack: () => void }) {
  return (
    <span className="flow-back">
      <button type="button" className="flow-back-button" aria-label={to === undefined ? "Back, nothing to go back to" : `Back to ${to}`} disabled={to === undefined} onClick={onBack}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M7.5 4 L2.5 9 L7.5 14 M3 9 H15.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {to !== undefined && (
        <span className="flow-back-tip" aria-hidden="true">
          Back to <strong>{to}</strong> <kbd>⌫</kbd>
        </span>
      )}
    </span>
  );
}

// A note in a small modal, as plain text: Escape, Close or a press outside closes it.
export function NoteDialog({ shown, onClose }: { shown?: { title: string; notes: Note[] }; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (shown && !d.open) d.showModal();
    if (!shown && d.open) d.close();
  }, [shown]);
  return (
    <dialog
      ref={ref}
      className="flow-note-dialog"
      aria-label="Note"
      onClose={onClose}
      onClick={(e: MouseEvent<HTMLDialogElement>) => e.target === e.currentTarget && e.currentTarget.close()}
    >
      {shown && (
        <div className="flow-note-box">
          <div className="flow-note-head">
            <h2>Note</h2>
            <button type="button" className="button" onClick={() => ref.current?.close()}>
              Close
            </button>
          </div>
          <p className="flow-note-on">{shown.title}</p>
          {shown.notes.map((n) => (
            <p key={n.id}>{n.text}</p>
          ))}
        </div>
      )}
    </dialog>
  );
}
