import type { PartLink } from "@/server/part-links";
import {
  BOX,
  BOX_NAME,
  CAPTION,
  DESCRIPTION,
  LABEL,
  LINE_LABEL,
  outline,
  PADDING,
  SCOPE_TITLE,
  SCOPE_WHO,
  TIER,
  type DrawnLabel,
  type DrawnLine,
  type DrawnPart,
  type DrawnScope,
  type Point,
} from "./drawing";
import { RING, TAG, TAG_BOX } from "./changes";
import { baseline, textWidth } from "./text";

// The pieces of a drawing as SVG, each at its own origin: the same markup
// whether the server draws the whole drawing as one SVG (StaticDrawing.tsx)
// or React Flow draws each piece in its own box (FlowCanvas.tsx), so the one
// takes over from the other without a pixel moving. Every label is drawn line
// by line as the server broke it, so no browser breaks it differently.

// A part: its outline, its kind and verb small above its label, an outside
// action's tier, and the mark of a part linked to other workflows (#55). A
// part untrusted text comes from has a thick outline (#83), and a code step a
// model carries out a dashed one (AWML 0.10.1), in its class. Only React
// Flow draws a part `open`, its description under the rest (#114): the
// server's SVG shows labels only.
export function PartGraphic({ part, link, open = false }: { part: DrawnPart; link?: PartLink; open?: boolean }) {
  const { d, extra } = outline(part.kind, part.width, part.height);
  const [top, , bottom, left] = PADDING[part.kind];
  const said = open ? part.description : undefined;
  const saidTop = said ? said.closed.height - bottom + DESCRIPTION.gap : 0;
  let y = top;
  const caption = part.caption ? (
    <text className="flow-caption" x={left} y={y + baseline(CAPTION.size, CAPTION.line)} fontSize={CAPTION.size}>
      {part.caption}
    </text>
  ) : null;
  if (part.caption) y += CAPTION.line + CAPTION.gap;
  const labelTop = y;
  y += part.lines.length * LABEL.line;
  const tierTop = y + TIER.gap;
  return (
    <g className={`flow-part flow-kind-${part.kind}${part.outline ? ` ${part.outline}` : ""}${part.agentRun ? " agent-run" : ""}${part.fade ? ` fade-${part.fade}` : ""}`}>
      {part.change && <ChangeMark kind={part.kind} change={part.change} width={part.width} height={part.height} />}
      <path className="flow-shape" d={d} />
      {extra && <path className="flow-shape-line" d={extra} />}
      {caption}
      <text className="flow-label" fontSize={LABEL.size}>
        {part.lines.map((line, i) => (
          <tspan key={i} x={left} y={labelTop + i * LABEL.line + baseline(LABEL.size, LABEL.line)}>
            {line}
          </tspan>
        ))}
      </text>
      {part.tier && (
        <g className="flow-tier">
          <rect x={left} y={tierTop} width={textWidth(part.tier, TIER.size) + 2 * TIER.padding} height={TIER.height} rx={TIER.height / 2} />
          <text x={left + TIER.padding} y={tierTop + baseline(TIER.size, TIER.height)} fontSize={TIER.size}>
            {part.tier}
          </text>
        </g>
      )}
      {said && (
        <text className="flow-description" fontSize={DESCRIPTION.size}>
          {said.lines.map((line, i) => (
            <tspan key={i} x={left} y={saidTop + i * DESCRIPTION.line + baseline(DESCRIPTION.size, DESCRIPTION.line)}>
              {line}
            </tspan>
          ))}
        </text>
      )}
      {link && <LinkMark x={part.width - 10} y={10} off={link.to.length === 0} />}
    </g>
  );
}

// What a comparison marks on a part of the newer version (#141): a ring round
// it, solid ink for one added and dashed for one changed, and its tag above
// its top left corner, black "+ New" or outlined "~ Changed".
function ChangeMark({ kind, change, width, height }: { kind: DrawnPart["kind"]; change: "added" | "changed"; width: number; height: number }) {
  return (
    <g className={`flow-change ${change}`}>
      <path className="flow-ring" d={outline(kind, width + 2 * RING, height + 2 * RING).d} transform={`translate(${-RING}, ${-RING})`} />
      <Tag text={TAG[change]} change={change} x={0} y={-RING - TAG_BOX.gap - TAG_BOX.height} />
    </g>
  );
}

// A comparison's tag (#141), its top left corner at x, y.
function Tag({ text, change, x, y }: { text: string; change: "added" | "changed"; x: number; y: number }) {
  return (
    <g className={`flow-tag ${change}`} transform={`translate(${x}, ${y})`}>
      <rect x={0.75} y={0.75} width={tagWidth(text) - 1.5} height={TAG_BOX.height - 1.5} rx={5} />
      <text x={TAG_BOX.padX} y={baseline(TAG_BOX.size, TAG_BOX.height)} fontSize={TAG_BOX.size}>
        {text}
      </text>
    </g>
  );
}

// A tag's width, its text bold.
const tagWidth = (text: string) => Math.ceil(textWidth(text, TAG_BOX.size) * 1.08) + 2 * TAG_BOX.padX;

// The small chain mark in a linked part's top-right corner.
function LinkMark({ x, y, off }: Point & { off: boolean }) {
  return (
    <g className={`part-link-mark${off ? " off" : ""}`} transform={`translate(${x}, ${y})`} aria-hidden="true">
      <circle r={9} />
      {[-6, -1].map((rx) => (
        <rect key={rx} x={rx} y={-2.5} width={7} height={5} rx={2.5} transform="rotate(-45)" />
      ))}
    </g>
  );
}

// A scope: a soft card holding its parts, its name and who it is for in its
// top corner. One that holds nothing, such as a workflow's box on a system's
// map, has its name inside it, with an arrow when it opens a page. A dashed
// scope's edge and heading take the colours the engine gives it (AWML 0.10.1).
export function ScopeGraphic({ scope, href, hull }: { scope: DrawnScope; href?: string; hull?: boolean }) {
  const kind = scope.dashed ? "dashed" : scope.fill && !href ? "place" : "box";
  const style =
    kind === "place" ? { fill: scope.fill, stroke: scope.stroke } : kind === "dashed" && scope.color ? { stroke: scope.stroke } : undefined;
  const ink = kind === "dashed" && scope.color ? { fill: scope.color } : undefined;
  const r = scope.holds ? 22 : 18;
  const whoTop = SCOPE_TITLE.top + SCOPE_TITLE.line + SCOPE_WHO.gap;
  const title = scope.holds ? (
    <>
      <text className="flow-scope-name" x={SCOPE_TITLE.left} y={SCOPE_TITLE.top + baseline(SCOPE_TITLE.size, SCOPE_TITLE.line)} fontSize={SCOPE_TITLE.size} style={ink}>
        {scope.name}
      </text>
      {scope.who && (
        <text className="flow-scope-who" fontSize={SCOPE_WHO.size} style={ink}>
          {scope.who.map((line, i) => (
            <tspan key={i} x={SCOPE_TITLE.left} y={whoTop + i * SCOPE_WHO.line + baseline(SCOPE_WHO.size, SCOPE_WHO.line)}>
              {line}
            </tspan>
          ))}
        </text>
      )}
    </>
  ) : (
    <>
      <text className="flow-caption" x={BOX.padX} y={BOX.padY + baseline(CAPTION.size, CAPTION.line)} fontSize={CAPTION.size}>
        {scope.dashed ? "Scope" : "Workflow"}
      </text>
      <text className="flow-box-name" fontSize={BOX_NAME.size}>
        {scope.lines.map((line, i) => (
          <tspan key={i} x={BOX.padX} y={BOX.padY + CAPTION.line + CAPTION.gap + i * BOX_NAME.line + baseline(BOX_NAME.size, BOX_NAME.line)}>
            {line}
            {href && i === scope.lines.length - 1 && <tspan className="flow-box-go">{" →"}</tspan>}
          </tspan>
        ))}
      </text>
    </>
  );
  return (
    <g className={`flow-scope ${kind} depth-${scope.depth % 2}${hull ? " hull" : ""}${href ? " linked" : ""}`}>
      <rect className="flow-scope-card" x={0.75} y={0.75} width={Math.max(0, scope.width - 1.5)} height={Math.max(0, scope.height - 1.5)} rx={r} style={style} />
      {title}
    </g>
  );
}

// A line along its points, its corners rounded.
export function roundedPath(points: Point[], radius = 10) {
  if (points.length < 2) return "";
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const ab = Math.hypot(b.x - a.x, b.y - a.y);
    const bc = Math.hypot(c.x - b.x, c.y - b.y);
    if (!ab || !bc) continue;
    const r = Math.min(radius, ab / 2, bc / 2);
    const p = { x: b.x - ((b.x - a.x) / ab) * r, y: b.y - ((b.y - a.y) / ab) * r };
    const q = { x: b.x + ((c.x - b.x) / bc) * r, y: b.y + ((c.y - b.y) / bc) * r };
    d += ` L ${p.x} ${p.y} Q ${b.x} ${b.y} ${q.x} ${q.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

// The arrowheads a drawing's lines use, by `id` so two drawings on a page keep their own, and
// the cross a refused read ends in. A line's arrowhead is its colour: red for one that breaks a
// rule or takes untrusted text to an outside action unstopped, orange for one that carries it,
// green out of what stopped it (#83), and otherwise its style's.
const ARROWS = ["solid", "dotted", "thick", "broken", "carries", "stopped", "added"] as const;
const THICK = new Set<string>(["thick", "broken", "carries", "stopped", "added"]);
type Arrowed = Pick<DrawnLine, "style" | "broken" | "untrusted" | "change">;
// A line added since the version compared with is thick ink (#141), unless it
// is red or carries untrusted text, which keep their colours.
const addedInk = (line: Arrowed) => line.change === "added" && !line.broken && !line.untrusted;
const arrowKind = (line: Arrowed) =>
  line.broken || line.untrusted === "unstopped" ? "broken" : (line.untrusted ?? (addedInk(line) ? "added" : line.style));
export const arrowOf = (id: string, line: Arrowed) => `${id}-arrow-${arrowKind(line)}`;
export function Arrowheads({ id }: { id: string }) {
  return (
    <defs>
      <marker id={`${id}-cross`} className="flow-arrow cross" viewBox="0 0 10 10" refX={5} refY={5} markerWidth={10} markerHeight={10} markerUnits="userSpaceOnUse">
        <path d="M 1 1 L 9 9 M 9 1 L 1 9" />
      </marker>
      {ARROWS.map((kind) => (
        <marker
          key={kind}
          id={`${id}-arrow-${kind}`}
          className={`flow-arrow ${kind}`}
          viewBox="0 0 10 10"
          refX={9}
          refY={5}
          markerWidth={THICK.has(kind) ? 9 : 11}
          markerHeight={THICK.has(kind) ? 9 : 11}
          markerUnits="userSpaceOnUse"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" />
        </marker>
      ))}
    </defs>
  );
}

// A line: solid for the workflow's own flow, dotted for data, thick for a
// standing rule, red for one that breaks a rule, and a cross at the end of a
// read the design refuses. Untrusted text (#83) makes it thick orange where it
// carries the text, thick green out of what stopped it, and thick red the
// whole way to an outside action nothing stops. Only React Flow draws an end
// `bare`, with no arrowhead, while a jump along it is previewed (#137).
export function LineGraphic({ id, line, d, bare }: { id: string; line: DrawnLine; d: string; bare?: "start" | "end" }) {
  const arrow = `url(#${arrowOf(id, line)})`;
  return (
    <path
      className={`flow-line ${line.style}${line.broken ? " broken" : ""}${line.untrusted ? ` ${line.untrusted}` : ""}${addedInk(line) ? " added" : ""}${line.fade ? ` fade-${line.fade}` : ""}`}
      d={d}
      markerEnd={bare === "end" ? undefined : line.refused ? `url(#${id}-cross)` : line.arrowEnd ? arrow : undefined}
      markerStart={line.arrowStart && bare !== "start" ? arrow : undefined}
    />
  );
}

// The tag on a line's label (#141): "+ New" on a red line the version compared
// with didn't have, and "~ Changed" on a line that changed.
const lineTag =(line: Pick<DrawnLine, "newError" | "change">) =>
  line.newError ? ({ text: TAG.added, change: "added" } as const) : line.change === "changed" ? ({ text: TAG.changed, change: "changed" } as const) : undefined;

// A line's label: a pill centred on its line, with the tag of a comparison
// (#141) over its top left corner, faded as its line is.
export function LabelGraphic({ label, at, style, line }: { label: DrawnLabel; at: Point; style: string; line?: Pick<DrawnLine, "newError" | "change" | "fade"> }) {
  const top = at.y - label.height / 2;
  const tag = line && lineTag(line);
  return (
    <g className={`flow-line-label ${style}${line?.fade ? ` fade-${line.fade}` : ""}`}>
      {tag && <Tag text={tag.text} change={tag.change} x={at.x - label.width / 2} y={top - TAG_BOX.height - 3} />}
      <rect x={at.x - label.width / 2} y={top} width={label.width} height={label.height} rx={Math.min(label.height / 2, 11)} />
      <text textAnchor="middle" fontSize={LINE_LABEL.size}>
        {label.lines.map((line, i) => (
          <tspan key={i} x={at.x} y={top + LINE_LABEL.padY + i * LINE_LABEL.line + baseline(LINE_LABEL.size, LINE_LABEL.line)}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
}

// A part's note mark (#60): a small round note icon, centred at its bottom right. When one of
// its notes is a gap, something missing from the design, it is a warning mark instead.
export const NOTE_R = 12;
export function NoteIcon({ count, gap = false }: { count: number; gap?: boolean }) {
  return (
    <g className={`flow-note-icon${gap ? " gap" : ""}`}>
      <circle r={NOTE_R} />
      {gap ? (
        <g>
          <path d="M0 -6.5L6.8 5.5H-6.8z" />
          <path d="M0 -2.2v3.6M0 3.6v0.1" />
        </g>
      ) : (
        <g transform="translate(-7, -7)">
          <path d="M3 1.5h5.5L11 4v8.5H3z" fill="none" />
          <path d="M5 6.5h4M5 9h4" />
        </g>
      )}
      {count > 1 && (
        <text x={NOTE_R + 2} y={4} fontSize={11}>
          {count}
        </text>
      )}
    </g>
  );
}
