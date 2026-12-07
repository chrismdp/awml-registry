import { afterEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { auditEvent, token } from "@/db/schema";
import { edition } from "@/edition";
import { hashSecret, revokeToken, listTokens } from "@/server/tokens";
import WorkflowPage from "@/app/[owner]/[slug]/page";
import WorkflowSecurityPage from "@/app/[owner]/[slug]/security/page";
import WorkflowPlatformPage from "@/app/[owner]/[slug]/platform/page";
import WorkflowYamlPage from "@/app/[owner]/[slug]/yaml/page";
import VersionPage from "@/app/[owner]/[slug]/v/[n]/page";
import VersionSecurityPage from "@/app/[owner]/[slug]/v/[n]/security/page";
import VersionPlatformPage from "@/app/[owner]/[slug]/v/[n]/platform/page";
import VersionYamlPage from "@/app/[owner]/[slug]/v/[n]/yaml/page";
import WorkflowChecksPage from "@/app/[owner]/[slug]/checks/page";
import VersionChecksPage from "@/app/[owner]/[slug]/v/[n]/checks/page";
import WorkflowFitPage from "@/app/[owner]/[slug]/fit/page";
import VersionFitPage from "@/app/[owner]/[slug]/v/[n]/fit/page";
import PlatformPage from "@/app/[owner]/platforms/[slug]/page";
import PlatformVersionPage from "@/app/[owner]/platforms/[slug]/v/[n]/page";
import PlatformWorkflowsPage from "@/app/[owner]/platforms/[slug]/workflows/page";
import OwnerPlatformsPage from "@/app/[owner]/platforms/page";
import SharedPlatformsPage from "@/app/platforms/page";
import OwnerPage from "@/app/[owner]/page";
import InventoryPage from "@/app/[owner]/inventory/page";
import OrgSettingsPage from "@/app/[owner]/settings/page";
import GalleryPage from "@/app/gallery/page";
import WorkflowEmbed from "@/app/[owner]/[slug]/embed/page";
import ComparePage from "@/app/[owner]/[slug]/compare/[range]/page";
import { BASE, example, orgWith, person, request, withEdition, type Who } from "./helpers";
import { call, post } from "./mcp-client";
import { renderPage, sealed, type Page } from "./pages";

const workflow = example("dinners.yaml");

// A push's status and what it says, to compare one refusal with another.
const answer = async (res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: await r.json() };
};

// Pushes both files, so every view of the workflow has something to show.
async function push(org: string, slug: string, as: Who, visibility?: "public" | "private") {
  return request("POST", `/api/v1/${org}/${slug}/versions`, {
    as,
    json: { workflow, ...(visibility ? { visibility } : {}) },
  });
}

// Org "acme" with owner Olive and member Mo, holding one private workflow; and
// Nell, who belongs to nothing.
async function acme() {
  const olive = await person("olive");
  const mo = await person("mo");
  const nell = await person("nell");
  await orgWith("acme", olive, [mo]);
  const pushed = await push("acme", "payroll", { token: olive.token }, "private");
  expect(pushed.status).toBe(201);
  return { olive, mo, nell };
}

// A workflow's pages: the latest version and version 1, each at its own
// address and at each view's.
const latestPages: Record<string, Page<{ owner: string; slug: string }>> = {
  page: WorkflowPage,
  securityView: WorkflowSecurityPage,
  platformView: WorkflowPlatformPage,
  yamlView: WorkflowYamlPage,
  checksView: WorkflowChecksPage,
  fitView: WorkflowFitPage,
};
const versionPages: Record<string, Page<{ owner: string; slug: string; n: string }>> = {
  versionPage: VersionPage,
  versionSecurityView: VersionSecurityPage,
  versionPlatformView: VersionPlatformPage,
  versionYamlView: VersionYamlPage,
  versionChecksView: VersionChecksPage,
  versionFitView: VersionFitPage,
};

async function everyRead(who: Who, owner = "acme", slug = "payroll") {
  const reads: Record<string, number> = {};
  for (const [name, page] of Object.entries(latestPages))
    reads[name] = (await renderPage(page, { owner, slug }, { as: who })).status;
  for (const [name, page] of Object.entries(versionPages))
    reads[name] = (await renderPage(page, { owner, slug, n: "1" }, { as: who })).status;
  reads.yaml = (await request("GET", `/${owner}/${slug}/v/1/workflow.yaml`, { as: who })).status;
  reads.api = (await request("GET", `/api/v1/${owner}/${slug}`, { as: who })).status;
  reads.versionApi = (await request("GET", `/api/v1/${owner}/${slug}/v/1`, { as: who })).status;
  return reads;
}

const all = (status: number) =>
  Object.fromEntries(
    [...Object.keys(latestPages), ...Object.keys(versionPages), "yaml", "api", "versionApi"].map((read) => [read, status]),
  );

describe("Positive boundary", () => {
  it("a member can read and push a private workflow", async () => {
    const { mo } = await acme();
    expect(await everyRead({ cookie: mo.cookie })).toEqual(all(200));
    expect(await everyRead({ token: mo.token })).toMatchObject({ yaml: 200, api: 200, versionApi: 200 });
    const res = await push("acme", "payroll", { token: mo.token });
    expect(res.status).toBe(201);
    expect((await res.json()).number).toBe(2);
  });

  it("a member sees the private workflow on the organisation's page; others do not", async () => {
    const { mo, nell } = await acme();
    const asMo = await renderPage(OwnerPage, { owner: "acme" }, { as: { cookie: mo.cookie } });
    expect(asMo.html).toContain("payroll");
    const asNell = await renderPage(OwnerPage, { owner: "acme" }, { as: { cookie: nell.cookie } });
    expect(asNell.status).toBe(200);
    expect(asNell.html).not.toContain("payroll");
  });
});

describe("Negative boundary", () => {
  it("a non-member gets 404 on a private workflow's page, each of its views, version page, YAML file and API", async () => {
    const { nell } = await acme();
    expect(await everyRead({ cookie: nell.cookie })).toEqual(all(404));
    expect(await everyRead({ token: nell.token })).toMatchObject({ yaml: 404, api: 404, versionApi: 404 });
  });

  it("a signed-out visitor gets 404 on a private workflow's page, each of its views, version page, YAML file and API", async () => {
    await acme();
    expect(await everyRead(undefined)).toEqual(all(404));
  });

  it("an old ?view= address of a private workflow sends a non-member on exactly as a missing workflow's does, to a 404", async () => {
    const { nell } = await acme();
    for (const who of [{ cookie: nell.cookie }, undefined]) {
      for (const view of ["security", "platform", "yaml"]) {
        for (const slug of ["payroll", "nothing-here"]) {
          const search = { view };
          expect(await renderPage(WorkflowPage, { owner: "acme", slug }, { as: who, search })).toEqual({
            status: 308,
            html: "",
            location: `/acme/${slug}/${view}`,
          });
          expect(await renderPage(VersionPage, { owner: "acme", slug, n: "1" }, { as: who, search })).toEqual({
            status: 308,
            html: "",
            location: `/acme/${slug}/v/1/${view}`,
          });
        }
      }
    }
  });

  it("a private workflow answers exactly as a missing one does", async () => {
    await acme();
    const missing = await request("GET", "/api/v1/acme/nothing-here");
    const hidden = await request("GET", "/api/v1/acme/payroll");
    expect([hidden.status, await hidden.text()]).toEqual([missing.status, await missing.text()]);
  });

  it("a private workflow never appears in the public gallery or its search", async () => {
    await acme();
    for (const search of [{}, { q: "dinners" }] as Record<string, string>[]) {
      const page = await renderPage(GalleryPage, {}, { search });
      expect(page.html).not.toContain("payroll");
    }
  });

  it("a non-member and a signed-out visitor get 404 on the organisation's inventory", async () => {
    const { nell } = await acme();
    expect((await renderPage(InventoryPage, { owner: "acme" }, { as: { cookie: nell.cookie } })).status).toBe(404);
    expect((await renderPage(InventoryPage, { owner: "acme" })).status).toBe(404);
  });
});

describe("Cross-tenant boundary", () => {
  async function twoOrgs() {
    const { olive, mo, nell } = await acme();
    const bea = await person("bea");
    await orgWith("beta", bea);
    await push("beta", "secret-plans", { token: bea.token }, "private");
    await push("beta", "open-plans", { token: bea.token }, "public");
    return { olive, mo, nell, bea };
  }

  it("a member of one organisation gets 404 on another organisation's private workflow's pages and each of their views, which its own members see", async () => {
    const { mo, bea } = await twoOrgs();
    expect(await everyRead({ cookie: mo.cookie }, "beta", "secret-plans")).toEqual(all(404));
    expect(await everyRead({ cookie: bea.cookie }, "beta", "secret-plans")).toEqual(all(200));
  });

  it("a token from a member of one organisation cannot read another organisation's private workflows", async () => {
    const { mo } = await twoOrgs();
    expect((await request("GET", "/api/v1/beta/secret-plans", { as: { token: mo.token } })).status).toBe(404);
    expect((await request("GET", "/api/v1/beta/secret-plans/v/1", { as: { token: mo.token } })).status).toBe(404);
    expect(
      (await request("GET", "/beta/secret-plans/v/1/workflow.yaml", { as: { token: mo.token } })).status,
    ).toBe(404);
  });

  it("a token from a member of one organisation cannot push to another organisation's private workflows, and is answered as for a missing one", async () => {
    const { mo } = await twoOrgs();
    const toPrivate = await answer(push("beta", "secret-plans", { token: mo.token }));
    expect(toPrivate).toEqual({ status: 403, body: { errors: ["Only members of beta can push here."] } });
    expect(await answer(push("beta", "nothing-here", { token: mo.token }))).toEqual(toPrivate);
  });

  it("a token from a member of one organisation cannot push to another organisation's public workflows", async () => {
    const { mo } = await twoOrgs();
    expect((await push("beta", "open-plans", { token: mo.token })).status).toBe(403);
    expect((await push("beta", "brand-new", { token: mo.token })).status).toBe(403);
    const versions = (await (await request("GET", "/api/v1/beta/open-plans")).json()).versions;
    expect(versions).toHaveLength(1);
  });

  it("an owner of one organisation cannot manage another's members or read its audit log", async () => {
    const { olive, nell } = await twoOrgs();
    const add = await request("POST", "/api/orgs/beta/members", {
      as: { cookie: olive.cookie },
      form: { identifier: nell.username },
    });
    expect(add.status).toBe(404);
    expect(
      (await renderPage(OrgSettingsPage, { owner: "beta" }, { as: { cookie: olive.cookie } })).status,
    ).toBe(404);
  });
});

describe("Roles boundary", () => {
  it("an owner can add and remove members", async () => {
    const { olive, nell } = await acme();
    const add = await request("POST", "/api/orgs/acme/members", {
      as: { cookie: olive.cookie },
      form: { identifier: "nell@example.com" },
    });
    expect(add.status).toBe(303);
    expect((await request("GET", "/api/v1/acme/payroll", { as: { token: nell.token } })).status).toBe(200);
    const remove = await request("POST", `/api/orgs/acme/members/${nell.id}/remove`, {
      as: { cookie: olive.cookie },
    });
    expect(remove.status).toBe(303);
    expect((await request("GET", "/api/v1/acme/payroll", { as: { token: nell.token } })).status).toBe(404);
  });

  it("an owner can read the audit log of pushes, private views and who joined or left", async () => {
    const { olive, mo } = await acme();
    await request("GET", "/api/v1/acme/payroll", { as: { token: mo.token } });
    await request("POST", `/api/orgs/acme/members/${mo.id}/remove`, { as: { cookie: olive.cookie } });
    const page = await renderPage(OrgSettingsPage, { owner: "acme" }, { as: { cookie: olive.cookie } });
    expect(page.status).toBe(200);
    for (const action of ["push", "private view", "joined", "left"]) expect(page.html).toContain(action);
  });

  it("the audit log says whoever made the organisation joined it", async () => {
    const olive = await person("olive");
    await orgWith("acme", olive);
    const page = await renderPage(OrgSettingsPage, { owner: "acme" }, { as: { cookie: olive.cookie } });
    expect(page.html).toContain("<td>olive</td><td>joined</td><td>acme</td>");
  });

  it("a member cannot manage members: 403", async () => {
    const { mo, nell, olive } = await acme();
    const add = await request("POST", "/api/orgs/acme/members", {
      as: { cookie: mo.cookie },
      form: { identifier: nell.username },
    });
    expect(add.status).toBe(403);
    const remove = await request("POST", `/api/orgs/acme/members/${olive.id}/remove`, {
      as: { cookie: mo.cookie },
    });
    expect(remove.status).toBe(403);
  });

  it("a member cannot read the audit log: 403", async () => {
    const { mo } = await acme();
    expect((await renderPage(OrgSettingsPage, { owner: "acme" }, { as: { cookie: mo.cookie } })).status).toBe(403);
  });

  it("a member can leave", async () => {
    const { mo } = await acme();
    const leave = await request("POST", `/api/orgs/acme/members/${mo.id}/remove`, { as: { cookie: mo.cookie } });
    expect(leave.status).toBe(303);
    expect((await request("GET", "/api/v1/acme/payroll", { as: { token: mo.token } })).status).toBe(404);
  });

  it("the last owner cannot be removed", async () => {
    const { olive } = await acme();
    const res = await request("POST", `/api/orgs/acme/members/${olive.id}/remove`, {
      as: { cookie: olive.cookie },
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("error=");
    expect((await request("GET", "/api/v1/acme/payroll", { as: { token: olive.token } })).status).toBe(200);
  });

  it("nobody can change or remove an audit event", async () => {
    await acme();
    const db = await getDb();
    await expect(db.update(auditEvent).set({ target: "x" })).rejects.toThrow(/cannot be changed/);
    await expect(db.delete(auditEvent)).rejects.toThrow(/cannot be removed/);
  });
});

describe("Tokens", () => {
  it("a revoked token is refused", async () => {
    const { mo } = await acme();
    await revoke(mo);
    expect((await push("acme", "payroll", { token: mo.token })).status).toBe(401);
    expect((await request("GET", "/api/v1/acme/payroll", { as: { token: mo.token } })).status).toBe(401);
  });

  it("a token's secret is never stored in plain text", async () => {
    const mo = await person("mo");
    const db = await getDb();
    const rows = await db.select().from(token);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(mo.token);
    expect(rows[0].hash).toBe(await hashSecret(mo.token));
  });

  it("a made-up token is refused", async () => {
    const { mo } = await acme();
    const res = await push("acme", "payroll", { token: mo.token.slice(0, -2) + "xx" });
    expect(res.status).toBe(401);
  });
});

async function revoke(who: { id: string }) {
  const db = await getDb();
  for (const t of await listTokens(db, who.id)) await revokeToken(db, who.id, t.id);
}

// Every way to read a workflow that takes a token, as status and body.
async function tokenReads(owner: string, slug: string, token: string) {
  const as = { token };
  const read = async (path: string) => {
    const res = await request("GET", path, { as });
    return { status: res.status, body: await res.text() };
  };
  return {
    api: await read(`/api/v1/${owner}/${slug}`),
    versionApi: await read(`/api/v1/${owner}/${slug}/v/1`),
    yaml: await read(`/${owner}/${slug}/v/1/workflow.yaml`),
  };
}

// A CLI whose token was revoked, or mistyped, sends it on every request. It
// gets a 401 telling it to log in again, never an answer as nobody, which
// would make a private workflow look missing and hide the real problem.
describe("A token that is not valid", () => {
  it("positive: a valid token still reads its own organisation's private workflow", async () => {
    const { mo } = await acme();
    const reads = await tokenReads("acme", "payroll", mo.token);
    expect([reads.api.status, reads.versionApi.status, reads.yaml.status]).toEqual([200, 200, 200]);
    expect(reads.yaml.body).toBe(workflow);
  });

  it("negative: a revoked token gets 401 on every read and on a push, saying to log in again", async () => {
    const { mo } = await acme();
    await revoke(mo);
    const reads = await tokenReads("acme", "payroll", mo.token);
    const pushed = await push("acme", "payroll", { token: mo.token });
    const answers = [reads.api, reads.versionApi, reads.yaml, { status: pushed.status, body: await pushed.text() }];
    for (const answer of answers) {
      expect(answer.status).toBe(401);
      expect(answer.body).toMatch(/token is not valid/);
      expect(answer.body).toMatch(/log in again/i);
    }
  });

  it("negative: a revoked token gets 401 from the organisation routes too, and changes nothing", async () => {
    const { olive, nell } = await acme();
    await revoke(olive);
    const as = { token: olive.token };
    const answers = [
      await request("POST", "/api/orgs", { as, form: { slug: "olive-co", name: "Olive Co" } }),
      await request("POST", "/api/orgs/acme/members", { as, form: { identifier: nell.username } }),
      await request("POST", `/api/orgs/acme/members/${olive.id}/remove`, { as }),
    ];
    for (const res of answers) {
      expect(res.status).toBe(401);
      expect(await res.text()).toMatch(/token is not valid/);
    }
    expect((await request("GET", "/api/v1/acme/payroll", { as: { token: nell.token } })).status).toBe(404);
  });

  it("negative: a made-up token gets the same 401 for a private, a public and a missing workflow, so it learns nothing", async () => {
    const { olive } = await acme();
    await push("acme", "handbook", { token: olive.token }, "public");
    const madeUp = olive.token.slice(0, -2) + "xx";
    const hidden = await tokenReads("acme", "payroll", madeUp);
    expect(hidden.api.status).toBe(401);
    expect(await tokenReads("acme", "handbook", madeUp)).toEqual(hidden);
    expect(await tokenReads("acme", "nothing-here", madeUp)).toEqual(hidden);
    expect(await tokenReads("nobody-here", "payroll", madeUp)).toEqual(hidden);
  });

  it("cross-tenant: another organisation's valid token still gets 404 for a private workflow, not 401", async () => {
    const { mo } = await acme();
    const bea = await person("bea");
    await orgWith("beta", bea);
    await push("beta", "secret-plans", { token: bea.token }, "private");
    const reads = await tokenReads("beta", "secret-plans", mo.token);
    expect([reads.api.status, reads.versionApi.status, reads.yaml.status]).toEqual([404, 404, 404]);
  });

  it("anonymous: with no Authorization header, public workflows still read and private ones are 404", async () => {
    const { olive } = await acme();
    await push("acme", "handbook", { token: olive.token }, "public");
    const read = async (path: string) => (await request("GET", path)).status;
    expect(await read("/api/v1/acme/handbook")).toBe(200);
    expect(await read("/api/v1/acme/handbook/v/1")).toBe(200);
    expect(await read("/acme/handbook/v/1/workflow.yaml")).toBe(200);
    expect(await read("/api/v1/acme/payroll")).toBe(404);
    expect(await read("/acme/payroll/v/1/workflow.yaml")).toBe(404);
  });
});

describe("The edition hook", () => {
  const original = { ...edition };
  afterEach(() => Object.assign(edition, original));

  it("refuses a private push when canKeepPrivate says no", async () => {
    const { olive } = await acme();
    edition.canKeepPrivate = async () => false;
    expect((await push("acme", "payroll", { token: olive.token })).status).toBe(403);
    expect((await push("acme", "another", { token: olive.token }, "private")).status).toBe(403);
    expect((await push("acme", "open", { token: olive.token }, "public")).status).toBe(201);
  });

  it("refuses pushes when canPush says no, and reads still work", async () => {
    const { olive, mo } = await acme();
    edition.canPush = async () => false;
    expect((await push("acme", "payroll", { token: olive.token })).status).toBe(403);
    expect((await request("GET", "/api/v1/acme/payroll", { as: { token: mo.token } })).status).toBe(200);
    expect(
      (await renderPage(WorkflowPage, { owner: "acme", slug: "payroll" }, { as: { cookie: mo.cookie } })).status,
    ).toBe(200);
  });
});

// Private platforms follow the private workflow rules. Org "acme" keeps a
// private platform, its back office, and org "beta" keeps one of its own,
// which every workflow here would fit, so a fit that used it would show it.
const backOffice = `awml: "0.11"
platform: { id: back-office, label: "Acme's back office" }
off_for_up_to: PT0S
steps: code
agents: []
calls: [anthropic]
holds: [notes]
`;
const betaVault = backOffice.replace("back-office", "beta-vault").replace("Acme's back office", "Beta's vault server");
const recipe = "# Install on the back office\n\n1. Copy the workflow's code to /srv/workflows.\n";
const clientEmail = example("client-email.yaml");

async function pushPlatform(owner: string, slug: string, as: Who, body: Record<string, unknown>) {
  return request("POST", `/api/v1/platforms/${owner}/${slug}/versions`, { as, json: body });
}

// Acme's back office, private, with Olive as owner and Mo as member; Beta's
// vault, private, and a public platform of Beta's; and Nell, who belongs to
// nothing.
async function platforms() {
  const olive = await person("olive");
  const mo = await person("mo");
  const nell = await person("nell");
  const bea = await person("bea");
  await orgWith("acme", olive, [mo]);
  await orgWith("beta", bea);
  const pushes = [
    await pushPlatform("acme", "back-office", { token: olive.token }, { description: backOffice, recipe, visibility: "private" }),
    await pushPlatform("beta", "vault", { token: bea.token }, { description: betaVault, recipe, visibility: "private" }),
    await pushPlatform("beta", "open-box", { token: bea.token }, { description: example("platforms/worker.yaml") }),
  ];
  for (const res of pushes) expect(res.status).toBe(201);
  return { olive, mo, nell, bea };
}

// Every way to read a platform, as statuses.
async function platformReads(owner: string, slug: string, as: Who) {
  const status = async (path: string) => (await request("GET", path, { as })).status;
  return {
    api: await status(`/api/v1/platforms/${owner}/${slug}`),
    versionApi: await status(`/api/v1/platforms/${owner}/${slug}/v/1`),
    // The address awml pull asks for, owner/platforms/slug.
    pullApi: await status(`/api/v1/${owner}/platforms/${slug}`),
    pullVersionApi: await status(`/api/v1/${owner}/platforms/${slug}/v/1`),
    description: await status(`/${owner}/platforms/${slug}/v/1/description.yaml`),
    recipe: await status(`/${owner}/platforms/${slug}/v/1/recipe.md`),
  };
}

const allPlatformReads = (status: number) => ({
  api: status,
  versionApi: status,
  pullApi: status,
  pullVersionApi: status,
  description: status,
  recipe: status,
});

async function auditRows(action: "push" | "private_view") {
  const db = await getDb();
  const rows = await db.select().from(auditEvent);
  return rows.filter((r) => r.action === action && r.target.startsWith("platforms/")).map((r) => r.target);
}

describe("Private platforms", () => {
  describe("Positive boundary", () => {
    it("a member can read and push a private platform, and the audit log records the pushes and the views", async () => {
      const { mo } = await platforms();
      for (const as of [{ token: mo.token }, { cookie: mo.cookie }])
        expect(await platformReads("acme", "back-office", as)).toEqual(allPlatformReads(200));
      const pushed = await pushPlatform("acme", "back-office", { token: mo.token }, { description: backOffice });
      expect([pushed.status, (await pushed.json()).number]).toEqual([201, 2]);
      expect(await auditRows("push")).toEqual([
        "platforms/acme/back-office v1",
        "platforms/beta/vault v1",
        "platforms/beta/open-box v1",
        "platforms/acme/back-office v2",
      ]);
      expect(await auditRows("private_view")).toContain("platforms/acme/back-office v1");
    });

    it("a member's fit uses their organisation's private platforms, and records the view", async () => {
      const { mo } = await platforms();
      const res = await request("POST", "/api/v1/fit", { as: { token: mo.token }, json: { file: clientEmail } });
      const { results } = await res.json();
      expect(results.map((r: { platform: string }) => r.platform).sort()).toEqual(["acme/back-office", "beta/open-box"]);
      expect(results.find((r: { platform: string }) => r.platform === "acme/back-office")).toMatchObject({ fits: true });
      expect(await auditRows("private_view")).toEqual(["platforms/acme/back-office v1"]);
      // Each part, too, is judged against them (#100).
      const parts = await request("POST", "/api/v1/fit", { as: { token: mo.token }, json: { file: clientEmail, parts: true } });
      const judged = (await parts.json()).parts as { parts: { platforms: string[] }[]; options: { platforms: string[] }[] };
      expect(judged.options).toContainEqual(expect.objectContaining({ platforms: ["acme/back-office"] }));
      expect(judged.parts.every((p) => p.platforms.includes("acme/back-office"))).toBe(true);
      expect(await auditRows("private_view")).toEqual(["platforms/acme/back-office v1", "platforms/acme/back-office v1"]);
    });
  });

  describe("Negative boundary", () => {
    it("a non-member and a signed-out visitor get 404 on a private platform's API, versions and files", async () => {
      const { nell } = await platforms();
      for (const as of [{ token: nell.token }, { cookie: nell.cookie }, undefined])
        expect(await platformReads("acme", "back-office", as)).toEqual(allPlatformReads(404));
      expect(await auditRows("private_view")).toEqual([]);
    });

    it("a private platform answers exactly as a missing one does", async () => {
      const { nell } = await platforms();
      for (const as of [{ token: nell.token }, undefined]) {
        for (const [hidden, missing] of [
          ["/api/v1/platforms/acme/back-office", "/api/v1/platforms/acme/nothing-here"],
          ["/api/v1/acme/platforms/back-office", "/api/v1/acme/platforms/nothing-here"],
          ["/api/v1/acme/platforms/back-office/v/1", "/api/v1/acme/platforms/nothing-here/v/1"],
          ["/acme/platforms/back-office/v/1/description.yaml", "/acme/platforms/nothing-here/v/1/description.yaml"],
        ]) {
          const a = await request("GET", hidden, { as });
          const b = await request("GET", missing, { as });
          expect([a.status, await a.text()]).toEqual([b.status, await b.text()]);
        }
      }
    });

    it("a private platform's old address, /platforms/{owner}/{slug}, answers as a missing one's, and leads to the same 404", async () => {
      const { nell, mo } = await platforms();
      for (const as of [{ token: nell.token }, { cookie: nell.cookie }, undefined])
        for (const file of ["description.yaml", "recipe.md"]) {
          const a = await request("GET", `/platforms/acme/back-office/v/1/${file}`, { as });
          const b = await request("GET", `/platforms/acme/nothing-here/v/1/${file}`, { as });
          expect([a.status, await a.text()]).toEqual([308, await b.text()]);
          expect(a.headers.get("location")!.replace("back-office", "nothing-here")).toBe(b.headers.get("location"));
          const hidden = await request("GET", new URL(a.headers.get("location")!).pathname, { as });
          const missing = await request("GET", new URL(b.headers.get("location")!).pathname, { as });
          expect([hidden.status, await hidden.text()]).toEqual([404, await missing.text()]);
        }
      const moved = await request("GET", "/platforms/acme/back-office/v/1/description.yaml", { as: { token: mo.token } });
      const read = await request("GET", new URL(moved.headers.get("location")!).pathname, { as: { token: mo.token } });
      expect([read.status, await read.text()]).toEqual([200, backOffice]);
    });

    it("a non-member cannot push to a private platform: answered as for a missing one, and nothing is saved", async () => {
      const { nell, olive } = await platforms();
      const toPrivate = await answer(pushPlatform("acme", "back-office", { token: nell.token }, { description: backOffice }));
      expect(toPrivate).toEqual({ status: 403, body: { errors: ["Only members of acme can push here."] } });
      expect(await answer(pushPlatform("acme", "nothing-here", { token: nell.token }, { description: backOffice }))).toEqual(
        toPrivate,
      );
      const read = await (await request("GET", "/api/v1/platforms/acme/back-office", { as: { token: olive.token } })).json();
      expect(read.versions).toHaveLength(1);
    });
  });

  describe("At the address awml pull asks for", () => {
    it("/api/v1/{owner}/platforms/{slug} answers as /api/v1/platforms/{owner}/{slug} does, for every reader", async () => {
      const { mo, nell, bea } = await platforms();
      const cases = [
        ["beta", "open-box", undefined, 200],
        ["beta", "open-box", { token: nell.token }, 200],
        ["acme", "back-office", { token: mo.token }, 200],
        ["acme", "back-office", { cookie: mo.cookie }, 200],
        ["acme", "back-office", { token: nell.token }, 404],
        ["acme", "back-office", { token: bea.token }, 404],
        ["acme", "back-office", undefined, 404],
        ["acme", "nothing-here", { token: mo.token }, 404],
      ] as const;
      for (const [owner, slug, as, status] of cases) {
        for (const [old, pull] of [
          [`/api/v1/platforms/${owner}/${slug}`, `/api/v1/${owner}/platforms/${slug}`],
          [`/api/v1/platforms/${owner}/${slug}/v/1`, `/api/v1/${owner}/platforms/${slug}/v/1`],
        ]) {
          const a = await request("GET", old, { as });
          const b = await request("GET", pull, { as });
          expect([b.status, await b.text()]).toEqual([status, await a.text()]);
        }
      }
    });

    it("serves a platform named versions, while a push there is still a workflow push refused for its reserved slug", async () => {
      const { olive } = await platforms();
      expect((await pushPlatform("acme", "versions", { token: olive.token }, { description: backOffice })).status).toBe(201);
      const read = await request("GET", "/api/v1/acme/platforms/versions", { as: { token: olive.token } });
      expect([read.status, (await read.json()).slug]).toEqual([200, "versions"]);
      const push = await request("POST", "/api/v1/acme/platforms/versions", {
        as: { token: olive.token },
        json: { workflow: clientEmail },
      });
      expect([push.status, (await push.json()).errors]).toEqual([422, ['"platforms" is reserved.']]);
    });

    it("gives a member the private platform's description, and records the view", async () => {
      const { mo } = await platforms();
      const res = await request("GET", "/api/v1/acme/platforms/back-office", { as: { token: mo.token } });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ description: backOffice, recipe, visibility: "private", number: 1 });
      expect(await auditRows("private_view")).toEqual(["platforms/acme/back-office v1"]);
    });
  });

  describe("Cross-tenant boundary", () => {
    it("a token from a member of one organisation can neither read nor push another organisation's private platforms", async () => {
      const { mo } = await platforms();
      expect(await platformReads("beta", "vault", { token: mo.token })).toEqual(allPlatformReads(404));
      const toPrivate = await answer(pushPlatform("beta", "vault", { token: mo.token }, { description: backOffice }));
      expect(toPrivate).toEqual({ status: 403, body: { errors: ["Only members of beta can push here."] } });
      expect(await answer(pushPlatform("beta", "nothing-here", { token: mo.token }, { description: backOffice }))).toEqual(
        toPrivate,
      );
    });

    it("a token from a member of one organisation cannot push to another organisation's public platforms", async () => {
      const { mo } = await platforms();
      expect((await pushPlatform("beta", "open-box", { token: mo.token }, { description: backOffice })).status).toBe(403);
      expect((await pushPlatform("beta", "brand-new", { token: mo.token }, { description: backOffice })).status).toBe(403);
      const read = await (await request("GET", "/api/v1/platforms/beta/open-box")).json();
      expect(read.versions).toHaveLength(1);
    });

    it("fit never uses or reveals another organisation's private platform, in its results or its reasons", async () => {
      const { mo, nell } = await platforms();
      const ana = await person("ana");
      const workflow = await request("POST", `/api/v1/${ana.username}/client-email/versions`, {
        as: { token: ana.token },
        json: { workflow: clientEmail },
      });
      expect(workflow.status).toBe(201);
      for (const [who, seen] of [
        [mo, ["acme/back-office", "beta/open-box"]],
        [nell, ["beta/open-box"]],
      ] as const) {
        for (const body of [
          { file: clientEmail },
          { workflow: `${ana.username}/client-email` },
          { file: clientEmail, parts: true },
          { workflow: `${ana.username}/client-email`, parts: true },
        ]) {
          const res = await request("POST", "/api/v1/fit", { as: { token: who.token }, json: body });
          const text = await res.text();
          expect(res.status).toBe(200);
          const answer = JSON.parse(text);
          const results = answer.results as { platform: string }[];
          expect(results.map((r) => r.platform).sort()).toEqual(seen);
          // Each part's fit names only the platforms the fit judged (#100).
          if ("parts" in body) {
            const parts = answer.parts as {
              parts: { platforms: string[]; reasons: { platform: string }[]; models: Record<string, string[]> }[];
              options: { platforms: string[]; placement: { platforms: string[] }[] }[];
            };
            const named = [
              ...parts.parts.flatMap((p) => [...p.platforms, ...p.reasons.map((r) => r.platform), ...Object.keys(p.models)]),
              ...parts.options.flatMap((o) => [...o.platforms, ...o.placement.flatMap((p) => p.platforms)]),
            ];
            expect(named.length).toBeGreaterThan(0);
            expect([...new Set(named)].sort()).toEqual(seen);
          }
          for (const secret of ["beta/vault", "beta-vault", "Beta's vault server"]) expect(text).not.toContain(secret);
        }
      }
      for (const parts of [undefined, true]) {
        const named = await request("POST", "/api/v1/fit", {
          as: { token: mo.token },
          json: { file: clientEmail, platforms: ["beta/vault"], parts },
        });
        const missing = await request("POST", "/api/v1/fit", {
          as: { token: mo.token },
          json: { file: clientEmail, platforms: ["beta/nothing-here"], parts },
        });
        expect(named.status).toBe(404);
        expect((await named.text()).replace("vault", "nothing-here")).toBe(await missing.text());
      }
      expect(await auditRows("private_view")).toEqual(Array(4).fill("platforms/acme/back-office v1"));
    });
  });

  describe("An implementation's fit", () => {
    // The client email with its Mac mini block placed on a description id:
    // Acme's private back office, or Beta's private vault.
    const placedOn = (id: string) =>
      clientEmail.replace(
        '{ id: cowork, label: "Claude Cowork, Mac mini", parts',
        `{ id: cowork, label: "Claude Cowork, Mac mini", platform: ${id}, parts`,
      );

    it("judges a block against the organisation's private platform for a member, and records the view", async () => {
      const { mo } = await platforms();
      const res = await request("POST", "/api/v1/fit", {
        as: { token: mo.token },
        json: { file: placedOn("back-office"), implementation: "office" },
      });
      expect(res.status).toBe(200);
      expect((await res.json()).results[0]).toMatchObject({ block: "cowork", platform: "acme/back-office", judged: true });
      expect(await auditRows("private_view")).toEqual(["platforms/acme/back-office v1"]);
    });

    it("judges a block that names the private platform as acme/platforms/back-office for a member, and records the view", async () => {
      const { mo } = await platforms();
      const res = await request("POST", "/api/v1/fit", {
        as: { token: mo.token },
        json: { file: placedOn("acme/platforms/back-office"), implementation: "office" },
      });
      expect(res.status).toBe(200);
      expect((await res.json()).results[0]).toMatchObject({
        block: "cowork",
        platform: "acme/back-office",
        id: "acme/platforms/back-office",
        judged: true,
        fits: true,
      });
      expect(await auditRows("private_view")).toEqual(["platforms/acme/back-office v1"]);
    });

    it("never judges a block against another organisation's private platform, nor reveals it", async () => {
      const { mo, nell } = await platforms();
      for (const [who, id] of [
        [mo, "beta-vault"],
        [nell, "back-office"],
      ] as const) {
        const res = await request("POST", "/api/v1/fit", {
          as: { token: who.token },
          json: { file: placedOn(id), implementation: "office" },
        });
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.results).toEqual([]);
        expect(body.gaps).toEqual([`group "cowork" names platform "${id}", but its description wasn't given`]);
        for (const secret of ["beta/vault", "acme/back-office", "Beta's vault server", "Acme's back office"])
          expect(JSON.stringify(body)).not.toContain(secret);
      }
      expect(await auditRows("private_view")).toEqual([]);
    });

    it("never judges a block against another organisation's private platform named as owner/platforms/slug, nor reveals it", async () => {
      const { mo, nell } = await platforms();
      for (const [who, address, platforms] of [
        [mo, "beta/platforms/vault", undefined],
        [mo, "beta/platforms/vault", ["beta/open-box"]],
        [nell, "acme/platforms/back-office", undefined],
        [undefined, "acme/platforms/back-office", undefined],
      ] as const) {
        const res = await request("POST", "/api/v1/fit", {
          as: who && { token: who.token },
          json: { file: placedOn(address), implementation: "office", platforms },
        });
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.results).toEqual([]);
        expect(body.gaps).toEqual([
          `group "cowork" names platform "${address}", but its description wasn't given: pull it with awml pull ${address}`,
        ]);
        for (const secret of ["beta/vault", "acme/back-office", "beta-vault", "Beta's vault server", "Acme's back office"])
          expect(JSON.stringify(body)).not.toContain(secret);
      }
      // Naming the hidden platform in platforms is the same as naming a missing one.
      const named = await request("POST", "/api/v1/fit", {
        as: { token: nell.token },
        json: { file: placedOn("acme/platforms/back-office"), implementation: "office", platforms: ["acme/back-office"] },
      });
      expect([named.status, await named.json()]).toEqual([404, { errors: ["Not found: acme/back-office."] }]);
      expect(await auditRows("private_view")).toEqual([]);
    });

    it("a platform cannot take another's address as its description's id, so it is never judged in its place", async () => {
      const { nell } = await platforms();
      const posing = backOffice.replace("id: back-office,", "id: acme/platforms/back-office,");
      const res = await pushPlatform(nell.username, "back-office", { token: nell.token }, { description: posing });
      expect(res.status).toBe(422);
      expect((await res.json()).errors).toEqual([
        `description: the platform id "acme/platforms/back-office" must be ${nell.username}/platforms/back-office, where it is pushed, or a bare id.`,
      ]);
    });
  });

  // AWML 0.10.1 outlines a code step a model carries out, from the description of the platform
  // its block names (awml#208). A workflow's platform view is drawn with the descriptions of the
  // registered platforms its blocks name that the viewer may read, so whether a private platform's
  // steps are an agent's shows only to its organisation's members, and everyone else gets the
  // drawing a missing platform gives.
  describe("An implementation's drawing", () => {
    const agentDesk = backOffice.replace("id: back-office", "id: desk").replace("steps: code", "steps: agent");
    const placedOn = (address: string) =>
      clientEmail.replace(
        '{ id: cowork, label: "Claude Cowork, Mac mini", parts',
        `{ id: cowork, label: "Claude Cowork, Mac mini", platform: ${address}, parts`,
      );
    // Acme's private agent desk and Beta's private agent vault, and Nell's public workflows: one
    // whose Mac mini block names each, and one naming a platform that doesn't exist.
    async function drawings() {
      const people = await platforms();
      const { olive, bea, nell } = people;
      for (const [owner, slug, as] of [
        ["acme", "desk", olive],
        ["beta", "agent-vault", bea],
      ] as const) {
        const res = await pushPlatform(owner, slug, { token: as.token }, { description: agentDesk, visibility: "private" });
        expect(res.status).toBe(201);
      }
      for (const [slug, address] of [
        ["on-desk", "acme/platforms/desk"],
        ["on-vault", "beta/platforms/agent-vault"],
        ["on-nothing", "acme/platforms/nothing-here"],
      ]) {
        const res = await request("POST", `/api/v1/${nell.username}/${slug}/versions`, {
          as: { token: nell.token },
          json: { workflow: placedOn(address), visibility: "public" },
        });
        expect(res.status).toBe(201);
      }
      return people;
    }
    // The server's SVG of a workflow's platform view, as someone sees it.
    const svgOf = async (owner: string, slug: string, as?: Who, headers?: Headers) => {
      const page = await renderPage(WorkflowPlatformPage, { owner, slug }, { as, headers });
      expect(page.status).toBe(200);
      return /<svg class="flow-static"[^]*?<\/svg>/.exec(page.html)![0];
    };
    const outlined = (svg: string) => [...svg.matchAll(/data-part="([^"]+)"[^>]*>(?:<title>[^<]*<\/title>)?<g class="flow-part [^"]*\bagent-run\b/g)].map((m) => m[1]);

    it("positive and roles: the organisation's owner and member see its private platform's steps outlined", async () => {
      const { olive, mo, nell } = await drawings();
      for (const who of [olive, mo]) expect(outlined(await svgOf(nell.username, "on-desk", { cookie: who.cookie }))).toEqual(["bring", "rules", "save"]);
    });

    it("negative: anyone else, signed in or out, gets the drawing a missing platform gives", async () => {
      const { nell } = await drawings();
      const missing = await svgOf(nell.username, "on-nothing");
      expect(outlined(missing)).toEqual([]);
      for (const who of [{ cookie: nell.cookie }, undefined]) expect(await svgOf(nell.username, "on-desk", who)).toBe(missing);
    });

    it("cross-tenant: one organisation's members never see another's private platform in a drawing", async () => {
      const { mo, bea, nell } = await drawings();
      const missing = await svgOf(nell.username, "on-nothing");
      expect(await svgOf(nell.username, "on-vault", { cookie: mo.cookie })).toBe(missing);
      expect(await svgOf(nell.username, "on-desk", { cookie: bea.cookie })).toBe(missing);
      expect(outlined(await svgOf(nell.username, "on-vault", { cookie: bea.cookie }))).toEqual(["bring", "rules", "save"]);
    });

    it("a token that is not valid is taken as nobody on a page, so it draws as for someone signed out", async () => {
      const { mo, nell } = await drawings();
      await revoke(mo);
      const missing = await svgOf(nell.username, "on-nothing");
      const headers = new Headers({ authorization: `Bearer ${mo.token}` });
      expect(await svgOf(nell.username, "on-desk", undefined, headers)).toBe(missing);
    });

    it("an embed is drawn for nobody, so it never outlines a private platform's steps", async () => {
      const { nell } = await drawings();
      const embed = await renderPage(WorkflowEmbed, { owner: nell.username, slug: "on-desk" }, { search: { view: "platform" }, headers: sealed });
      expect(embed.status).toBe(200);
      expect(embed.html).toContain('class="flow-static"');
      expect(embed.html).not.toContain("agent-run");
      // A public platform's steps are outlined there, as on the page, for everyone.
      expect((await pushPlatform(nell.username, "open-desk", { token: nell.token }, { description: agentDesk })).status).toBe(201);
      const onOpen = await request("POST", `/api/v1/${nell.username}/on-open/versions`, {
        as: { token: nell.token },
        json: { workflow: placedOn(`${nell.username}/platforms/open-desk`), visibility: "public" },
      });
      expect(onOpen.status).toBe(201);
      const open = await renderPage(WorkflowEmbed, { owner: nell.username, slug: "on-open" }, { search: { view: "platform" }, headers: sealed });
      expect(outlined(/<svg class="flow-static"[^]*?<\/svg>/.exec(open.html)![0])).toEqual(["bring", "rules", "save"]);
      expect(outlined(await svgOf(nell.username, "on-open"))).toEqual(["bring", "rules", "save"]);
    });
  });

  describe("Roles boundary", () => {
    it("an owner and a member both push and read the organisation's private platforms; a member who leaves cannot", async () => {
      const { olive, mo } = await platforms();
      for (const who of [olive, mo]) {
        expect(await platformReads("acme", "back-office", { token: who.token })).toEqual(allPlatformReads(200));
        expect((await pushPlatform("acme", "back-office", { token: who.token }, { description: backOffice })).status).toBe(201);
      }
      await request("POST", `/api/orgs/acme/members/${mo.id}/remove`, { as: { cookie: mo.cookie } });
      expect(await platformReads("acme", "back-office", { token: mo.token })).toEqual(allPlatformReads(404));
      expect((await pushPlatform("acme", "back-office", { token: mo.token }, { description: backOffice })).status).toBe(403);
    });

    it("the edition decides whether an organisation may push and keep private platforms, as for workflows", async () => {
      const { olive } = await platforms();
      await withEdition({ canKeepPrivate: async () => false }, async () => {
        const res = await pushPlatform("acme", "another", { token: olive.token }, {
          description: backOffice,
          visibility: "private",
        });
        expect([res.status, (await res.json()).errors]).toEqual([403, ["acme cannot keep private platforms."]]);
      });
      await withEdition({ canPush: async () => false }, async () => {
        expect((await pushPlatform("acme", "back-office", { token: olive.token }, { description: backOffice })).status).toBe(403);
        expect((await platformReads("acme", "back-office", { token: olive.token })).api).toBe(200);
      });
    });
  });

  describe("A token that is not valid", () => {
    it("gets the same 401 for a private, a public and a missing platform, on a push and on a fit", async () => {
      const { mo } = await platforms();
      await revoke(mo);
      const answer = async (method: string, path: string, json?: unknown) => {
        const res = await request(method, path, { as: { token: mo.token }, json });
        return { status: res.status, body: await res.text() };
      };
      const hidden = await answer("GET", "/api/v1/platforms/acme/back-office");
      expect(hidden.status).toBe(401);
      expect(hidden.body).toMatch(/token is not valid/);
      for (const other of [
        await answer("GET", "/api/v1/platforms/beta/open-box"),
        await answer("GET", "/api/v1/platforms/acme/nothing-here"),
        await answer("GET", "/api/v1/platforms/acme/back-office/v/1"),
        await answer("GET", "/api/v1/acme/platforms/back-office"),
        await answer("GET", "/api/v1/acme/platforms/back-office/v/1"),
        await answer("GET", "/api/v1/beta/platforms/open-box"),
        await answer("POST", "/api/v1/platforms/acme/back-office/versions", { description: backOffice }),
        await answer("POST", "/api/v1/fit", { file: clientEmail }),
      ])
        expect(other).toEqual(hidden);
      const file = await answer("GET", "/acme/platforms/back-office/v/1/description.yaml");
      expect(file.status).toBe(401);
      expect(file.body).toMatch(/token is not valid/);
      // An old address only redirects, the same for every platform, and the
      // new one gives the 401.
      for (const [owner, slug] of [
        ["acme", "back-office"],
        ["beta", "open-box"],
        ["acme", "nothing-here"],
      ]) {
        const old = await request("GET", `/platforms/${owner}/${slug}/v/1/description.yaml`, { as: { token: mo.token } });
        expect([old.status, old.headers.get("location")]).toEqual([308, `${BASE}/${owner}/platforms/${slug}/v/1/description.yaml`]);
        expect(await answer("GET", `/${owner}/platforms/${slug}/v/1/description.yaml`)).toEqual(file);
      }
    });
  });
});

// A user's own private workflows. Ana keeps "diary" private on her own
// account; Olive owns organisation "acme", with Ana and Mo as members; Nell
// belongs to nothing.
describe("A user's own private workflows", () => {
  async function anaDiary() {
    const ana = await person("ana");
    const olive = await person("olive");
    const mo = await person("mo");
    const nell = await person("nell");
    await orgWith("acme", olive, [ana, mo]);
    const pushed = await push(ana.username, "diary", { token: ana.token }, "private");
    expect(pushed.status).toBe(201);
    return { ana, olive, mo, nell };
  }

  const limitMessage = (username: string, limit: number, has: number) =>
    `${username} can keep ${limit} private workflows and has ${has}. An organisation has no such limit: push it to one of yours, or make it public.`;

  describe("Positive boundary", () => {
    it("the owner reads, pushes and sees every view of their private workflow, and it is listed on their page", async () => {
      const { ana } = await anaDiary();
      expect(await everyRead({ cookie: ana.cookie }, ana.username, "diary")).toEqual(all(200));
      expect(await everyRead({ token: ana.token }, ana.username, "diary")).toMatchObject({
        yaml: 200,
        api: 200,
        versionApi: 200,
      });
      const read = await (await request("GET", `/api/v1/${ana.username}/diary`, { as: { token: ana.token } })).json();
      expect(read.visibility).toBe("private");
      const res = await push(ana.username, "diary", { token: ana.token });
      expect([res.status, (await res.json()).number]).toEqual([201, 2]);
      const own = await renderPage(OwnerPage, { owner: ana.username }, { as: { cookie: ana.cookie } });
      expect(own.html).toContain("diary");
    });

    it("records nothing in any audit log", async () => {
      const { ana } = await anaDiary();
      await request("GET", `/api/v1/${ana.username}/diary`, { as: { token: ana.token } });
      await push(ana.username, "diary", { token: ana.token });
      const db = await getDb();
      const rows = await db.select().from(auditEvent);
      expect(rows.filter((r) => r.target.includes("diary"))).toEqual([]);
    });

    it("the owner fits it against public platforms, their own private ones and their organisations' private ones", async () => {
      const { ana, olive } = await anaDiary();
      const bea = await person("bea");
      await orgWith("beta", bea);
      for (const [owner, slug, as, body] of [
        [ana.username, "home-box", ana, { description: backOffice.replace("back-office", "home-box"), visibility: "private" }],
        [bea.username, "den", bea, { description: backOffice.replace("back-office", "bea-den"), visibility: "private" }],
        ["acme", "back-office", olive, { description: backOffice, visibility: "private" }],
        ["beta", "vault", bea, { description: betaVault, visibility: "private" }],
        ["beta", "open-box", bea, { description: example("platforms/worker.yaml") }],
      ] as const)
        expect((await pushPlatform(owner, slug, { token: as.token }, body)).status).toBe(201);
      const letters = await request("POST", `/api/v1/${ana.username}/letters/versions`, {
        as: { token: ana.token },
        json: { workflow: clientEmail, visibility: "private" },
      });
      expect(letters.status).toBe(201);
      const res = await request("POST", "/api/v1/fit", {
        as: { token: ana.token },
        json: { workflow: `${ana.username}/letters` },
      });
      expect(res.status).toBe(200);
      const results = (await res.json()).results as { platform: string }[];
      expect(results.map((r) => r.platform).sort()).toEqual(["acme/back-office", `${ana.username}/home-box`, "beta/open-box"]);
    });
  });

  describe("Negative boundary", () => {
    it("another user and a signed-out visitor get 404 on its pages, views, files, versions and API", async () => {
      const { ana, nell } = await anaDiary();
      expect(await everyRead({ cookie: nell.cookie }, ana.username, "diary")).toEqual(all(404));
      expect(await everyRead({ token: nell.token }, ana.username, "diary")).toMatchObject({
        yaml: 404,
        api: 404,
        versionApi: 404,
      });
      expect(await everyRead(undefined, ana.username, "diary")).toEqual(all(404));
    });

    it("answers exactly as a missing workflow does, and is never listed to anyone else", async () => {
      const { ana, nell } = await anaDiary();
      for (const as of [{ token: nell.token }, undefined]) {
        for (const [hidden, missing] of [
          [`/api/v1/${ana.username}/diary`, `/api/v1/${ana.username}/nothing-here`],
          [`/api/v1/${ana.username}/diary/v/1`, `/api/v1/${ana.username}/nothing-here/v/1`],
          [`/${ana.username}/diary/v/1/workflow.yaml`, `/${ana.username}/nothing-here/v/1/workflow.yaml`],
        ]) {
          const a = await request("GET", hidden, { as });
          const b = await request("GET", missing, { as });
          expect([a.status, await a.text()]).toEqual([b.status, await b.text()]);
        }
      }
      for (const as of [{ cookie: nell.cookie }, undefined]) {
        const page = await renderPage(OwnerPage, { owner: ana.username }, { as });
        expect(page.status).toBe(200);
        expect(page.html).not.toContain("diary");
      }
      for (const search of [{}, { q: "dinners" }] as Record<string, string>[])
        expect((await renderPage(GalleryPage, {}, { search })).html).not.toContain("diary");
    });

    it("an old ?view= address sends anyone else on exactly as a missing workflow's does", async () => {
      const { ana, nell } = await anaDiary();
      for (const who of [{ cookie: nell.cookie }, undefined])
        for (const slug of ["diary", "nothing-here"])
          expect(
            await renderPage(WorkflowPage, { owner: ana.username, slug }, { as: who, search: { view: "yaml" } }),
          ).toEqual({ status: 308, html: "", location: `/${ana.username}/${slug}/yaml` });
    });
  });

  describe("Cross-tenant boundary", () => {
    it("another user's token can neither read nor push it", async () => {
      const { ana, nell } = await anaDiary();
      const reads = await tokenReads(ana.username, "diary", nell.token);
      expect([reads.api.status, reads.versionApi.status, reads.yaml.status]).toEqual([404, 404, 404]);
      const refused = { status: 403, body: { errors: [`Only ${ana.username} can push here.`] } };
      expect(await answer(push(ana.username, "diary", { token: nell.token }))).toEqual(refused);
      expect(await answer(push(ana.username, "diary", { cookie: nell.cookie }))).toEqual(refused);
      expect(await answer(push(ana.username, "nothing-here", { token: nell.token }))).toEqual(refused);
    });

    it("the owner and a member of an organisation its owner belongs to can neither read nor push it", async () => {
      const { ana, olive, mo } = await anaDiary();
      for (const who of [olive, mo]) {
        expect(await everyRead({ cookie: who.cookie }, ana.username, "diary")).toEqual(all(404));
        const reads = await tokenReads(ana.username, "diary", who.token);
        expect([reads.api.status, reads.versionApi.status, reads.yaml.status]).toEqual([404, 404, 404]);
        expect((await push(ana.username, "diary", { token: who.token })).status).toBe(403);
      }
      const read = await (await request("GET", `/api/v1/${ana.username}/diary`, { as: { token: ana.token } })).json();
      expect(read.versions).toHaveLength(1);
    });

    it("nobody can keep a private workflow on another user's account", async () => {
      const { ana, nell } = await anaDiary();
      expect((await push(nell.username, "notes", { token: ana.token }, "private")).status).toBe(403);
      expect((await request("GET", `/api/v1/${nell.username}/notes`, { as: { token: nell.token } })).status).toBe(404);
    });
  });

  describe("Roles boundary", () => {
    it("a role in an organisation gives nothing on a user's own account; the user alone reads and pushes", async () => {
      const { ana, olive } = await anaDiary();
      expect(await everyRead({ cookie: olive.cookie }, ana.username, "diary")).toEqual(all(404));
      expect((await push(ana.username, "diary", { token: olive.token })).status).toBe(403);
      expect((await push(ana.username, "diary", { token: ana.token })).status).toBe(201);
    });

    it("a person may keep a private platform on their own account too (#1)", async () => {
      const { ana } = await anaDiary();
      const res = await pushPlatform(ana.username, "box", { token: ana.token }, {
        description: backOffice,
        visibility: "private",
      });
      expect(res.status).toBe(201);
    });
  });

  describe("A token that is not valid", () => {
    it("gets the same 401 for a user's private, public and missing workflow, on reads and a push", async () => {
      const { ana } = await anaDiary();
      await push(ana.username, "open", { token: ana.token }, "public");
      const madeUp = ana.token.slice(0, -2) + "xx";
      const hidden = await tokenReads(ana.username, "diary", madeUp);
      expect(hidden.api.status).toBe(401);
      expect(hidden.api.body).toMatch(/token is not valid/);
      expect(await tokenReads(ana.username, "open", madeUp)).toEqual(hidden);
      expect(await tokenReads(ana.username, "nothing-here", madeUp)).toEqual(hidden);
      await revoke(ana);
      expect(await tokenReads(ana.username, "diary", ana.token)).toEqual(hidden);
      const pushed = await push(ana.username, "diary", { token: ana.token });
      expect([pushed.status, await pushed.text()]).toEqual([401, hidden.api.body]);
    });
  });

  describe("The edition's limit", () => {
    it("an edition with no limit lets a user keep any number of private workflows", async () => {
      const ana = await person("ana");
      await withEdition({ privateWorkflowLimit: async () => null }, async () => {
        for (const slug of ["diary", "letters", "accounts"]) {
          expect((await push(ana.username, slug, { token: ana.token }, "private")).status).toBe(201);
        }
      });
    });

    it("allows the push that reaches the limit and refuses the one over it, saying the limit and the count", async () => {
      const { ana } = await anaDiary();
      const asked: string[] = [];
      const limit = async (user: { username: string }) => {
        asked.push(user.username);
        return 2;
      };
      await withEdition({ privateWorkflowLimit: limit }, async () => {
        expect((await push(ana.username, "letters", { token: ana.token }, "private")).status).toBe(201);
        const over = await push(ana.username, "accounts", { token: ana.token }, "private");
        expect([over.status, (await over.json()).errors]).toEqual([403, [limitMessage(ana.username, 2, 2)]]);
        expect((await request("GET", `/api/v1/${ana.username}/accounts`, { as: { token: ana.token } })).status).toBe(404);
        // New versions of the private ones, public workflows and an
        // organisation's private ones are not limited.
        expect((await push(ana.username, "diary", { token: ana.token })).status).toBe(201);
        expect((await push(ana.username, "open", { token: ana.token })).status).toBe(201);
        expect((await push("acme", "payroll", { token: ana.token }, "private")).status).toBe(201);
      });
      expect(asked).toContain(ana.username);
    });

    it("a limit of 0 refuses every private workflow on a user's account", async () => {
      const ana = await person("ana");
      await withEdition({ privateWorkflowLimit: async () => 0 }, async () => {
        const res = await push(ana.username, "diary", { token: ana.token }, "private");
        expect([res.status, (await res.json()).errors]).toEqual([403, [limitMessage(ana.username, 0, 0)]]);
      });
    });
  });
});

// A person's own private platforms (#1), by the rules of their own private
// workflows. Ana keeps "home-box" private on her own account, which every
// workflow here would fit, so a fit that used it would show it; Olive owns
// organisation "acme", with Ana and Mo as members; Nell belongs to nothing.
describe("A person's own private platforms", () => {
  const homeBox = backOffice.replace("back-office", "home-box").replace("Acme's back office", "Ana's home box");

  async function anaHomeBox() {
    const ana = await person("ana");
    const olive = await person("olive");
    const mo = await person("mo");
    const nell = await person("nell");
    await orgWith("acme", olive, [ana, mo]);
    const pushed = await pushPlatform(ana.username, "home-box", { token: ana.token }, {
      description: homeBox,
      recipe,
      visibility: "private",
    });
    expect(pushed.status).toBe(201);
    const open = await pushPlatform(ana.username, "open-box", { token: ana.token }, { description: example("platforms/worker.yaml") });
    expect(open.status).toBe(201);
    return { ana, olive, mo, nell };
  }

  const pages = async (owner: string, slug: string, as: Who) => ({
    page: (await renderPage(PlatformPage, { owner, slug }, { as })).status,
    versionPage: (await renderPage(PlatformVersionPage, { owner, slug, n: "1" }, { as })).status,
    workflows: (await renderPage(PlatformWorkflowsPage, { owner, slug }, { as })).status,
  });

  const fitted = async (as: Who) => {
    const res = await request("POST", "/api/v1/fit", { as, json: { file: clientEmail } });
    const text = await res.text();
    return { status: res.status, text, platforms: (JSON.parse(text).results as { platform: string }[]).map((r) => r.platform).sort() };
  };

  const allAudit = async () => (await (await getDb()).select().from(auditEvent)).map((r) => `${r.action} ${r.target}`);

  describe("Positive boundary", () => {
    it("the person reads and pushes their private platform, at both API addresses and its pages, and nothing is recorded", async () => {
      const { ana } = await anaHomeBox();
      for (const as of [{ token: ana.token }, { cookie: ana.cookie }])
        expect(await platformReads(ana.username, "home-box", as)).toEqual(allPlatformReads(200));
      expect(await pages(ana.username, "home-box", { cookie: ana.cookie })).toEqual({ page: 200, versionPage: 200, workflows: 200 });
      const again = await pushPlatform(ana.username, "home-box", { token: ana.token }, { description: homeBox });
      expect([again.status, (await again.json()).number]).toEqual([201, 2]);
      expect((await allAudit()).filter((e) => e.includes("home-box"))).toEqual([]);
    });

    it("the person's fit uses their own private platform as well as the public ones, and records nothing", async () => {
      const { ana } = await anaHomeBox();
      const fit = await fitted({ token: ana.token });
      expect(fit.platforms).toEqual([`${ana.username}/home-box`, `${ana.username}/open-box`]);
      expect((await allAudit()).filter((e) => e.includes("platforms/"))).toEqual([]);
    });

    it("the person finds it on /platforms and on their own platforms page", async () => {
      const { ana } = await anaHomeBox();
      for (const html of [
        (await renderPage(SharedPlatformsPage, {}, { as: { cookie: ana.cookie } })).html,
        (await renderPage(OwnerPlatformsPage, { owner: ana.username }, { as: { cookie: ana.cookie } })).html,
      ])
        expect(html).toContain("Ana&#x27;s home box");
    });
  });

  describe("Negative boundary", () => {
    it("another person and a signed-out visitor get 404 on its API, versions, files and pages, exactly as for a missing one", async () => {
      const { ana, nell } = await anaHomeBox();
      for (const as of [{ token: nell.token }, { cookie: nell.cookie }, undefined]) {
        expect(await platformReads(ana.username, "home-box", as)).toEqual(allPlatformReads(404));
        expect(await pages(ana.username, "home-box", as)).toEqual({ page: 404, versionPage: 404, workflows: 404 });
        for (const [hidden, missing] of [
          [`/api/v1/platforms/${ana.username}/home-box`, `/api/v1/platforms/${ana.username}/nothing-here`],
          [`/api/v1/${ana.username}/platforms/home-box/v/1`, `/api/v1/${ana.username}/platforms/nothing-here/v/1`],
          [`/${ana.username}/platforms/home-box/v/1/recipe.md`, `/${ana.username}/platforms/nothing-here/v/1/recipe.md`],
        ]) {
          const a = await request("GET", hidden, { as });
          const b = await request("GET", missing, { as });
          expect([a.status, await a.text()]).toEqual([b.status, await b.text()]);
        }
      }
    });

    it("it is listed to nobody else, and nobody else can push to it", async () => {
      const { ana, nell } = await anaHomeBox();
      for (const as of [{ cookie: nell.cookie }, undefined]) {
        for (const html of [
          (await renderPage(SharedPlatformsPage, {}, { as })).html,
          (await renderPage(OwnerPlatformsPage, { owner: ana.username }, { as })).html,
        ]) {
          expect(html).not.toContain("home-box");
          expect(html).not.toContain("Ana&#x27;s home box");
        }
      }
      const refused = { status: 403, body: { errors: [`Only ${ana.username} can push here.`] } };
      expect(await answer(pushPlatform(ana.username, "home-box", { token: nell.token }, { description: homeBox }))).toEqual(refused);
      expect(await answer(pushPlatform(ana.username, "nothing-here", { token: nell.token }, { description: homeBox }))).toEqual(
        refused,
      );
    });
  });

  describe("Cross-tenant boundary", () => {
    it("the owner and a member of an organisation the person belongs to can neither read nor push it", async () => {
      const { ana, olive, mo } = await anaHomeBox();
      for (const who of [olive, mo]) {
        expect(await platformReads(ana.username, "home-box", { token: who.token })).toEqual(allPlatformReads(404));
        expect(await pages(ana.username, "home-box", { cookie: who.cookie })).toEqual({ page: 404, versionPage: 404, workflows: 404 });
        expect((await pushPlatform(ana.username, "home-box", { token: who.token }, { description: homeBox })).status).toBe(403);
      }
    });

    it("another person's fit never uses or reveals it, and naming it answers as a missing platform does", async () => {
      const { ana, olive, nell } = await anaHomeBox();
      for (const who of [olive, nell]) {
        const fit = await fitted({ token: who.token });
        expect(fit.platforms).toEqual([`${ana.username}/open-box`]);
        for (const secret of ["home-box", "Ana's home box"]) expect(fit.text).not.toContain(secret);
        const named = await request("POST", "/api/v1/fit", {
          as: { token: who.token },
          json: { file: clientEmail, platforms: [`${ana.username}/home-box`] },
        });
        const missing = await request("POST", "/api/v1/fit", {
          as: { token: who.token },
          json: { file: clientEmail, platforms: [`${ana.username}/nothing-here`] },
        });
        expect(named.status).toBe(404);
        expect((await named.text()).replace("home-box", "nothing-here")).toBe(await missing.text());
      }
    });

    it("nobody can keep a private platform on another person's account", async () => {
      const { ana, nell } = await anaHomeBox();
      expect((await pushPlatform(nell.username, "box", { token: ana.token }, { description: homeBox, visibility: "private" })).status).toBe(
        403,
      );
      expect((await request("GET", `/api/v1/platforms/${nell.username}/box`, { as: { token: nell.token } })).status).toBe(404);
    });
  });

  describe("Roles boundary", () => {
    it("a role in an organisation gives nothing on a person's own platforms, while the organisation's own private platforms still work", async () => {
      const { ana, olive } = await anaHomeBox();
      expect(await platformReads(ana.username, "home-box", { token: olive.token })).toEqual(allPlatformReads(404));
      const org = await pushPlatform("acme", "back-office", { token: ana.token }, {
        description: backOffice,
        recipe,
        visibility: "private",
      });
      expect(org.status).toBe(201);
      expect(await platformReads("acme", "back-office", { token: olive.token })).toEqual(allPlatformReads(200));
      expect(await allAudit()).toContain("push platforms/acme/back-office v1");
      expect((await allAudit()).filter((e) => e.includes("home-box"))).toEqual([]);
    });
  });

  describe("A token that is not valid", () => {
    it("gets the same 401 for the person's private, public and missing platform, on reads, a push and a fit", async () => {
      const { ana } = await anaHomeBox();
      const madeUp = ana.token.slice(0, -2) + "xx";
      const read = async (slug: string, token: string) => {
        const res = await request("GET", `/api/v1/platforms/${ana.username}/${slug}`, { as: { token } });
        return { status: res.status, body: await res.text() };
      };
      const hidden = await read("home-box", madeUp);
      expect(hidden.status).toBe(401);
      expect(hidden.body).toMatch(/token is not valid/);
      expect(await read("open-box", madeUp)).toEqual(hidden);
      expect(await read("nothing-here", madeUp)).toEqual(hidden);
      await revoke(ana);
      expect(await read("home-box", ana.token)).toEqual(hidden);
      const pushed = await pushPlatform(ana.username, "home-box", { token: ana.token }, { description: homeBox });
      expect([pushed.status, await pushed.text()]).toEqual([401, hidden.body]);
      const fit = await request("POST", "/api/v1/fit", {
        as: { token: ana.token },
        json: { file: clientEmail, platforms: [`${ana.username}/home-box`] },
      });
      expect([fit.status, await fit.text()]).toEqual([401, hidden.body]);
    });
  });
});

// Show changes (#141): a workflow's comparison is seen exactly as its
// versions are, at each door: its page, its API and the MCP tool `compare`.
describe("A workflow's comparison", () => {
  // acme's private payroll at two versions, and beta's private secret-plans at two, Bea its owner.
  async function compared() {
    const { olive, mo, nell } = await acme();
    expect((await push("acme", "payroll", { token: olive.token })).status).toBe(201);
    const bea = await person("bea");
    await orgWith("beta", bea);
    for (let i = 0; i < 2; i++) await push("beta", "secret-plans", { token: bea.token }, "private");
    return { olive, mo, nell, bea };
  }

  // Each door's answer for a comparison, as a person, by their cookie on the
  // page and their token on the API and the tool, or as nobody: the page's
  // status, and the API's and the tool's whole answers, to set beside a
  // missing workflow's.
  async function doors(who: { cookie: string; token: string } | undefined, owner: string, slug: string, range = "1...2") {
    const page = await renderPage(ComparePage, { owner, slug, range }, { as: who && { cookie: who.cookie } });
    const api = await request("GET", `/api/v1/${owner}/${slug}/compare/${range}`, { as: who && { token: who.token } });
    const [from, to] = range.split("...").map(Number);
    const tool = who ? await call("compare", { owner, slug, from, to }, who.token) : undefined;
    return { page: page.status, api: { status: api.status, body: await api.json() }, tool: tool && { text: tool.text, isError: tool.isError } };
  }

  const privateViews = async (actorId: string) =>
    (await (await getDb()).select({ actorId: auditEvent.actorId, action: auditEvent.action, target: auditEvent.target }).from(auditEvent))
      .filter((e) => e.actorId === actorId && e.action === "private_view")
      .map((e) => e.target);

  it("positive: a member reads a private workflow's comparison at each door, and each read records a private view", async () => {
    const { mo } = await compared();
    const read = await doors(mo, "acme", "payroll");
    expect(read.page).toBe(200);
    expect(read.api.status).toBe(200);
    expect(read.api.body).toMatchObject({ from: 1, to: 2, url: `${BASE}/acme/payroll/compare/1...2` });
    expect(read.tool?.isError).toBe(false);
    expect((await privateViews(mo.id)).filter((t) => t === "acme/payroll v1...v2")).toHaveLength(3);
  });

  it("negative: a non-member and a signed-out visitor get exactly a missing workflow's answers, whatever the range, and nothing is recorded", async () => {
    const { nell } = await compared();
    for (const range of ["1...2", "2...1", "1...9"]) {
      expect(await doors(nell, "acme", "payroll", range), range).toEqual(await doors(nell, "acme", "nothing-here", range));
      expect(await doors(undefined, "acme", "payroll", range), range).toEqual(await doors(undefined, "acme", "nothing-here", range));
    }
    expect(await doors(nell, "acme", "payroll")).toEqual({
      page: 404,
      api: { status: 404, body: { errors: ["Not found."] } },
      tool: { text: "Not found.", isError: true },
    });
    expect((await doors(undefined, "acme", "payroll")).page).toBe(404);
    expect(await privateViews(nell.id)).toEqual([]);
  });

  it("cross-tenant: one organisation's member gets a missing workflow's answers for another's private comparison, which its own members read", async () => {
    const { mo, bea } = await compared();
    expect(await doors(mo, "beta", "secret-plans")).toEqual(await doors(mo, "beta", "nothing-here"));
    expect(await doors(bea, "acme", "payroll")).toEqual(await doors(bea, "acme", "nothing-here"));
    expect((await doors(bea, "beta", "secret-plans")).api.status).toBe(200);
    expect((await doors(mo, "acme", "payroll")).api.status).toBe(200);
  });

  it("invalid token: a revoked or made-up token gets the same 401 for a private, a public and a missing workflow's comparison", async () => {
    const { olive, mo } = await compared();
    for (let i = 0; i < 2; i++) await push("acme", "handbook", { token: olive.token }, "public");
    await revoke(mo);
    for (const token of [mo.token, olive.token.slice(0, -2) + "xx"]) {
      const read = async (slug: string) => {
        const res = await request("GET", `/api/v1/acme/${slug}/compare/1...2`, { as: { token } });
        return { status: res.status, body: await res.text() };
      };
      const hidden = await read("payroll");
      expect(hidden.status).toBe(401);
      expect(hidden.body).toMatch(/token is not valid/);
      expect(await read("handbook")).toEqual(hidden);
      expect(await read("nothing-here")).toEqual(hidden);
      for (const slug of ["payroll", "handbook", "nothing-here"])
        expect((await post("tools/call", { name: "compare", arguments: { owner: "acme", slug, to: 2 } }, token)).status).toBe(401);
    }
  });

  it("roles: an owner and a member each read the organisation's private comparison; a person's own is theirs alone and recorded nowhere", async () => {
    const { olive, mo, nell } = await compared();
    expect((await doors(olive, "acme", "payroll")).api.status).toBe(200);
    expect((await doors(mo, "acme", "payroll")).api.status).toBe(200);
    expect(await privateViews(olive.id)).toContain("acme/payroll v1...v2");
    for (let i = 0; i < 2; i++) await push(nell.username, "diary", { token: nell.token }, "private");
    const before = (await (await getDb()).select().from(auditEvent)).length;
    expect(await doors(nell, nell.username, "diary")).toMatchObject({ page: 200, api: { status: 200 }, tool: { isError: false } });
    expect((await (await getDb()).select().from(auditEvent)).length).toBe(before);
    expect(await doors(olive, nell.username, "diary")).toEqual(await doors(olive, nell.username, "nothing-here"));
  });
});
