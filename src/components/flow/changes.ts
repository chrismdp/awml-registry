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
import type { Diff, DiffField, DiffLine } from "@/engine";
import type { Drawing, DrawnLine, DrawnPart } from "./drawing";

export const TAG = { added: "+ New", changed: "~ Changed" } as const;

// A tag's size, drawn above a part's top left corner, or before a line's label.
export const TAG_BOX = { height: 20, gap: 6, padX: 7, size: 11 };

// How far a ring stands off a part's edge.
export const RING = 5;

// Only a line the drawing draws is marked: a tie and a hidden line are not drawn.
const drawn = (l: Pick<DiffLine, "kind">) => l.kind !== "tie" && l.kind !== "hidden";
const folded = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();

// Whether a line the drawing draws is, or takes in, the engine's line `dl`.
// readGraph draws lines between the same two parts apart when one says
// something and the other doesn't, or one breaks a rule and the other
// doesn't, and joins the rest, their labels joined (see graph.ts). So a
// drawn line is the engine's line when its ends match, it breaks a rule just
// when that line does, and its label is what that line alone would say, or,
// for lines joined, takes in what that line says. A line changed comes with
// only the fields that changed, so it is matched by its new label when that
// changed, and otherwise by its ends.
export function lineMatches(
  l: { from: string; to: string; label?: string; broken?: boolean },
  dl: DiffLine | (Pick<DiffLine, "from" | "to" | "kind"> & { fields: DiffField[] }),
): boolean {
  if (l.from !== dl.from || l.to !== dl.to) return false;
  if ("fields" in dl) {
    const now = dl.fields.find((f) => f.field === "label");
    if (!now) return true;
    const said = folded(now.to);
    return said === "" ? !folded(l.label) || Boolean(l.broken) : saysOf(folded(l.label)).some((t) => same(t, said));
  }
  const breaks = (dl.breaks ?? []).map(folded).filter(Boolean);
  if (Boolean(l.broken) !== breaks.length > 0) return false;
  const said = [folded(dl.label), ...(dl.widens ?? []).map(folded)].filter(Boolean).join(" · ");
  const label = folded(l.label);
  return same(label, [said, ...breaks].filter(Boolean).join(" · ")) || (said !== "" && saysOf(label).some((t) => same(t, said)));
}

// What each of the lines a drawn line joins says, read back from its label
// as readGraph's `joined` builds it: "[a + b]" says "[a]" and "[b]", and
// "x + y" says "x" and "y", before any rule broken, after " · ".
function saysOf(label: string): string[] {
  const all = [label];
  const cut = label.split(" · ");
  for (let n = 1; n <= cut.length; n++) {
    const said = cut.slice(0, n).join(" · ");
    all.push(said);
    const condition = /^\[([^\[\]]*)\]$/.exec(said);
    all.push(...(condition ? condition[1].split(" + ").map((t) => `[${t}]`) : said.split(" + ")));
  }
  return all;
}

// Two labels the same but for spaces: a drawn label is wrapped, a word too
// long for one line split with no space, and its lines are joined with one.
const same = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

// A drawn line's label as one text, its wrapped lines joined.
const labelOf = (l: DrawnLine) => (l.label ? l.label.lines.join(" ") : undefined);

// Each changed part's fields with their words worked out once for a diff,
// however many layouts of it are marked, not each time a part is drawn.
const was = new WeakMap<Diff, Map<string, NonNullable<DrawnPart["was"]>>>();
function wasOf(diff: Diff) {
  let m = was.get(diff);
  if (!m) {
    m = new Map(diff.parts.changed.map((p) => [p.id, p.fields.map((f) => ({ ...f, runs: wordsOf(valueText(f.from), valueText(f.to)) }))]));
    was.set(diff, m);
  }
  return m;
}

// A drawing of the newer version marked with what changed since the older, as
// `diff` gives it: the whole drawing, `full`, or `changes`, Changes only.
export function markDrawing(d: Drawing, diff: Diff, mode: "full" | "changes"): Drawing {
  const added = new Set(diff.parts.added.map((p) => p.id));
  const changed = wasOf(diff);
  const linesAdded = diff.lines.added.filter(drawn);
  const linesChanged = diff.lines.changed.filter(drawn);
  const newErrors = diff.errors.new;
  const fade = mode === "full" ? "back" : "half";
  const parts = d.parts.map((p): DrawnPart =>
    added.has(p.id) ? { ...p, change: "added" } : changed.has(p.id) ? { ...p, change: "changed", was: changed.get(p.id) } : { ...p, fade },
  );
  const lines = d.lines.map((l): DrawnLine => {
    const read = { from: l.from, to: l.to, label: labelOf(l), broken: l.broken };
    const is = (dl: Parameters<typeof lineMatches>[1]) => lineMatches(read, dl);
    const marks = {
      ...(linesAdded.some(is) ? { change: "added" as const } : linesChanged.some(is) ? { change: "changed" as const } : {}),
      ...(newErrors.some(is) ? { newError: true as const } : {}),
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
