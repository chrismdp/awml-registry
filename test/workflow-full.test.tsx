// A workflow's drawing filling the screen (#135): one slim header bar, the drawing in the rest of
// the window, and the details the side panel held behind an Info button, in a panel over the
// drawing that starts closed and opens when the address ends #info. Change opens a small panel
// of its own the same way. A system's Map tab does the same, and its other tabs keep their layout.
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChecksBadge, type CheckedFile, type CheckRow } from "@/components/Checks";
import { panelIn } from "@/components/HashPanel";
import WorkflowPage from "@/app/[owner]/[slug]/page";
import WorkflowPlatformPage from "@/app/[owner]/[slug]/platform/page";
import WorkflowYamlPage from "@/app/[owner]/[slug]/yaml/page";
import WorkflowChecksPage from "@/app/[owner]/[slug]/checks/page";
import WorkflowFitPage from "@/app/[owner]/[slug]/fit/page";
import SystemPage from "@/app/[owner]/systems/[slug]/page";
import SystemWaitsPage from "@/app/[owner]/systems/[slug]/who-waits/page";
import { example, orgWith, person, request, type Who } from "./helpers";
import { renderPage } from "./pages";

const css = fs.readFileSync(path.join(__dirname, "../src/app/site.css"), "utf8");
const flowCss = fs.readFileSync(path.join(__dirname, "../src/components/flow/flow.css"), "utf8");

const dinners = example("dinners.yaml");

// A workflow with nothing leaving its scope, and a description in Markdown with HTML in it.
const quiet = `awml: "0.11"
title: Bin day
description: |
  Reminds the **house** to put the bins out.

  <script>alert(1)</script>
scopes:
  - { id: home, label: "home: Sam" }
parts:
  - { id: wed, kind: trigger, label: "Wednesday 18:00" }
  - { id: remind, kind: code, op: do, label: "Post the bin reminder", in: home }
  - { id: chat, kind: surface, label: "House chat", in: home }
lines:
  - { from: wed, to: remind, kind: start }
  - { from: remind, to: chat, kind: data }
`;

// The page's text, with tags and the spaces between them taken out.
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

// The slim header bar, the panel a button opens, and the button itself.
const bar = (html: string) => /<header class="wf-bar">([^]*?)<\/header>/.exec(html)?.[1] ?? "";
const panel = (html: string, name: string) => new RegExp(`<aside id="${name}-panel"[^]*?</aside>`).exec(html)?.[0] ?? "";
const button = (html: string, name: string) => new RegExp(`<button[^>]*id="${name}-button"[^>]*>`).exec(html)?.[0] ?? "";

async function pushed(owner: string, slug: string, as: Who, workflow: string, visibility: "public" | "private" = "public") {
  const res = await request("POST", `/api/v1/${owner}/${slug}/versions`, { as, json: { workflow, visibility } });
  expect(res.status, await res.clone().text()).toBe(201);
}

describe("a workflow's page, its drawing filling the screen (#135)", () => {
  it("has a bar under the site header: owner /, title, check badge, visibility and version, the view tabs, Info, Change and Fork", async () => {
    const ana = await person("ana");
    await pushed(ana.username, "dinners", ana, dinners);
    const { html } = await renderPage(WorkflowPage, { owner: ana.username, slug: "dinners" });
    const head = bar(html);
    expect(head).not.toContain('aria-label="awml home"');
    expect(text(head).trim()).toBe(
      `${ana.username} / The family's dinners No mistakes Public · Version 1 of 1 ` +
        "Who may see each part Where each part runs Where it can run YAML Checks No mistakes Info Change Fork",
    );
    expect(head).toContain("<h1>The family&#x27;s dinners</h1>");
    expect(head).toContain('<div role="tablist" aria-label="View" class="tabs">');
    // No breadcrumb, big title block or YAML action.
    expect(html).not.toContain('class="crumb"');
    expect(html).not.toContain('class="wf-head"');
    expect(head).not.toMatch(/<a[^>]*class="button[^"]*"[^>]*>YAML/);
  });

  it("draws in the rest of the window, with no side column, and the details in a closed Info panel over the drawing", async () => {
    const ana = await person("ana");
    await pushed(ana.username, "dinners", ana, dinners);
    const { html } = await renderPage(WorkflowPage, { owner: ana.username, slug: "dinners" });
    expect(html).not.toContain("<aside>");
    expect(html).not.toContain('class="wf-body"');
    const figure = /<figure class="figure wf-stage"[^]*<\/figure>/.exec(html)?.[0] ?? "";
    expect(figure).toContain('class="flow-frame"');
    // The panel is in the drawing's figure, closed, and the Info button says so.
    const info = panel(figure, "info");
    expect(info).toMatch(/^<aside id="info-panel" aria-label="About this workflow" class="panel info-panel" tabindex="-1" hidden="">/);
    expect(button(html, "info")).toContain('aria-pressed="false"');
    expect(button(html, "info")).toContain('aria-controls="info-panel"');
    expect(info).toContain('<h2>About this workflow</h2><button type="button" aria-label="Close"');
  });

  it("holds in the Info panel what the side panel showed, with the same values, in order, and not Change it or Versions", async () => {
    const ana = await person("ana");
    await pushed(ana.username, "dinners", ana, dinners);
    await pushed(ana.username, "dinners", ana, dinners.replace("title: The family's dinners", "title: Dinners"));
    const shown = text(panel((await renderPage(WorkflowPage, { owner: ana.username, slug: "dinners" })).html, "info"));
    // The values are the summary's, as the API gives it.
    const { summary: s } = await (await request("GET", `/api/v1/${ana.username}/dinners/v/2`)).json();
    expect(s.steps).toEqual({ ai: 1, code: 0, person: 0 });
    expect(shown).toContain("This workflow plans a family's dinners each Thursday");
    expect(shown).toContain("Who decides 1 AI No step is decided by a person.");
    const { allow, ask, block } = s.outsideActions;
    expect(shown).toContain(`Outside actions Allow ${allow} Ask ${ask} Block ${block}`);
    expect(shown).toContain(`Leaves its scope ${s.publishingLines.labels.join(" ")}`);
    expect(shown).toContain(
      `Everything in it Triggers ${s.triggers} Reviews ${s.reviews} Notes ${s.contexts} Connectors ${s.connectors} Surfaces ${s.surfaces} Scopes ${s.scopes}`,
    );
    const order = ["About this workflow", "This workflow plans", "Who decides", "Outside actions", "Leaves its scope", "Everything in it"];
    const at = order.map((h) => shown.indexOf(h));
    expect(at.every((i) => i >= 0), String(at)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(shown).not.toContain("Change it");
    expect(shown).not.toContain("Versions");
    expect(shown).not.toContain("awml push");
  });

  it("puts Forked from first in the Info panel, and Systems, Referred to by and Forks after Everything in it", async () => {
    const ana = await person("ana");
    const bea = await person("bea");
    await pushed(ana.username, "dinners", ana, dinners);
    const forked = await request("POST", `/api/v1/${ana.username}/dinners/fork`, {
      as: { token: bea.token },
      json: { owner: bea.username, slug: "dinners", version: 1 },
    });
    expect(forked.status, await forked.clone().text()).toBe(201);
    const fork = text(panel((await renderPage(WorkflowPage, { owner: bea.username, slug: "dinners" })).html, "info"));
    expect(fork).toMatch(new RegExp(`^ About this workflow Forked from ${ana.username}/dinners , version 1 This workflow plans`));
    const original = text(panel((await renderPage(WorkflowPage, { owner: ana.username, slug: "dinners" })).html, "info"));
    expect(original.indexOf("Forks 1")).toBeGreaterThan(original.indexOf("Everything in it"));
    expect(original).toContain(`${bea.username}/dinners · from version 1`);
  });

  it("shows the description as Markdown, any HTML in it as text, and has no Leaves its scope when nothing leaves", async () => {
    const ana = await person("ana");
    await pushed(ana.username, "bins", ana, quiet);
    const info = panel((await renderPage(WorkflowPage, { owner: ana.username, slug: "bins" })).html, "info");
    expect(info).toContain('<div class="sys-description"><p>Reminds the <strong>house</strong> to put the bins out.</p>');
    expect(info).not.toContain("<script>");
    expect(info).toContain("&lt;script&gt;");
    expect(text(info)).toContain("Outside actions");
    expect(text(info)).not.toContain("Leaves its scope");
  });

  it("opens the Change panel from the header's Change button, holding the Change it card, closed at first", async () => {
    const ana = await person("ana");
    await pushed(ana.username, "dinners", ana, dinners);
    const { html } = await renderPage(WorkflowPage, { owner: ana.username, slug: "dinners" });
    expect(button(html, "change")).toContain('aria-pressed="false"');
    const change = panel(html, "change");
    expect(change).toContain('hidden=""');
    expect(text(change)).toContain(
      "Change it Every change is checked, then saved as version 2. Version 1 stays as it is. " +
        "Ask your own AI Connect Claude or ChatGPT to the registry and tell it what to change. " +
        "It runs on your account, not ours. http://localhost:3000/mcp " +
        `Push from your machine awml push ${ana.username}/dinners workflow.yaml`,
    );
  });

  it("keeps the tabs with no drawing as they were under the new header, with Change but no Info", async () => {
    const ana = await person("ana");
    await pushed(ana.username, "dinners", ana, dinners);
    const params = { owner: ana.username, slug: "dinners" };
    for (const page of [WorkflowYamlPage, WorkflowChecksPage, WorkflowFitPage]) {
      const { html } = await renderPage(page, params);
      expect(bar(html), page.name).toContain("<h1>The family&#x27;s dinners</h1>");
      expect(button(html, "change"), page.name).not.toBe("");
      expect(button(html, "info"), page.name).toBe("");
      expect(panel(html, "info"), page.name).toBe("");
      expect(html, page.name).not.toContain("wf-stage");
    }
    // The platform view is drawn, so it has the panel too.
    const platform = (await renderPage(WorkflowPlatformPage, params)).html;
    expect(button(platform, "info")).toContain('aria-pressed="false"');
    expect(platform).toContain('<figure class="figure wf-stage"');
  });

  it("shows a private workflow's panel to its organisation's members only, as the page is", async () => {
    const ana = await person("ana");
    const bo = await person("bo");
    await orgWith("cares", ana);
    await pushed("cares", "secret", ana, dinners, "private");
    const params = { owner: "cares", slug: "secret" };
    expect((await renderPage(WorkflowPage, params)).status).toBe(404);
    expect((await renderPage(WorkflowPage, params, { as: bo })).status).toBe(404);
    const member = await renderPage(WorkflowPage, params, { as: ana });
    expect(text(bar(member.html))).toContain("Private · Version 1 of 1");
    expect(text(panel(member.html, "info"))).toContain("Who decides");
  });

  it("keeps the site's own header above the bar, at full width", () => {
    expect(css).not.toContain(".site-header { display: none; }");
    expect(css).toContain(".wrap:has(.wf-full) { max-width: none; padding: 0; }");
  });
});

describe("a panel the address opens (#135)", () => {
  it("is open when the address ends with its name, and closed otherwise", () => {
    expect(panelIn("#info")).toBe("info");
    expect(panelIn("#change")).toBe("change");
    for (const hash of ["", "#", "#plan", "#information", "#info/x"]) expect(panelIn(hash), hash).toBeNull();
  });

});

describe("the header bar's check badge (#135)", () => {
  const checked = (rows: CheckRow[]): CheckedFile => ({ name: "workflow", rows, checkedBy: { tag: "v0.11.0", commit: "abc" }, listed: false });
  const row = (mistakes: string[], errors: string[]): CheckRow => ({ name: "check", mistakes, errors, warnings: [] });

  it("counts the mistakes and the errors both, as the Checks tab does", () => {
    // A system's members are checked one by one: one with a mistake, another with an error.
    const files = [checked([row(["a part has no id"], [])]), { ...checked([row([], ["a line crosses scopes"])]), name: "acme/shopping" as const }];
    const badge = renderToStaticMarkup(<ChecksBadge files={files} />);
    expect(text(badge).trim()).toBe("1 mistake 1 error");
    expect(badge).toContain('class="warning-mark"');
    expect(text(renderToStaticMarkup(<ChecksBadge files={[checked([row(["x", "y"], [])])]} />)).trim()).toBe("2 mistakes");
    expect(text(renderToStaticMarkup(<ChecksBadge files={[checked([row([], ["z"])])]} />)).trim()).toBe("1 error");
    expect(text(renderToStaticMarkup(<ChecksBadge files={[checked([row([], [])])]} />)).trim()).toBe("No mistakes");
  });
});

describe("a system's map, filling the screen (#135)", () => {
  async function system() {
    const ana = await person("ana");
    await orgWith("acme", ana);
    await pushed("acme", "shopping", ana, quiet);
    await pushed("acme", "dinners", ana, dinners, "private");
    const res = await request("POST", "/api/v1/acme/systems/kitchen/versions", {
      as: ana,
      json: { title: "Kitchen", description: "Everything that keeps the **kitchen** going.", members: ["acme/shopping", "acme/dinners"] },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return ana;
  }

  it("has the header bar and the drawing, its description and Workflows in a closed Info panel, and no side column", async () => {
    const ana = await system();
    const { html } = await renderPage(SystemPage, { owner: "acme", slug: "kitchen" }, { as: ana });
    expect(text(bar(html)).trim()).toBe("acme / systems / Kitchen No mistakes System · Public · Version 1 of 1 Map Checks No mistakes Who waits Where it runs Info");
    expect(html).not.toContain("<aside>");
    expect(html).not.toContain('class="wf-head"');
    const info = panel(html, "info");
    expect(info).toMatch(/^<aside id="info-panel" aria-label="About this system" class="panel info-panel" tabindex="-1" hidden="">/);
    expect(info).toContain("<strong>kitchen</strong>");
    expect(text(info)).toMatch(/Everything that keeps the kitchen going\. Workflows 2 /);
    expect(info).toContain('href="/acme/dinners"');
  });

  it("keeps the shown-incomplete note as a slim line above the drawing, outside the panel", async () => {
    await system();
    const { html } = await renderPage(SystemPage, { owner: "acme", slug: "kitchen" });
    expect(html).toContain('<p class="incomplete">');
    expect(html.indexOf('<p class="incomplete">')).toBeLessThan(html.indexOf('<figure class="figure wf-stage"'));
    expect(panel(html, "info")).not.toContain("shown incomplete");
    expect(text(panel(html, "info"))).toContain("1 private workflow");
  });

  it("keeps the other tabs as they were: the old header, the tab's content and the side column", async () => {
    const ana = await system();
    const { html } = await renderPage(SystemWaitsPage, { owner: "acme", slug: "kitchen" }, { as: ana });
    expect(html).toContain('<section class="wf-head">');
    expect(html).toContain("<aside>");
    expect(bar(html)).toBe("");
    expect(text(html)).toContain("What waits on a person");
  });
});

describe("a drawing's map controls (#135)", () => {
  it("sit together in one pill at the frame's bottom left: Back (#137), zoom out, 100%, zoom in, and fit the whole drawing", async () => {
    const ana = await person("ana");
    await pushed(ana.username, "dinners", ana, dinners);
    const { html } = await renderPage(WorkflowPage, { owner: ana.username, slug: "dinners" });
    const pill = /<div class="flow-pills flow-zoom" role="group" aria-label="Map controls">([^]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect([...pill.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "Back, nothing to go back to",
      "Zoom out",
      "Show at 100%",
      "Zoom in",
      "Fit the whole drawing",
    ]);
    expect(flowCss).toContain(".flow-zoom-controls { bottom: 12px; left: 12px; }");
  });
});
