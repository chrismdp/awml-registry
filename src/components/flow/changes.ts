// What changed between two versions of a workflow, marked on the newer one's
// drawing (#141). The engine's `diff` says what changed, and this only marks
// it: an added part gets a solid ink ring and a "+ New" tag, a changed one a
// dashed ring and a "~ Changed" tag, with each field as it was and is; an
// added line is drawn in thick ink, and a new red line keeps its red and gets
// the "+ New" tag on its label; everything else fades, as what isn't
// connected to a lit part does, or in Changes only, where it is drawn only
// beside what changed, to half strength. No new colour: every colour already
// means something in a drawing. A mark is added to a layout once it is read,
// never stored with it, since one layout serves every page that draws its
// graph.
import type { Diff, DiffLine } from "@/engine";
import type { Drawing, DrawnLine, DrawnPart } from "./drawing";

export const TAG = { added: "+ New", changed: "~ Changed" } as const;

// A tag's size, drawn above a part's top left corner, or before a line's label.
export const TAG_BOX = { height: 20, gap: 6, padX: 7, size: 11 };

// How far a ring stands off a part's edge.
export const RING = 5;

// Only a line the drawing draws is marked: a tie and a hidden line are not drawn.
const drawn = (l: Pick<DiffLine, "kind">) => l.kind !== "tie" && l.kind !== "hidden";
const ends = (l: { from: string; to: string }) => `${l.from}\n${l.to}`;

// A drawing of the newer version marked with what changed since the older, as
// `diff` gives it: the whole drawing, `full`, or `changes`, Changes only.
export function markDrawing(d: Drawing, diff: Diff, mode: "full" | "changes"): Drawing {
  const added = new Set(diff.parts.added.map((p) => p.id));
  // Each changed field's words worked out once here, not each time its part is drawn.
  const changed = new Map(diff.parts.changed.map((p) => [p.id, p.fields.map((f) => ({ ...f, runs: wordsOf(valueText(f.from), valueText(f.to)) }))]));
  const linesAdded = new Set(diff.lines.added.filter(drawn).map(ends));
  const linesChanged = new Set(diff.lines.changed.filter(drawn).map(ends));
  const newErrors = new Set(diff.errors.new.map(ends));
  const fade = mode === "full" ? "back" : "half";
  const parts = d.parts.map((p): DrawnPart =>
    added.has(p.id) ? { ...p, change: "added" } : changed.has(p.id) ? { ...p, change: "changed", was: changed.get(p.id) } : { ...p, fade },
  );
  const lines = d.lines.map((l): DrawnLine => {
    const key = ends(l);
    const marks = {
      ...(linesAdded.has(key) ? { change: "added" as const } : linesChanged.has(key) ? { change: "changed" as const } : {}),
      ...(newErrors.has(key) ? { newError: true as const } : {}),
    };
    return Object.keys(marks).length ? { ...l, ...marks } : { ...l, fade };
  });
  // Room above the drawing for a tag over a part along its top, and round it for a ring.
  const top = TAG_BOX.height + TAG_BOX.gap + RING;
  return { ...d, parts, lines, box: { x: d.box.x - RING, y: d.box.y - top, width: d.box.width + 2 * RING, height: d.box.height + top + RING } };
}

// A field's value as a reader reads it: a text as it is, a list as its items.
export function valueText(value: unknown): string {
  if (value === undefined || value === null || value === "") return "none";
  if (Array.isArray(value)) return value.length ? value.map(valueText).join(", ") : "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

// A field's name as a reader reads it: "label" as "Label".
export const fieldName = (field: string) => field.slice(0, 1).toUpperCase() + field.slice(1);

// What a changed part says it was, one field to a line: "Label: was → is".
export const wasText = (was: NonNullable<DrawnPart["was"]>) =>
  was.map((f) => `${fieldName(f.field)}: ${valueText(f.from)} → ${valueText(f.to)}`).join("\n");

// The most words compared in one field, old by new, past which the whole new
// value is shaded, so a long description costs no more than this.
const MOST = 250_000;

// The new value of a changed field in runs, each saying whether its words are
// added to the old: the words both share, in order, are not. The engine says
// which field changed; this only shades its words for the note card.
export function wordsOf(was: string, is: string): { text: string; added: boolean }[] {
  const a = was.match(/\S+\s*/g) ?? [];
  const b = is.match(/\S+\s*/g) ?? [];
  if (!b.length) return [];
  const runs: { text: string; added: boolean }[] = [];
  const push = (text: string, added: boolean) => {
    const last = runs.at(-1);
    if (last && last.added === added) last.text += text;
    else runs.push({ text, added });
  };
  if (a.length * b.length > MOST) return [{ text: is, added: true }];
  // The longest run of shared words, by the words from each end onwards.
  const same = (i: number, j: number) => a[i].trim() === b[j].trim();
  const n = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) n[i][j] = same(i, j) ? n[i + 1][j + 1] + 1 : Math.max(n[i + 1][j], n[i][j + 1]);
  for (let i = 0, j = 0; j < b.length; ) {
    if (i < a.length && same(i, j)) {
      push(b[j], false);
      i++;
      j++;
    } else if (i < a.length && n[i + 1][j] >= n[i][j + 1]) i++;
    else push(b[j++], true);
  }
  return runs;
}
