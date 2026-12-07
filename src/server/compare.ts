// Show changes (#141): what changed between two versions of a workflow, as
// the engine's `diff` works it out, so the registry and `awml diff` give the
// same answer and the registry does no comparing of its own. The page, the
// API and the MCP tool `compare` all read it here. It is worked out when it
// is read, from the stored versions, which never change; nothing is saved
// but the Changes only drawing's layout, stored as every layout is.
import type { Db } from "@/db/client";
import { engine, type Diff } from "@/engine";
import type { EngineGraph, Graph } from "@/components/flow/graph";
import { lineMatches } from "@/components/flow/changes";
import { asRead } from "./as-read";
import { awmlOf, CURRENT_AWML } from "./awml-file";
import { readComparison, type VersionRead } from "./registry";
import type { Viewer } from "./viewer";

// The two versions an address compares, `{m}...{n}`, base first, as GitHub's
// compare does: two version numbers joined by three dots, m before n. Null
// for anything else.
export function rangeOf(range: string): { from: number; to: number } | null {
  const m = /^([1-9]\d{0,8})\.\.\.([1-9]\d{0,8})$/.exec(range);
  if (!m) return null;
  const [from, to] = [Number(m[1]), Number(m[2])];
  return from < to ? { from, to } : null;
}

// The address of a comparison's page.
export const comparePath = (owner: string, slug: string, from: number, to: number) =>
  `/${encodeURIComponent(owner)}/${encodeURIComponent(slug)}/compare/${from}...${to}`;

export type Comparison = {
  from: VersionRead;
  to: VersionRead;
  // The file of each as the engine reads it: converted to AWML 0.11 when it
  // is stored in an older AWML, as it is drawn.
  files: { from: string; to: string };
  diff: Diff;
  // Each end stored in an older AWML, whose converted file is compared.
  converted: { number: number; awml: string | null }[];
};

// Two versions that can't be compared, and why.
export type Unreadable = { from: VersionRead; to: VersionRead; unreadable: string };

// Two versions of a workflow compared, `range` being two version numbers, the
// older first, or null for a range that isn't. Null when the viewer may not
// see the workflow, whatever the range; refused when the range isn't two of
// its versions, the older first; and unreadable, with why, when either
// version's file can't be read as AWML 0.11, which only a version stored in
// an older AWML can be.
export async function compareVersions(
  db: Db,
  viewer: Viewer,
  owner: string,
  slug: string,
  range: { from: number; to: number } | null,
): Promise<Comparison | Unreadable | { refused: string } | null> {
  engine.start().catch(() => {});
  const read = await readComparison(db, viewer, owner, slug, range);
  if (!read || "refused" in read) return read;
  const [from, to] = await Promise.all([fileOf(read.from), fileOf(read.to)]);
  for (const [v, f] of [
    [read.from, from],
    [read.to, to],
  ] as const)
    if ("error" in f) return { ...read, unreadable: `Version ${v.number} can't be read as AWML ${CURRENT_AWML}: ${f.error.join(" ")}` };
  const files = { from: (from as { file: string }).file, to: (to as { file: string }).file };
  let diff: Diff;
  try {
    diff = await engine.diff(files.from, files.to);
  } catch (e) {
    return { ...read, unreadable: `Versions ${read.from.number} and ${read.to.number} can't be compared: ${(e as Error).message}` };
  }
  const converted = [read.from, read.to]
    .map((v) => ({ number: v.number, awml: storedAwml(v) }))
    .filter((v) => v.awml !== CURRENT_AWML);
  return { from: read.from, to: read.to, files, diff, converted };
}

// The AWML a version's file says it is, or for a version stored before 0.4,
// its security or platform file.
const storedAwml = (v: VersionRead) => awmlOf(v.files.workflow ?? v.files.security ?? v.files.platform);

// A version's one workflow as the engine reads it: its file, or for a
// version stored before 0.4, its security and platform views joined, or,
// where they don't join, the security view alone, converted, as its page
// draws it.
async function fileOf(v: VersionRead) {
  const { files } = v;
  if (files.workflow !== undefined) return asRead(files, "workflow");
  if (files.platform !== undefined) {
    const joined = await asRead(files, "platform");
    if (!("error" in joined) || files.security === undefined) return joined;
  }
  return asRead(files, "security");
}

// How much changed, as the page's summary and the tool's text count it, each
// count of one kind of thing so its chip can name it: the parts added, changed
// and removed; the lines the drawing draws added, changed and removed; the
// scopes and notes removed, as Removed lists them; and the errors new and fixed.
// Given the two versions' graphs as drawn, the lines counted are the lines
// the drawing draws, which may join several of the engine's into one.
export function countsOf(diff: Diff, graphs?: { older: Graph; newer: Graph }) {
  const drawn = (l: { kind: string }) => l.kind !== "tie" && l.kind !== "hidden";
  const count = (lines: Diff["lines"]["added"] | Diff["lines"]["changed"], g?: Graph) =>
    g ? g.lines.filter((l) => lines.some((dl) => drawn(dl) && lineMatches(l, dl))).length : lines.filter(drawn).length;
  return {
    added: diff.parts.added.length,
    changed: diff.parts.changed.length,
    removed: diff.parts.removed.length,
    linesAdded: count(diff.lines.added, graphs?.newer),
    linesChanged: count(diff.lines.changed, graphs?.newer),
    linesRemoved: count(diff.lines.removed, graphs?.older),
    scopesRemoved: diff.scopes.removed.length,
    notesRemoved: diff.notes.removed.length,
    newErrors: diff.errors.new.length,
    fixed: diff.errors.fixed.length,
  };
}

// What the API and the tool answer: the engine's diff, with the two versions
// and the comparison's page.
export const comparisonAnswer = (c: Comparison, url: string) => ({ ...c.diff, from: c.from.number, to: c.to.number, url });

// The newer version's graph, as the engine gives it, cut to what Changes only
// draws (#141): the parts added or changed, the parts they join to, the lines
// between them, the scopes round them and the notes tied to them. Null when
// no part or line in the drawing was added or changed. As JSON, so its layout is
// stored and kept by its graph, as every drawing's is.
export function changesOnlyGraph(json: string, diff: Diff): string | null {
  const g = JSON.parse(json) as EngineGraph;
  const drawnLine = (l: { kind: string }) => l.kind !== "tie" && l.kind !== "hidden";
  const changed = new Set([...diff.parts.added, ...diff.parts.changed].map((p) => p.id));
  // What changed, and the ends of each line added or changed, a new red one among them.
  const ends = new Set([...diff.lines.added, ...diff.lines.changed, ...diff.errors.new].filter(drawnLine).flatMap((l) => [l.from, l.to]));
  const parts = new Set(g.parts.map((p) => p.id).filter((id) => changed.has(id) || ends.has(id)));
  if (!parts.size) return null;
  for (const l of g.lines.filter(drawnLine)) {
    if (changed.has(l.from)) parts.add(l.to);
    if (changed.has(l.to)) parts.add(l.from);
  }
  const groups = new Map(g.groups.map((s) => [s.id, s]));
  const kept = new Set<string>();
  for (const p of g.parts.filter((p) => parts.has(p.id)))
    for (let at = p.in, up = 0; at !== undefined && groups.has(at) && !kept.has(at) && up < g.groups.length; at = groups.get(at)!.in, up++)
      kept.add(at);
  const shown = (id: string) => parts.has(id) || kept.has(id);
  return JSON.stringify({
    ...g,
    groups: g.groups.filter((s) => kept.has(s.id)),
    parts: g.parts.filter((p) => parts.has(p.id)),
    lines: g.lines.filter((l) => shown(l.from) && shown(l.to)),
    comments: g.comments.flatMap((c) => {
      const ties = c.ties.filter(shown);
      return ties.length ? [{ ...c, ties }] : [];
    }),
  } satisfies EngineGraph);
}
