import Link from "next/link";
import type { PartLink } from "@/server/part-links";
import type { countsOf } from "@/server/compare";
import { CURRENT_AWML } from "@/server/awml-file";
import type { CheckedFile } from "./Checks";
import { Drawing } from "./Drawing";
import { FileDiff, type DiffRow } from "./FileDiff";
import { undrawnText, type Drawings, type Undrawn } from "./flow/drawing";
import { PageBar } from "./PageBar";
import type { ListedVersion } from "./VersionList";
import { When } from "./When";

// A part, scope or note a comparison removed (#141): its kind and old label,
// and what it was joined to, in words.
export type RemovedCard = { id: string; kind: string; label: string; joined: string };

export type CompareViewProps = {
  owner: string;
  slug: string;
  title: string;
  visibility: "public" | "private";
  // What checking the newer version found, for the bar's badge.
  checks: CheckedFile[];
  from: number;
  to: { number: number; pushedAt: Date; pushedBy: string | null };
  versions: ListedVersion[];
  // The newer version's page.
  address: string;
  // Why the two can't be compared, when they can't.
  unreadable?: string;
  counts?: ReturnType<typeof countsOf>;
  // The part or scope each chip of the summary moves the drawing to.
  targets?: { added?: string; changed?: string; linesAdded?: string; linesChanged?: string; newErrors?: string };
  // The newer version drawn, marked with what changed, and Changes only.
  drawing?: Drawings | Undrawn | null;
  links?: PartLink[];
  changes?: { drawings: Drawings | Undrawn | null; on: boolean };
  removed?: RemovedCard[];
  removedLines?: { from: string; to: string }[];
  file?: DiffRow[];
  // Each end stored in an older AWML, whose file is compared converted.
  converted?: { number: number; awml: string | null }[];
};

// The page that shows what changed between two versions of a workflow
// (#141), at /{owner}/{slug}/compare/{m}...{n}: the workflow's bar, with Open
// version n in place of Info, Change and Fork and a compare bar in place of
// the tabs; a summary of what changed; the newer version drawn, marked with
// it; what was removed; and the file's diff.
export function CompareView(p: CompareViewProps) {
  return (
    <article className="wf-full compare">
      <PageBar
        owner={
          <>
            <Link href={`/${p.owner}`}>{p.owner}</Link> /
          </>
        }
        title={p.title}
        checks={p.checks}
        meta={p.visibility === "public" ? "Public" : "Private"}
        tabs={<CompareBar {...p} />}
        info={false}
      >
        <Link className="button compare-open" href={p.address}>
          Open version {p.to.number}
        </Link>
      </PageBar>
      <div className="compare-body">
        {p.unreadable !== undefined ? (
          <p className="cannot-draw">{p.unreadable}</p>
        ) : (
          <>
            {p.counts && <Summary counts={p.counts} targets={p.targets ?? {}} />}
            <figure className="figure compare-stage" aria-label={`${p.title}, version ${p.to.number} with what changed since version ${p.from}`}>
              {p.drawing && !("undrawn" in p.drawing) ? (
                <Drawing drawings={p.drawing} links={p.links} changes={p.changes} />
              ) : (
                <p className="cannot-draw">{p.drawing ? undrawnText(p.drawing, "workflow") : `Version ${p.to.number} can't be drawn.`}</p>
              )}
            </figure>
            <Removed removed={p.removed ?? []} lines={p.removedLines ?? []} />
            <section className="compare-file">
              <h2>workflow.yaml</h2>
              {p.converted && p.converted.length > 0 && <p className="converted">{convertedText(p.converted)}</p>}
              <FileDiff rows={p.file ?? []} />
            </section>
          </>
        )}
      </div>
    </article>
  );
}

// "Version 1 is stored in AWML 0.8, so the files compared are both converted
// to AWML 0.11.", saying each end stored in an older AWML.
function convertedText(converted: { number: number; awml: string | null }[]) {
  const said = converted.map((v, i) => `${i ? "version" : "Version"} ${v.number}${i ? "" : " is stored"} in ${v.awml ? `AWML ${v.awml}` : "an older AWML"}`);
  return `${said.join(" and ")}, so the files compared are both converted to AWML ${CURRENT_AWML}.`;
}

// "Comparing [version 6 ▾] ... [version 7 ▾]", then when and by whom the newer
// was pushed. Each pick opens the other versions it may be, each linked to
// its comparison: the base any before the head, the head any after the base.
function CompareBar(p: CompareViewProps) {
  const at = (from: number, to: number) => `/${p.owner}/${p.slug}/compare/${from}...${to}`;
  const older = p.versions.filter((v) => v.number < p.to.number).reverse();
  const newer = p.versions.filter((v) => v.number > p.from).reverse();
  return (
    <div className="compare-bar">
      <span className="compare-label">Comparing</span>
      <Pick className="compare-pick compare-base" number={p.from} versions={older} href={(n) => at(n, p.to.number)} />
      <span className="compare-dots" aria-label="to">
        ...
      </span>
      <Pick className="compare-pick compare-head" number={p.to.number} versions={newer} href={(n) => at(p.from, n)} />
      <span className="compare-when">
        version {p.to.number} pushed
        {p.to.pushedBy && (
          <>
            {" by "}
            <Link href={`/${encodeURIComponent(p.to.pushedBy)}`}>{p.to.pushedBy}</Link>
          </>
        )}{" "}
        <When at={p.to.pushedAt} />
      </span>
    </div>
  );
}

const Chevron = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
    <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// One end of the comparison, which opens the versions it may be instead,
// each linked to that comparison, and the one shown in bold. A <details>, so
// it works without scripts.
function Pick({ className, number, versions, href }: { className: string; number: number; versions: ListedVersion[]; href: (n: number) => string }) {
  return (
    <details className={className}>
      <summary>
        <span className="long">version {number}</span>
        <span className="short">v{number}</span>
        <Chevron />
      </summary>
      <ol className="compare-pick-list">
        {versions.map((v) => (
          <li key={v.number}>
            {v.number === number ? (
              <strong>version {v.number}</strong>
            ) : (
              <Link href={href(v.number)}>version {v.number}</Link>
            )}
            <span className="note">
              {v.pushedBy ? ` · ${v.pushedBy} · ` : " · "}
              <When at={v.pushedAt} />
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

// One chip per count, none for a count of none, each moving to the first such
// change: on the drawing for what was added or changed, to the Removed list
// for what was removed. On a phone each is shorter: "+2 parts ~1 −1 · +2 lines −2".
function Summary({ counts: c, targets }: { counts: NonNullable<CompareViewProps["counts"]>; targets: NonNullable<CompareViewProps["targets"]> }) {
  const plural = (n: number, one: string) => (n === 1 ? one : `${one}s`);
  type Chip = { key: string; n: number; sign: string; words: string; href?: string };
  // The first chip of each group names what it counts.
  const group = (noun: string, chips: Chip[]) =>
    chips
      .filter((chip) => chip.n > 0)
      .map((chip, i) => ({
        ...chip,
        long: `${chip.sign} ${chip.n} ${i === 0 ? `${plural(chip.n, noun)} ` : ""}${chip.words}`,
        short: `${chip.sign}${chip.n}${i === 0 ? ` ${plural(chip.n, noun)}` : ""}`,
      }));
  const parts = group("part", [
    { key: "added", n: c.added, sign: "+", words: "added", href: targets.added && `#${targets.added}` },
    { key: "changed", n: c.changed, sign: "~", words: "changed", href: targets.changed && `#${targets.changed}` },
    { key: "removed", n: c.removed, sign: "−", words: "removed", href: "#removed" },
  ]);
  const lines = group("line", [
    { key: "added", n: c.linesAdded, sign: "+", words: "added", href: targets.linesAdded && `#${targets.linesAdded}` },
    { key: "changed", n: c.linesChanged, sign: "~", words: "changed", href: targets.linesChanged && `#${targets.linesChanged}` },
    { key: "removed", n: c.linesRemoved, sign: "−", words: "removed", href: "#removed" },
  ]);
  // Scopes and notes are only ever counted as removed, each in a chip of its own.
  const others = [
    ...group("scope", [{ key: "removed", n: c.scopesRemoved, sign: "−", words: "removed", href: "#removed" }]),
    ...group("note", [{ key: "removed", n: c.notesRemoved, sign: "−", words: "removed", href: "#removed" }]),
  ];
  const chip = (x: (typeof parts)[number], kind: string) => {
    const words = (
      <>
        <span className="long">{x.long}</span>
        <span className="short">{x.short}</span>
      </>
    );
    return x.href ? (
      <a key={`${kind}-${x.key}`} className={`compare-chip ${x.key}`} href={x.href}>
        {words}
      </a>
    ) : (
      <span key={`${kind}-${x.key}`} className={`compare-chip ${x.key}`}>
        {words}
      </span>
    );
  };
  return (
    <div className="compare-summary">
      {parts.map((x) => chip(x, "part"))}
      {parts.length > 0 && lines.length > 0 && (
        <span className="compare-sep" aria-hidden="true">
          ·
        </span>
      )}
      {lines.map((x) => chip(x, "line"))}
      {others.length > 0 && parts.length + lines.length > 0 && (
        <span className="compare-sep" aria-hidden="true">
          ·
        </span>
      )}
      {others.map((x, i) => chip(x, `other-${i}`))}
      {c.newErrors > 0 ? (
        targets.newErrors ? (
          <a className="compare-chip error" href={`#${targets.newErrors}`}>
            {c.newErrors} new {plural(c.newErrors, "error")}
          </a>
        ) : (
          <span className="compare-chip error">
            {c.newErrors} new {plural(c.newErrors, "error")}
          </span>
        )
      ) : (
        <span className="compare-chip none">No new errors</span>
      )}
      {c.fixed > 0 && (
        <span className="compare-chip fixed">
          {c.fixed} {plural(c.fixed, "error")} fixed
        </span>
      )}
    </div>
  );
}

// What was removed: a card for each part, scope or note, its kind, its old
// label struck through and what it was joined to; then each removed line
// between parts both still there, as "from → to".
function Removed({ removed, lines }: { removed: RemovedCard[]; lines: { from: string; to: string }[] }) {
  return (
    <section className="compare-removed" id="removed">
      <h2>Removed</h2>
      {removed.length === 0 && lines.length === 0 && <p className="after">Nothing was removed.</p>}
      {removed.length > 0 && (
        <ul className="removed-cards">
          {removed.map((r) => (
            <li key={`${r.kind}:${r.id}`} className="removed-card">
              <span className="removed-kind">{r.kind}</span>
              <del>{r.label}</del>
              {r.joined && <p>{r.joined}</p>}
            </li>
          ))}
        </ul>
      )}
      {lines.length > 0 && (
        <>
          <h3>Lines</h3>
          <ul className="removed-lines">
            {lines.map((l, i) => (
              <li key={i}>
                <del>
                  {l.from} → {l.to}
                </del>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
