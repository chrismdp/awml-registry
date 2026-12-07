// The file's diff on a comparison's page (#141): workflow.yaml line by line,
// as the engine's `diff` gives it in unified form, numbered on both sides,
// added lines shaded with "+", removed ones struck through with "−", and each
// run of unchanged lines folded to the two lines of context either side of a
// change. On a phone it keeps one line-number column and wraps long lines
// (site.css).

export type DiffRow = { kind: "same" | "add" | "del"; old?: number; new?: number; text: string } | { fold: number };

// How many unchanged lines are kept beside a change.
const CONTEXT = 2;

// The rows of a unified diff of a file `total` lines long before the change,
// each line numbered, with the runs of unchanged lines folded. The lines
// before, between and after its hunks are unchanged, and folded too.
export function diffRows(unified: string, total: number): DiffRow[] {
  type Line = { kind: "same" | "add" | "del"; old?: number; new?: number; text: string } | { hidden: number };
  const lines: Line[] = [];
  let old = 0;
  let now = 0;
  let after = 0;
  for (const line of unified.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      const [start, newStart] = [Number(hunk[1]), Number(hunk[2])];
      if (start - 1 > after) lines.push({ hidden: start - 1 - after });
      old = start;
      now = newStart;
      continue;
    }
    if (!old && !now) continue;
    if (line.startsWith(" ")) lines.push({ kind: "same", old: old++, new: now++, text: line.slice(1) });
    else if (line.startsWith("-")) lines.push({ kind: "del", old: old++, text: line.slice(1) });
    else if (line.startsWith("+")) lines.push({ kind: "add", new: now++, text: line.slice(1) });
    else continue;
    after = old - 1;
  }
  if (!lines.length) return [];
  if (total > after) lines.push({ hidden: total - after });

  // Each line by how far it is from the nearest change, counting a hidden run as its length.
  const changed = (l: Line) => "kind" in l && l.kind !== "same";
  const near = new Array<boolean>(lines.length).fill(false);
  for (const way of [1, -1]) {
    let since = Infinity;
    for (let k = way > 0 ? 0 : lines.length - 1; k >= 0 && k < lines.length; k += way) {
      const l = lines[k];
      if (changed(l)) since = 0;
      else since += "hidden" in l ? l.hidden : 1;
      if (since <= CONTEXT && !("hidden" in l)) near[k] = true;
    }
  }
  const rows: DiffRow[] = [];
  lines.forEach((l, k) => {
    if (!("hidden" in l) && (changed(l) || near[k])) rows.push(l);
    else {
      const last = rows.at(-1);
      const n = "hidden" in l ? l.hidden : 1;
      if (last && "fold" in last) last.fold += n;
      else rows.push({ fold: n });
    }
  });
  return rows;
}

const SIGN = { same: "", add: "+", del: "−" };

export function FileDiff({ rows }: { rows: DiffRow[] }) {
  if (!rows.length) return <p className="after">The file is the same in both.</p>;
  return (
    <div className="diff" role="table" aria-label="workflow.yaml, line by line">
      {rows.map((r, i) =>
        "fold" in r ? (
          <div key={i} className="diff-fold" role="row">
            <span role="cell">
              ⋯ {r.fold} unchanged {r.fold === 1 ? "line" : "lines"}
            </span>
          </div>
        ) : (
          <div key={i} className={`diff-row ${r.kind}`} role="row">
            <span className="diff-sign" role="cell" aria-label={r.kind === "add" ? "Added" : r.kind === "del" ? "Removed" : undefined}>
              {SIGN[r.kind]}
            </span>
            <span className="diff-num old" role="cell">
              {r.old}
            </span>
            <span className="diff-num new" role="cell">
              {r.new}
            </span>
            <code role="cell">{r.text}</code>
          </div>
        ),
      )}
    </div>
  );
}
