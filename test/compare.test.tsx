// Show changes (#141): what changed between two versions of a workflow, as
// the engine's `diff` works it out, on its own page, through the API and from
// the MCP tool `compare`.
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ComparePage from "@/app/[owner]/[slug]/compare/[range]/page";
import VersionPage from "@/app/[owner]/[slug]/v/[n]/page";
import WorkflowPage from "@/app/[owner]/[slug]/page";
import { getDb } from "@/db/client";
import { drawing } from "@/db/schema";
import { engine } from "@/engine";
import { changesOnlyGraph, countsOf, rangeOf } from "@/server/compare";
import { graphOf } from "@/components/flow/graph";
import { layOutGraph } from "@/server/drawing";
import { markDrawing, wordsOf } from "@/components/flow/changes";
import { NODE_TYPES, nodesOf } from "@/components/flow/FlowCanvas";
import { atServer } from "@/components/flow/physics";
import { ReactFlow } from "@xyflow/react";
import { diffRows } from "@/components/FileDiff";
import { comparisonIn, SiteMenu } from "@/components/SiteMenu";
import { BASE, example, person, request, settle, storeVersion, type Who } from "./helpers";
import { call } from "./mcp-client";
import { renderPage } from "./pages";

const at = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => at.path,
}));

// Version 1, then version 2: one part added with a line in, one part
// relabelled, and one part removed with its line.
const first = example("compare/newsletter-1.yaml");
const second = example("compare/newsletter-2.yaml");
// The second version with two parts swapped in the file, which moves them in
// the layout and changes nothing else.
const moved = second.replace(
  `  - { id: editor, kind: review, label: "The editor's yes", in: club }\n  - { id: send, kind: outside, label: "Email the members: Ask", in: club }\n`,
  `  - { id: send, kind: outside, label: "Email the members: Ask", in: club }\n  - { id: editor, kind: review, label: "The editor's yes", in: club }\n`,
);
// The second version with a red line: the draft sent without the editor's yes.
const red = `${second}  - { from: draft, to: send, kind: data, label: "sent without the editor's yes" }\n`;

async function push(owner: string, slug: string, as: Who, workflow: string, visibility: "public" | "private" = "public") {
  const res = await request("POST", `/api/v1/${owner}/${slug}/versions`, { as, json: { workflow, visibility } });
  expect(res.status, await res.clone().text()).toBe(201);
}

// ana's newsletter at versions 1 and 2, and with more given, more.
async function newsletter(...more: string[]) {
  const ana = await person("ana");
  for (const file of [first, second, ...more]) await push(ana.username, "news", { token: ana.token }, file);
  return ana;
}

const page = (owner: string, range: string, as?: Who) => renderPage(ComparePage, { owner, slug: "news", range }, { as });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
// What the element whose class is `cls` holds, its own nested elements of the
// same tag included.
const section = (html: string, cls: string) => {
  const start = html.search(new RegExp(`<\\w+ class="${cls}"`));
  if (start < 0) return "";
  const tag = /^<(\w+)/.exec(html.slice(start))![1];
  const open = html.indexOf(">", start) + 1;
  const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
  tags.lastIndex = open;
  for (let depth = 1, m; (m = tags.exec(html)); ) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open, m.index);
  }
  return "";
};
const ids = (list: { id: string }[]) => list.map((x) => x.id);

describe("comparing two versions through the API (#141)", () => {
  it("gives the engine's diff with from, to and the page's url: one part added, one relabelled, one removed, and their lines", async () => {
    const ana = await newsletter();
    const res = await request("GET", `/api/v1/${ana.username}/news/compare/1...2`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.from).toBe(1);
    expect(body.to).toBe(2);
    expect(body.url).toBe(`${BASE}/${ana.username}/news/compare/1...2`);
    expect(ids(body.parts.added)).toEqual(["dates"]);
    expect(body.parts.changed).toEqual([{ id: "draft", fields: [{ field: "label", from: "Draft the newsletter", to: "Draft the month's newsletter" }] }]);
    expect(ids(body.parts.removed)).toEqual(["archive"]);
    expect(body.lines.added).toEqual([{ from: "draft", to: "dates", kind: "start", points: "to" }]);
    expect(body.lines.removed).toEqual([{ from: "draft", to: "archive", kind: "start", points: "to" }]);
    expect(body.lines.changed).toEqual([]);
    expect(body.scopes).toEqual({ added: [], removed: [], changed: [] });
    expect(body.notes).toEqual({ added: [], removed: [], changed: [] });
    expect(body.errors).toEqual({ new: [], fixed: [] });
    expect(body.file).toContain(`-  - { id: archive, kind: code, label: "Copy the draft to the archive", in: club }`);
  });

  it("gives the same as the engine does for the two files", async () => {
    const ana = await newsletter();
    const body = await (await request("GET", `/api/v1/${ana.username}/news/compare/1...2`)).json();
    const { from: _, to: __, url: ___, ...diff } = body;
    expect(diff).toEqual(await engine.diff(first, second));
  });

  it("reports nothing for parts that only moved in the layout", async () => {
    const ana = await newsletter(moved);
    const body = await (await request("GET", `/api/v1/${ana.username}/news/compare/2...3`)).json();
    for (const kind of ["parts", "scopes", "notes", "lines"]) expect(body[kind], kind).toEqual({ added: [], removed: [], changed: [] });
    expect(body.errors).toEqual({ new: [], fixed: [] });
  });

  it("reports the whole change between two versions apart, 1...3", async () => {
    const ana = await newsletter(red);
    const body = await (await request("GET", `/api/v1/${ana.username}/news/compare/1...3`)).json();
    expect(body).toMatchObject({ from: 1, to: 3 });
    expect(ids(body.parts.added)).toEqual(["dates"]);
    expect(ids(body.parts.removed)).toEqual(["archive"]);
    expect(body.lines.added.map((l: { to: string }) => l.to)).toEqual(["dates", "send"]);
    expect(body.errors.new).toHaveLength(1);
  });

  it("gives a new red line as a new error, and one that went away as fixed", async () => {
    const ana = await newsletter(red, second);
    const added = await (await request("GET", `/api/v1/${ana.username}/news/compare/2...3`)).json();
    expect(added.errors.new).toEqual([expect.objectContaining({ from: "draft", to: "send", label: "sent without the editor's yes" })]);
    expect(added.errors.fixed).toEqual([]);
    const gone = await (await request("GET", `/api/v1/${ana.username}/news/compare/3...4`)).json();
    expect(gone.errors.new).toEqual([]);
    expect(gone.errors.fixed).toEqual([expect.objectContaining({ from: "draft", to: "send" })]);
  });

  it("refuses with a 400 a base after the head, the same version twice, a version that doesn't exist and an address that is no range", async () => {
    const ana = await newsletter();
    for (const range of ["2...1", "2...2", "1...9", "0...1", "1..2", "1...2x", "latest...2"]) {
      const res = await request("GET", `/api/v1/${ana.username}/news/compare/${range}`);
      expect(res.status, range).toBe(400);
      expect((await res.json()).errors[0], range).toMatch(/version/);
    }
  });

  it("is a 404 for a workflow that doesn't exist, whatever the range", async () => {
    const ana = await newsletter();
    expect((await request("GET", `/api/v1/${ana.username}/nothing-here/compare/1...2`)).status).toBe(404);
    expect((await request("GET", `/api/v1/${ana.username}/nothing-here/compare/2...1`)).status).toBe(404);
  });

  it("compares a version stored before 0.4 whose platform view doesn't join its security view through the security view alone, as its page draws it", async () => {
    const ana = await person("ana");
    const security = example("legacy/dinners-security.yaml");
    await storeVersion(ana.username, "news", ana, { security, platform: example("legacy/bin-day-platform.yaml") });
    await push(ana.username, "news", { token: ana.token }, example("dinners.yaml"));
    const res = await request("GET", `/api/v1/${ana.username}/news/compare/1...2`);
    expect(res.status, await res.clone().text()).toBe(200);
    const alone = await engine.convert([security]);
    const { from: _, to: __, url: ___, ...diff } = await res.json();
    expect(diff).toEqual(await engine.diff((alone as { file: string }).file, example("dinners.yaml")));
  });

  it("compares a version stored before AWML 0.11 through its file converted to 0.11", async () => {
    const ana = await person("ana");
    await storeVersion(ana.username, "news", ana, { workflow: example("older/dinners-08.yaml") });
    await push(ana.username, "news", { token: ana.token }, example("dinners.yaml"));
    const res = await request("GET", `/api/v1/${ana.username}/news/compare/1...2`);
    expect(res.status).toBe(200);
    const body = await res.json();
    const converted = await engine.convert([example("older/dinners-08.yaml")]);
    expect("file" in converted).toBe(true);
    const { from: _, to: __, url: ___, ...diff } = body;
    expect(diff).toEqual(await engine.diff((converted as { file: string }).file, example("dinners.yaml")));
    expect(body.file).not.toContain('-awml: "0.8"');
  });
});

describe("the MCP tool compare (#141)", () => {
  it("gives the same answer as the API, its url the page", async () => {
    const ana = await newsletter();
    const api = await (await request("GET", `/api/v1/${ana.username}/news/compare/1...2`)).json();
    const tool = await call("compare", { owner: ana.username, slug: "news", from: 1, to: 2 }, ana.token);
    expect(tool.isError).toBe(false);
    expect(tool.data).toEqual(api);
    expect(tool.text).toContain(`${BASE}/${ana.username}/news/compare/1...2`);
    expect(tool.text).toMatch(/1 part added/);
  });

  it("compares with the version before `to` when no `from` is given", async () => {
    const ana = await newsletter(red);
    const tool = await call("compare", { owner: ana.username, slug: "news", to: 3 }, ana.token);
    expect(tool.data).toMatchObject({ from: 2, to: 3, url: `${BASE}/${ana.username}/news/compare/2...3` });
  });

  it("refuses a base after the head, the same version twice and a version that doesn't exist, and is Not found for a missing workflow", async () => {
    const ana = await newsletter();
    for (const [from, to] of [
      [2, 1],
      [2, 2],
      [1, 9],
    ]) {
      const tool = await call("compare", { owner: ana.username, slug: "news", from, to }, ana.token);
      expect(tool.isError, `${from}...${to}`).toBe(true);
      expect(tool.text).toMatch(/version/);
    }
    const missing = await call("compare", { owner: ana.username, slug: "nothing-here", from: 1, to: 2 }, ana.token);
    expect(missing).toMatchObject({ isError: true, text: "Not found." });
    expect((await call("compare", { owner: ana.username, slug: "news", to: 1 }, ana.token)).isError).toBe(true);
  });
});

describe("the compare page (#141)", () => {
  it("has the workflow's bar with Open version n in place of Info, Change and Fork, and a compare bar in place of the tabs", async () => {
    const ana = await newsletter();
    const { status, html } = await page(ana.username, "1...2");
    expect(status).toBe(200);
    const bar = html.match(/<header class="wf-bar[^"]*">([\s\S]*?)<\/header>/)![1];
    expect(text(bar)).toContain("The club's newsletter");
    expect(bar).toContain(`href="/${ana.username}/news/v/2"`);
    expect(text(bar)).toContain("Open version 2");
    expect(bar).not.toMatch(/info-button|change-button|Fork|role="tablist"/);
    const comparing = section(html, "compare-bar");
    expect(text(comparing)).toMatch(/^Comparing /);
    expect([...comparing.matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>/g)].map((m) => text(m[1]))).toEqual(["version 1 v1", "version 2 v2"]);
    expect(text(comparing)).toMatch(new RegExp(`\\.\\.\\. .*version 2 pushed by ${ana.username} Today \\d{1,2}:\\d{2}(am|pm)$`));
  });

  it("lets either version be picked, each pick going to its new address, base always before head", async () => {
    const ana = await newsletter(red);
    const { html } = await page(ana.username, "2...3");
    const base = section(html, "compare-pick compare-base");
    const head = section(html, "compare-pick compare-head");
    expect([...base.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual([`/${ana.username}/news/compare/1...3`]);
    expect([...head.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual([]);
    const { html: wide } = await page(ana.username, "1...2");
    expect([...section(wide, "compare-pick compare-head").matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual([`/${ana.username}/news/compare/1...3`]);
  });

  it("sums the change up in chips, one per count, each jumping to the first such change", async () => {
    const ana = await newsletter();
    const { html } = await page(ana.username, "1...2");
    const chips = section(html, "compare-summary");
    expect(text(chips)).toBe("+ 1 part added +1 part ~ 1 changed ~1 − 1 removed −1 · + 1 line added +1 line − 1 removed −1 No new errors");
    expect(chips).toContain('href="#dates"');
    expect(chips).toContain('href="#draft"');
    expect(chips).toContain('href="#removed"');
  });

  it("has no chip for a count of none, and counts a new error", async () => {
    const ana = await newsletter(red);
    const { html } = await page(ana.username, "2...3");
    const chips = section(html, "compare-summary");
    expect(text(chips)).toBe("+ 1 line added +1 line 1 new error");
    expect(chips).toMatch(/<a class="compare-chip error" href="#send">/);
  });

  it("counts only parts as added or changed, as the drawing marks only parts, so a scope renamed has no chip", async () => {
    const renamed = second.replace('label: "club: the committee"', 'label: "club: the new committee"');
    const diff = await engine.diff(second, renamed);
    expect(diff.scopes.changed).toHaveLength(1);
    expect(countsOf(diff)).toMatchObject({ added: 0, changed: 0 });
    const ana = await newsletter(renamed);
    const { html } = await page(ana.username, "2...3");
    expect(text(section(html, "compare-summary"))).toBe("No new errors");
  });

  it("names a line whose label alone changed as a line, jumping to it, and no part as changed", async () => {
    const relabelled = second.replace("label: the draft }", "label: the month's draft }");
    const diff = await engine.diff(second, relabelled);
    expect(countsOf(diff)).toMatchObject({ changed: 0, linesChanged: 1 });
    const ana = await newsletter(relabelled);
    const chips = section((await page(ana.username, "2...3")).html, "compare-summary");
    expect(text(chips)).toBe("~ 1 line changed ~1 line No new errors");
    expect(chips).toContain('href="#ask"');
  });

  it("names a note removed as a note, not a part", async () => {
    const noted = second
      .replace("lines:\n", `  - { id: why, kind: comment, label: "The editor reads every issue", in: club }\nlines:\n`)
      .concat("  - { from: editor, to: why, kind: tie }\n");
    const diff = await engine.diff(noted, second);
    expect(countsOf(diff)).toMatchObject({ removed: 0, notesRemoved: 1 });
    const ana = await newsletter(noted, second);
    const chips = section((await page(ana.username, "3...4")).html, "compare-summary");
    expect(text(chips)).toBe("− 1 note removed −1 note No new errors");
    const said = await call("compare", { owner: ana.username, slug: "news", from: 3, to: 4 }, ana.token);
    expect(JSON.stringify(said)).toContain("0 parts added, 0 changed, 0 removed; 0 lines added, 0 changed, 0 removed; 1 note removed;");
  });

  it("says an error that went away was fixed", async () => {
    const ana = await newsletter(red, second);
    const { html } = await page(ana.username, "3...4");
    expect(text(section(html, "compare-summary"))).toBe("− 1 line removed −1 line No new errors 1 error fixed");
  });

  it("draws the newer version with its added part ringed and tagged + New, its changed part ~ Changed, and the rest faded", async () => {
    const ana = await newsletter();
    const { html } = await page(ana.username, "1...2");
    expect(html).toMatch(/data-part="dates"[^>]*>(?:(?!data-part=)[\s\S])*flow-change added(?:(?!data-part=)[\s\S])*\+ New/);
    expect(html).toMatch(/data-part="draft"[^>]*>(?:(?!data-part=)[\s\S])*flow-change changed(?:(?!data-part=)[\s\S])*~ Changed/);
    expect(html).toMatch(/data-part="notes"[^>]*>(?:(?!data-part=)[\s\S])*flow-part[^"]*fade-back/);
    expect(html).not.toMatch(/data-part="archive"/);
  });

  it("lists each removed part with what it was joined to, and the removed lines between parts still there", async () => {
    const ana = await newsletter(red, second);
    const { html } = await page(ana.username, "1...2");
    const removed = section(html, "compare-removed");
    expect(html).toContain('id="removed"');
    expect(text(removed)).toContain("Code step Copy the draft to the archive Was started by Draft the newsletter. The line went with it.");
    const { html: later } = await page(ana.username, "3...4");
    expect(text(section(later, "compare-removed"))).toContain("Draft the month's newsletter → Email the members");
  });

  it("shows the file's diff, numbered on both sides, added lines marked + and removed lines −", async () => {
    const ana = await newsletter();
    const { html } = await page(ana.username, "1...2");
    const file = section(html, "compare-file");
    expect(text(file)).toContain(`− 12 - { id: archive, kind: code, label: "Copy the draft to the archive", in: club }`);
    expect(text(file)).toContain(`+ 15 - { id: dates, kind: code, label: "Check the dates in the draft", in: club }`);
    expect(file).toContain("diff-row add");
    expect(file).toContain("diff-row del");
  });

  it("says when it compares a version stored before 0.11 through its converted file", async () => {
    const ana = await person("ana");
    await storeVersion(ana.username, "news", ana, { workflow: example("older/dinners-08.yaml") });
    await push(ana.username, "news", { token: ana.token }, example("dinners.yaml"));
    const { status, html } = await page(ana.username, "1...2");
    expect(status).toBe(200);
    expect(text(html)).toContain("Version 1 is stored in AWML 0.8, so the files compared are both converted to AWML 0.11.");
  });

  it("says why it can't compare a newer version stored before 0.4 with only a platform file, which has no security view, rather than a 404", async () => {
    const ana = await person("ana");
    const platform = example("legacy/dinners-platform.yaml");
    const summary = JSON.parse(example("legacy/dinners-platform.summary.json"));
    await storeVersion(ana.username, "news", ana, { platform }, { summary });
    await storeVersion(ana.username, "news", ana, { platform: platform.replace(/title: .*/, "title: Dinners, again") }, { summary });
    const { status, html } = await page(ana.username, "1...2");
    expect(status).toBe(200);
    expect(text(html)).toContain("Version 1 can't be read as AWML 0.11");
  });

  it("is a 404 for a base after the head, the same version twice, a version that doesn't exist and a missing workflow", async () => {
    const ana = await newsletter();
    for (const range of ["2...1", "2...2", "1...9", "1..2"]) expect((await page(ana.username, range)).status, range).toBe(404);
    expect((await renderPage(ComparePage, { owner: ana.username, slug: "nothing-here", range: "1...2" })).status).toBe(404);
  });

  it("lays its Changes only drawing out once and stores it, as Flow only is, and stores nothing else", async () => {
    // Graphs no other test draws, so no layout is kept in memory from one before.
    const ana = await person("ana");
    for (const file of [first, second]) await push(ana.username, "news", { token: ana.token }, file.replace("Committee notes", "The notes stored once"));
    await settle();
    const db = await getDb();
    const stored = async () => (await db.select({ graph: drawing.graph }).from(drawing)).length;
    const pushed = await stored();
    expect(pushed).toBe(2);
    const shown = await page(ana.username, "1...2");
    expect(shown.html).toContain("Changes only");
    expect(await stored()).toBe(pushed + 1);
    expect((await page(ana.username, "1...2")).html).toBe(shown.html);
    expect(await stored()).toBe(pushed + 1);
  });
});

describe("Show changes (#141)", () => {
  it("is a button on every version's page but version 1, beside Info, opening compare/{n−1}...{n}", async () => {
    const ana = await newsletter(red);
    const button = (html: string) => html.match(/<a[^>]*class="button outline wf-bar-compare"[^>]*>/)?.[0];
    const two = await renderPage(VersionPage, { owner: ana.username, slug: "news", n: "2" });
    expect(button(two.html)).toContain(`href="/${ana.username}/news/compare/1...2"`);
    const latest = await renderPage(WorkflowPage, { owner: ana.username, slug: "news" });
    expect(button(latest.html)).toContain(`href="/${ana.username}/news/compare/2...3"`);
    expect(latest.html.indexOf("wf-bar-info")).toBeLessThan(latest.html.indexOf("wf-bar-compare"));
    const one = await renderPage(VersionPage, { owner: ana.username, slug: "news", n: "1" });
    expect(button(one.html)).toBeUndefined();
  });

  it("is a link on each row of the versions list but version 1", async () => {
    const ana = await newsletter(red);
    const { html } = await renderPage(WorkflowPage, { owner: ana.username, slug: "news" });
    const list = html.match(/<ol class="versions">([\s\S]*?)<\/ol>/)![1];
    const links = [...list.matchAll(/<a [^>]*href="([^"]+)"[^>]*>Show changes<\/a>/g)].map((m) => m[1]);
    expect(links).toEqual([`/${ana.username}/news/compare/2...3`, `/${ana.username}/news/compare/1...2`]);
  });
});

describe("the compare address", () => {
  it("is two version numbers joined by three dots, base before head", () => {
    expect(rangeOf("6...7")).toEqual({ from: 6, to: 7 });
    expect(rangeOf("3...7")).toEqual({ from: 3, to: 7 });
    for (const bad of ["7...6", "7...7", "6..7", "6....7", "06...7", "0...7", "a...b", "6...", "...7", "6...7/x"]) expect(rangeOf(bad), bad).toBeNull();
  });
});

describe("the drawing's marks (#141)", () => {
  const diffOf = () => engine.diff(first, second);

  it("rings the added part and the changed one, with what changed, and fades the rest in the full drawing", async () => {
    const g = await engine.graph(second);
    const drawn = markDrawing(await layOutGraph(graphOf(g)), await diffOf(), "full");
    const part = (id: string) => drawn.parts.find((p) => p.id === id)!;
    expect(part("dates").change).toBe("added");
    expect(part("draft").change).toBe("changed");
    // The words added to each field are worked out once here, not each time the part is drawn.
    expect(part("draft").was).toEqual([
      {
        field: "label",
        from: "Draft the newsletter",
        to: "Draft the month's newsletter",
        runs: [
          { text: "Draft the ", added: false },
          { text: "month's ", added: true },
          { text: "newsletter", added: false },
        ],
      },
    ]);
    expect(part("notes").change).toBeUndefined();
    expect(part("notes").fade).toBe("back");
    expect(part("dates").fade).toBeUndefined();
    const line = (from: string, to: string) => drawn.lines.find((l) => l.from === from && l.to === to)!;
    expect(line("draft", "dates").change).toBe("added");
    expect(line("draft", "dates").fade).toBeUndefined();
    expect(line("month", "draft").fade).toBe("back");
  });

  it("marks only the drawn line that is new where another is drawn apart between the same two parts, and counts drawn lines", async () => {
    const labelled = `${second}  - { from: notes, to: dates, kind: data, label: "the dates" }\n`;
    const both = `${labelled}  - { from: notes, to: dates, kind: data }\n`;
    const diff = await engine.diff(labelled, both);
    const [older, newer] = await Promise.all([labelled, both].map(async (f) => graphOf(await engine.graph(f))));
    const drawn = markDrawing(await layOutGraph(newer), diff, "full");
    const between = drawn.lines.filter((l) => l.from === "notes" && l.to === "dates");
    expect(between).toHaveLength(2);
    expect(between.find((l) => l.label)?.change).toBeUndefined();
    expect(between.find((l) => !l.label)?.change).toBe("added");
    expect(countsOf(diff, { older, newer })).toMatchObject({ linesAdded: 1, linesChanged: 0, linesRemoved: 0 });
  });

  it("marks and counts a condition added to a line drawn as one with another, \"[yes + urgent]\"", async () => {
    const urgent = `${second}  - { from: editor, to: send, kind: data, label: "[urgent]" }\n`;
    const diff = await engine.diff(second, urgent);
    expect(diff.lines.added).toHaveLength(1);
    const [older, newer] = await Promise.all([second, urgent].map(async (f) => graphOf(await engine.graph(f))));
    const between = newer.lines.filter((l) => l.from === "editor" && l.to === "send");
    expect(between.map((l) => l.label)).toEqual(["[yes + urgent]"]);
    const drawn = markDrawing(await layOutGraph(newer), diff, "full");
    expect(drawn.lines.find((l) => l.from === "editor" && l.to === "send")?.change).toBe("added");
    expect(countsOf(diff, { older, newer })).toMatchObject({ linesAdded: 1 });
  });

  it("marks a new line whose label is wrapped mid-word, a word too long for one line", async () => {
    const hooked = `${second}  - { from: notes, to: dates, kind: data, label: "https://hooks.example.com/newsletter-ready" }\n`;
    const diff = await engine.diff(second, hooked);
    const drawn = markDrawing(await layOutGraph(graphOf(await engine.graph(hooked))), diff, "full");
    const line = drawn.lines.find((l) => l.from === "notes" && l.to === "dates");
    expect(line?.label?.lines.length).toBeGreaterThan(1);
    expect(line?.change).toBe("added");
  });

  it("keeps a new red line red and marks it new", async () => {
    const diff = await engine.diff(second, red);
    const drawn = markDrawing(await layOutGraph(graphOf(await engine.graph(red))), diff, "full");
    const line = drawn.lines.find((l) => l.from === "draft" && l.to === "send")!;
    expect(line.broken).toBe(true);
    expect(line.newError).toBe(true);
    expect(line.fade).toBeUndefined();
  });

  it("draws the tags and rings as text the page escapes", async () => {
    const drawn = markDrawing(await layOutGraph(graphOf(await engine.graph(second))), await diffOf(), "full");
    const { StaticDrawing } = await import("@/components/flow/StaticDrawing");
    const html = renderToStaticMarkup(<StaticDrawing drawing={drawn} id="t" />);
    expect(html).toContain("+ New");
    expect(html).toContain("~ Changed");
    expect(html).toContain("<title>Label: Draft the newsletter → Draft the month&#x27;s newsletter</title>");
  });

  it("holds in Changes only just the added and changed parts, the parts they join to and the lines between them, the neighbours at half strength", async () => {
    const diff = await diffOf();
    const only = changesOnlyGraph(await engine.graph(second), diff)!;
    const g = graphOf(only);
    expect(g.parts.map((p) => p.id).sort()).toEqual(["ask", "dates", "draft", "month", "notes"]);
    expect(g.lines.map((l) => `${l.from}>${l.to}`).sort()).toEqual(["draft>ask", "draft>dates", "month>draft", "notes>draft"]);
    const drawn = markDrawing(await layOutGraph(g), diff, "changes");
    expect(drawn.parts.find((p) => p.id === "month")!.fade).toBe("half");
    expect(drawn.parts.find((p) => p.id === "dates")!.fade).toBeUndefined();
  });

  it("has no Changes only drawing when nothing was added or changed", async () => {
    expect(changesOnlyGraph(await engine.graph(second), await engine.diff(second, moved))).toBeNull();
  });

  it("is on by default when the full drawing has more than 20 parts", async () => {
    const ana = await person("ana");
    const steps = (n: number, last: string) =>
      [...Array(n).keys()].map((i) => `  - { id: s${i}, kind: code, label: "${i === n - 1 ? last : `Step ${i}`}" }`).join("\n");
    const chain = (n: number) => [...Array(n - 1).keys()].map((i) => `  - { from: s${i}, to: s${i + 1}, kind: start }`).join("\n");
    const file = (n: number, last: string) =>
      `awml: "0.11"\ntitle: A long chain\nparts:\n  - { id: go, kind: trigger, label: "Go" }\n${steps(n, last)}\nlines:\n  - { from: go, to: s0, kind: start }\n${chain(n)}\n`;
    // 20 parts, a trigger and 19 steps, then 21.
    for (const f of [file(19, "The end"), file(19, "The very end"), file(20, "The end")]) await push(ana.username, "news", { token: ana.token }, f);
    const pressed = (html: string) => html.match(/<button[^>]*aria-pressed="(true|false)"[^>]*>Changes only<\/button>/)?.[1];
    expect(pressed((await page(ana.username, "1...2")).html)).toBe("false");
    expect(pressed((await page(ana.username, "2...3")).html)).toBe("true");
  });

  it("still sends the whole drawing, hidden, when it starts on with nothing to draw, so the drawing can start when it is turned off", async () => {
    const ana = await person("ana");
    const steps = (n: number) => [...Array(n).keys()].map((i) => `  - { id: s${i}, kind: code, label: "Step ${i}" }`).join("\n");
    const chain = (n: number) => [...Array(n - 1).keys()].map((i) => `  - { from: s${i}, to: s${i + 1}, kind: start }`).join("\n");
    const file = (n: number) => `awml: "0.11"\ntitle: A long chain\nparts:\n  - { id: go, kind: trigger, label: "Go" }\n${steps(n)}\nlines:\n  - { from: go, to: s0, kind: start }\n${chain(n)}\n`;
    // 25 parts, then the last step removed.
    for (const f of [file(24), file(23)]) await push(ana.username, "news", { token: ana.token }, f);
    const { html } = await page(ana.username, "1...2");
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Changes only<\/button>/);
    expect(html).toContain("No part or line in the drawing was added or changed.");
    expect(html).toMatch(/<svg[^>]*class="flow-static"[^>]*visibility:hidden[^>]*aria-hidden="true"/);
  });
});

describe("a changed part's note card (#141)", () => {
  it("is drawn on the changed part alone, which takes the focus and is named by what changed", async () => {
    const drawn = markDrawing(await layOutGraph(graphOf(await engine.graph(second))), await engine.diff(first, second), "full");
    const { bodies, hulls } = atServer(drawn);
    const nodes = nodesOf(drawn, bodies, hulls, { id: "t", links: new Map(), hrefs: {}, notes: new Map(), onNote: () => {} });
    const html = renderToStaticMarkup(<ReactFlow nodes={nodes} edges={[]} nodeTypes={NODE_TYPES} width={800} height={600} />);
    const cards = [...html.matchAll(/<div class="flow-change-card" role="tooltip">([\s\S]*?)<\/div><\/div>/g)].map((m) => m[1]);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toContain('<span class="flow-change-name">Label</span><del>Draft the newsletter</del>');
    expect(cards[0]).toContain("<span>Draft the </span><ins>month&#x27;s </ins><span>newsletter</span>");
    expect(html).toMatch(/data-id="draft"[^>]*tabindex="0"|tabindex="0"[^>]*data-id="draft"/);
    expect(html).toContain("aria-label=\"Draft the month&#x27;s newsletter. Changed. Label: Draft the newsletter → Draft the month&#x27;s newsletter\"");
  });

  it("strikes the old value through and shades the words added to the new one", () => {
    expect(wordsOf("Draft the newsletter", "Draft the month's newsletter")).toEqual([
      { text: "Draft the ", added: false },
      { text: "month's ", added: true },
      { text: "newsletter", added: false },
    ]);
  });
});

describe("the file's diff (#141)", () => {
  const unified = [
    "--- workflow.yaml",
    "+++ workflow.yaml",
    "@@ -3,9 +3,9 @@",
    " a",
    " b",
    " c",
    " d",
    "-e",
    "+E",
    " f",
    " g",
    " h",
    "@@ -20,3 +20,4 @@",
    " x",
    " y",
    " z",
    "+new",
    "",
  ].join("\n");

  it("numbers each line on both sides and folds runs of unchanged lines to two lines of context", () => {
    const rows = diffRows(unified, 30);
    expect(rows).toEqual([
      { fold: 4 },
      { kind: "same", old: 5, new: 5, text: "c" },
      { kind: "same", old: 6, new: 6, text: "d" },
      { kind: "del", old: 7, text: "e" },
      { kind: "add", new: 7, text: "E" },
      { kind: "same", old: 8, new: 8, text: "f" },
      { kind: "same", old: 9, new: 9, text: "g" },
      { fold: 11 },
      { kind: "same", old: 21, new: 21, text: "y" },
      { kind: "same", old: 22, new: 22, text: "z" },
      { kind: "add", new: 23, text: "new" },
      { fold: 8 },
    ]);
  });

  it("has no rows when the files are the same", () => {
    expect(diffRows("", 10)).toEqual([]);
  });
});

describe("the site header on a phone (#141)", () => {
  it("lists This comparison first on a compare page, then the site's links", () => {
    at.path = "/acme/dinners/compare/6...7";
    expect(comparisonIn(at.path)).toEqual({ base: "/acme/dinners", from: 6, to: 7 });
    const html = renderToStaticMarkup(<SiteMenu links={[{ href: "/gallery", label: "Gallery" }, { href: "/login", label: "Inventory" }, { href: "https://docs", label: "Docs" }]} account={{ href: "/login", label: "Sign in" }} />);
    expect(html).toMatch(/<summary[^>]*aria-label="Menu"/);
    expect(text(html)).toBe("This comparison Open version 7 Open version 6 Gallery Inventory Docs Sign in");
    expect(html).toContain('href="/acme/dinners/v/7"');
    expect(html).toContain('href="/acme/dinners/v/6"');
  });

  it("is the logo and the burger at 600 pixels or less, Open version leaving the page's bar for the menu, and the burger alone wider", () => {
    const css = fs.readFileSync(path.join(__dirname, "../src/app/site.css"), "utf8");
    const menu = css.slice(css.indexOf(".site-menu { display: none;"));
    const phone = menu.slice(menu.indexOf("@media (max-width: 600px) {"));
    expect(phone.slice(0, phone.indexOf("\n}"))).toContain(
      ".site-header .site-nav, .site-header > .account, .site-header > .button { display: none; }\n  .site-menu { display: block; }",
    );
    expect(css).toMatch(/@media \(max-width: 600px\) \{\s*\.compare \.compare-open \{ display: none; \}/);
    expect(css).toContain(".compare-stage > .flow-frame { height: 640px; }");
    expect(css).toContain(".compare-stage > .flow-frame { height: 520px; }");
  });

  it("names no comparison on an address whose versions are the wrong way round or the same", () => {
    for (const p of ["/acme/dinners/compare/7...6", "/acme/dinners/compare/7...7"]) {
      at.path = p;
      expect(comparisonIn(p), p).toBeNull();
      expect(text(renderToStaticMarkup(<SiteMenu links={[{ href: "/gallery", label: "Gallery" }]} account={{ href: "/login", label: "Sign in" }} />))).toBe("Gallery Sign in");
    }
  });

  it("shows This comparison only on a page that found the comparison, not on a 404 at a compare address", () => {
    at.path = "/acme/dinners/compare/6...7";
    expect(renderToStaticMarkup(<SiteMenu links={[]} account={{ href: "/login", label: "Sign in" }} />)).toContain('<section class="site-menu-comparison">');
    const css = fs.readFileSync(path.join(__dirname, "../src/app/site.css"), "utf8");
    expect(css).toContain(".site-menu-list .site-menu-comparison { display: none; }");
    expect(css).toContain(".wrap:has(.compare) .site-menu-list .site-menu-comparison { display: flex; }");
  });

  it("lists only the site's links elsewhere", () => {
    at.path = "/acme/dinners";
    expect(comparisonIn(at.path)).toBeNull();
    const html = renderToStaticMarkup(<SiteMenu links={[{ href: "/gallery", label: "Gallery" }]} account={{ href: "/settings", label: "ana" }} />);
    expect(text(html)).toBe("Gallery ana");
  });
});
