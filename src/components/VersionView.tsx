import Link from "next/link";
import MarkdownIt from "markdown-it";
import type { Summary } from "@/engine";
import { mcpUrl } from "@/server/http";
import type { PageView } from "@/server/page";
import type { PartLink } from "@/server/part-links";
import type { FileName, Origin, Referrer, View } from "@/server/registry";
import type { ShownRef } from "@/server/refs";
import type { ListedSystem } from "@/server/systems";
import { fork } from "@/app/[owner]/[slug]/actions";
import { names, stepCount } from "@/server/summary";
import { CURRENT_AWML } from "@/server/awml-file";
import { Checks, ChecksMark, ConvertNotes, mistakeMessages, mistakesIn, type CheckedFile } from "./Checks";
import { ConvertedNote } from "./ConvertedNote";
import { CopyButton } from "./CopyButton";
import { ForkForm } from "./ForkForm";
import { HashPanel, PanelButton } from "./HashPanel";
import { PageBar } from "./PageBar";
import { Versions, type ListedVersion } from "./VersionList";
import { Drawing } from "./Drawing";
import { Placed, WhereItCanRun } from "./WhereItCanRun";
import type { JudgedPlatform, Placement } from "@/server/fit";
import { undrawnText, type Drawings, type Undrawn } from "./flow/drawing";
import { count } from "./words";

export type VersionViewProps = {
  owner: string;
  slug: string;
  title: string;
  // The file's `description`, Markdown, as the engine reads the file, or "".
  description: string;
  visibility: "public" | "private";
  number: number;
  // Whether this workflow is a fork, and of which version, when the viewer
  // may see the original.
  forked: boolean;
  forkedFrom: Origin | null;
  // The forks of this workflow the viewer may see: how many, and the newest.
  forks: { total: number; forks: (Origin & { title: string; visibility: "public" | "private" })[] };
  // How the viewer may fork it: into one of their owners, or after signing
  // in. Null for a private workflow, which cannot be forked.
  fork: { owners: string[] } | { signIn: string } | null;
  // The page's address without a view: /owner/slug for the latest version,
  // /owner/slug/v/n for one version. Each view is at this address/view.
  address: string;
  // What follows the address for the view asked for, such as "/checks" or
  // "/platform/home", or "" for none or the security view, so another version
  // opens on the same tab.
  tab: string;
  views: View[];
  shown: PageView;
  // The file the shown view is drawn from.
  drawnFrom: FileName;
  // A workflow's implementations, each with the address of its platform view
  // and whether it is the one drawn. None for a version stored before 0.4.
  implementations: { id: string; label: string; href: string; shown: boolean }[];
  // A workflow's platform view when it has no implementations.
  nowhere: boolean;
  // Each file as it was pushed, the AWML its `awml:` field gives, and what
  // converting it, when that is an older AWML, noted to do by hand.
  files: { name: FileName; text: string; awml: string | null; notes: string[] }[];
  // What checking each file found, and the AWML that checked it.
  checks: CheckedFile[];
  // Each ref the workflow's file holds, as the viewer may know what it names.
  refs: ShownRef[];
  // The workflows the viewer may see whose latest version refers to this one.
  referredBy: Referrer[];
  // The parts the drawing marks as linked to other workflows, either way.
  links: PartLink[];
  // The systems the viewer may see whose latest version has this workflow.
  systems: ListedSystem[];
  // The shown file drawn, laid out by the server, or why the server didn't
  // lay it out, or null when it is not a drawing view or the file is
  // invalid, which AWML will not draw.
  drawing: Drawings | Undrawn | null;
  // How many errors the drawn file has alone (AWML 0.9, #100): the lines that
  // break a rule, such as untrusted text reaching an outside action nothing
  // stops, which the drawing draws red (#83). Its refs' errors aren't counted.
  drawnErrors: number;
  // Where it can run (#1), worked out only on its own tab, and null on any
  // other.
  fit: FitTab | null;
  summary: Summary;
  versions: ListedVersion[];
};

// One group of platforms on the "Where it can run" tab: the viewer's own,
// an organisation's or the public ones, closest first, and for the public
// ones, the reasons every one of them shares. Its key is unique where its
// name, from an organisation's, may not be.
export type FitGroup = { key: string; name: string; public: boolean; platforms: JudgedPlatform[]; shared: string[] };

export type FitTab =
  // Why the version can't be fitted: its file is invalid, or it was stored
  // before 0.4 with no security view.
  | { unfittable: "invalid" | "no security view" }
  | {
      fits: number;
      seen: number;
      // How many public platforms were judged, the newest, when there are
      // more than that; null when every one was.
      newest: number | null;
      gaps: string[];
      groups: FitGroup[];
      placements: Placement[];
      // Where someone signed out signs in to check their own platforms too.
      signIn: string | null;
    };

const TAB: Record<PageView, string> = {
  security: "Who may see each part",
  platform: "Where each part runs",
  fit: "Where it can run",
  yaml: "YAML",
  checks: "Checks",
};

// Markdown as HTML, with any raw HTML in it shown as text, not run.
const markdown = new MarkdownIt("default", { html: false });

export function VersionView(p: VersionViewProps) {
  const base = `/${p.owner}/${p.slug}`;
  const latest = p.versions[0]?.number ?? p.number;
  const tabs: PageView[] = [...p.views, "fit", "yaml", "checks"];
  const fitting = p.fit && "fits" in p.fit ? p.fit.fits : 0;
  // Moving between the tabs is a client navigation that keeps the scroll
  // position, so only the new tab is fetched and React Flow stays loaded.
  const tablist = (
    <div role="tablist" aria-label="View" className="tabs">
      {tabs.map((view) => (
        <Link key={view} role="tab" href={`${p.address}/${view}`} aria-selected={view === p.shown} scroll={false}>
          {TAB[view]}
          {view === "fit" && fitting > 0 && <span className="tab-count">{fitting}</span>}
          {view === "checks" && <ChecksMark files={p.checks} />}
        </Link>
      ))}
    </div>
  );
  // Only the views that draw have the drawing that the Info panel floats over (#135).
  const drawn = p.shown === "security" || p.shown === "platform";
  return (
    <article className="wf-full">
      <PageBar
        owner={
          <>
            <Link href={`/${p.owner}`}>{p.owner}</Link> /
          </>
        }
        title={p.title}
        checks={p.checks}
        meta={
          <>
            {p.visibility === "public" ? "Public" : "Private"} ·{" "}
            <Versions
              versions={p.versions}
              number={p.number}
              href={(n) => `${n === latest ? base : `${base}/v/${n}`}${p.tab}`}
              compare={(n) => `${base}/compare/${n - 1}...${n}`}
            />
          </>
        }
        tabs={tablist}
        info={drawn}
      >
        {/* What changed since the version before (#141), beside Info. */}
        {p.number > 1 && (
          <Link className="button outline wf-bar-compare" href={`${base}/compare/${p.number - 1}...${p.number}`}>
            Show changes
          </Link>
        )}
        <PanelButton name="change" className="button wf-bar-change">
          Change
        </PanelButton>
        {p.fork &&
          ("owners" in p.fork ? (
            <ForkForm action={fork} from={`${p.owner}/${p.slug}`} version={p.number} slug={p.slug} owners={p.fork.owners} />
          ) : (
            <a className="button outline fork-link" href={p.fork.signIn}>
              Fork
            </a>
          ))}
      </PageBar>
      <HashPanel name="change" heading="Change it">
        <section className="change">
          <p>
            Every change is checked, then saved as version {latest + 1}. Version {latest} stays as it is.
          </p>
          <section className="own-ai">
            <h3>Ask your own AI</h3>
            <p>
              Connect Claude or ChatGPT to the registry and tell it what to change. It runs on your account, not ours.
            </p>
            <pre>{mcpUrl()}</pre>
          </section>
          <section>
            <h3>Push from your machine</h3>
            <pre>
              awml push {p.owner}/{p.slug} workflow.yaml
              {p.visibility === "private" ? " --private" : ""}
            </pre>
          </section>
        </section>
      </HashPanel>

      {p.shown === "fit" && p.fit ? (
        <div className="wf-body">
          <main>
            <WhereItCanRun fit={p.fit} title={p.title} checks={`${p.address}/checks`} />
          </main>
          <aside>
            <section className="change">
              <div>
                <h2>Add your own machine</h2>
                <p>
                  Describe where your team runs work: how long it may be off, whose agents run there, which models it
                  can call and which systems it holds. It stays private to you, or to the organisation you add it for.
                </p>
              </div>
              <section className="own-ai">
                <h3>Ask your own AI</h3>
                <p>Connect it to the registry and ask it to describe the machine and add it for you or your organisation.</p>
                <pre>{mcpUrl()}</pre>
              </section>
            </section>
            {"placements" in p.fit && p.fit.placements.length > 0 && <Placed placements={p.fit.placements} />}
          </aside>
        </div>
      ) : p.shown === "checks" ? (
        <div className="full">
          <Checks title={p.title} files={p.checks} refs={p.refs} />
        </div>
      ) : p.shown === "yaml" ? (
        <div className="full yaml">
          <div className="files" role="tabpanel" aria-label={`${p.title}, yaml`}>
            {p.files.map((f) => (
              <section key={f.name}>
                <div className="yaml-head">
                  <h2>{f.name}.yaml</h2>
                  <div className="file-actions">
                    <CopyButton target={`${f.name}-yaml`} />
                    <a href={`${base}/v/${p.number}/${f.name}.yaml`} className="button outline" download>
                      Download
                    </a>
                  </div>
                </div>
                <ConvertedNote name={`${f.name}.yaml`} awml={f.awml}>
                  The registry draws, checks and fits it converted to AWML {CURRENT_AWML}.
                </ConvertedNote>
                <ConvertNotes notes={f.notes} />
                <pre id={`${f.name}-yaml`}>{f.text}</pre>
              </section>
            ))}
          </div>
        </div>
      ) : (
        <div className="wf-stage-wrap">
          {p.shown === "platform" && <Implementations implementations={p.implementations} />}
          <figure className="figure wf-stage" role="tabpanel" aria-label={`${p.title}, ${TAB[p.shown].toLowerCase()}`}>
            {p.nowhere ? (
              <p className="cannot-draw">This workflow doesn&apos;t say where it runs yet.</p>
            ) : p.drawing && "undrawn" in p.drawing ? (
              <p className="cannot-draw">{undrawnText(p.drawing, "workflow")}</p>
            ) : p.drawing ? (
              <>
                {p.drawnErrors > 0 && (
                  <p className="drawn-errors">
                    {p.drawnFrom}.yaml has {count(p.drawnErrors, "error", "errors")}, drawn in red.{" "}
                    <a href={`${p.address}/checks`}>See Checks.</a>
                  </p>
                )}
                <Drawing drawings={p.drawing} links={p.links} />
              </>
            ) : (
              <CannotDraw file={p.checks.find((f) => f.name === p.drawnFrom)!} checks={`${p.address}/checks`} />
            )}
            <HashPanel name="info" heading="About this workflow">
              <About {...p} />
            </HashPanel>
          </figure>
        </div>
      )}
    </article>
  );
}

// What the Info panel holds (#135), what the side panel beside the drawing
// held: where it was forked from, its description, who decides, its outside
// actions, what leaves its scope, everything in it, then the systems it is in,
// the workflows that refer to it and its forks.
function About(p: VersionViewProps) {
  const s = p.summary;
  const { publishingLabels } = names(s);
  return (
    <>
      {p.forked && (
        <p className="forked-from">
          {p.forkedFrom ? (
            <>
              Forked from{" "}
              <Link href={`/${p.forkedFrom.owner}/${p.forkedFrom.slug}/v/${p.forkedFrom.number}`}>
                {`${p.forkedFrom.owner}/${p.forkedFrom.slug}`}
              </Link>
              {`, version ${p.forkedFrom.number}`}
            </>
          ) : (
            "Forked from another workflow"
          )}
        </p>
      )}
      {p.description && <div className="sys-description" dangerouslySetInnerHTML={{ __html: markdown.render(p.description) }} />}

      <section className="side">
        <h2>Who decides</h2>
        <Deciders summary={s} />
      </section>

      <section className="side">
        <h2>Outside actions</h2>
        <dl className="tiers">
          <div>
            <dt>Allow</dt>
            <dd>{s.outsideActions.allow}</dd>
          </div>
          <div>
            <dt>Ask</dt>
            <dd>{s.outsideActions.ask}</dd>
          </div>
          <div>
            <dt>Block</dt>
            <dd>{s.outsideActions.block}</dd>
          </div>
        </dl>
      </section>

      {publishingLabels.length > 0 && (
        <section className="side">
          <h2>Leaves its scope</h2>
          <ul className="leaves">
            {publishingLabels.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="side">
        <h2>Everything in it</h2>
        <dl className="counts">
          {(
            [
              ["Triggers", s.triggers],
              ["Reviews", s.reviews],
              ["Notes", s.contexts],
              ["Connectors", s.connectors],
              ["Surfaces", s.surfaces],
              ["Scopes", s.scopes],
            ] as const
          ).map(([label, n]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{n}</dd>
            </div>
          ))}
        </dl>
      </section>

      {p.systems.length > 0 && (
        <section className="side">
          <h2>
            Systems <span className="tab-count">{p.systems.length}</span>
          </h2>
          <ul className="forks">
            {p.systems.map((s) => (
              <li key={`${s.owner}/${s.slug}`}>
                In <Link href={`/${s.owner}/systems/${s.slug}`}>{s.title}</Link>
                <span className="note">
                  {` · ${s.owner}/systems/${s.slug}`}
                  {s.visibility === "private" ? " · private" : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {p.referredBy.length > 0 && (
        <section className="side">
          <h2>
            Referred to by <span className="tab-count">{p.referredBy.length}</span>
          </h2>
          <ul className="forks">
            {p.referredBy.map((r) => (
              <li key={`${r.owner}/${r.slug}`}>
                <Link href={`/${r.owner}/${r.slug}`}>{`${r.owner}/${r.slug}`}</Link>
                <span className="note">
                  {` · ${r.parts.join(", ")}`}
                  {r.visibility === "private" ? " · private" : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {p.forks.total > 0 && (
        <section className="side">
          <h2>
            Forks <span className="tab-count">{p.forks.total}</span>
          </h2>
          <ul className="forks">
            {p.forks.forks.map((f) => (
              <li key={`${f.owner}/${f.slug}`}>
                <Link href={`/${f.owner}/${f.slug}`}>{`${f.owner}/${f.slug}`}</Link>
                <span className="note">
                  {` · from version ${f.number}`}
                  {f.visibility === "private" ? " · private" : ""}
                </span>
              </li>
            ))}
          </ul>
          {p.forks.total > p.forks.forks.length && <p className="after">The newest {p.forks.forks.length} are shown.</p>}
        </section>
      )}
    </>
  );
}

// Which implementation the platform view draws: a choice when there is more
// than one, moving between them as between the tabs, or the name of the only
// one.
function Implementations({ implementations }: { implementations: VersionViewProps["implementations"] }) {
  if (implementations.length === 0) return null;
  if (implementations.length === 1) return <p className="implementations">{implementations[0].label}</p>;
  return (
    <nav className="implementations" aria-label="Implementation">
      {implementations.map((i) => (
        <Link key={i.id} href={i.href} className="implementation" aria-current={i.shown ? "page" : undefined} scroll={false}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

// In place of a drawing of a file that has mistakes that make it invalid,
// which AWML will not draw: how many, and each in the words of its check, so
// its author can redraw it, such as a version stored in an older AWML that a
// newer one finds invalid (#102).
function CannotDraw({ file, checks }: { file: CheckedFile; checks: string }) {
  const messages = mistakeMessages(file);
  return (
    <>
      <p className="cannot-draw">
        {file.name}.yaml has {count(mistakesIn([file]), "mistake", "mistakes")}, so it cannot be drawn.{" "}
        <a href={checks}>See Checks.</a>
      </p>
      {messages.length > 0 && (
        <ul className="check-mistakes">
          {messages.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
    </>
  );
}

// A bar split by who decides the steps, AI, code or a person, and a line on people.
function Deciders({ summary }: { summary: Summary }) {
  const { ai, code, person } = summary.steps;
  if (stepCount(summary) === 0) return <p className="after">This workflow has no steps.</p>;
  return (
    <>
      <div className="deciders">
        {ai > 0 && (
          <div className="ai" style={{ flex: `${ai} 1 0` }}>
            {ai} AI
          </div>
        )}
        {code > 0 && (
          <div className="code" style={{ flex: `${code} 1 0` }}>
            {code} code
          </div>
        )}
        {person > 0 && (
          <div className="person" style={{ flex: `${person} 1 0` }}>
            {person} person
          </div>
        )}
      </div>
      <p className="after">
        {person === 0
          ? "No step is decided by a person."
          : person === 1
            ? "1 step is decided by a person."
            : `${person} steps are decided by a person.`}
      </p>
    </>
  );
}
