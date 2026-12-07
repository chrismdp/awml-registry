// A comparison's page (#141) reads only what it shows: the newer version's
// checks, links and drawing, not the forks, systems and organisations a
// version's own page shows beside them.
import { describe, expect, it, vi } from "vitest";
import ComparePage from "@/app/[owner]/[slug]/compare/[range]/page";
import VersionPage from "@/app/[owner]/[slug]/v/[n]/page";
import { example, person, request } from "./helpers";
import { renderPage } from "./pages";

const read = vi.hoisted(() => ({ forks: 0, systems: 0, organisations: 0 }));
vi.mock("@/server/registry", async (original) => {
  const m = await original<typeof import("@/server/registry")>();
  return {
    ...m,
    forksOf: (...a: Parameters<typeof m.forksOf>) => (read.forks++, m.forksOf(...a)),
    systemsWith: (...a: Parameters<typeof m.systemsWith>) => (read.systems++, m.systemsWith(...a)),
  };
});
vi.mock("@/server/organisations", async (original) => {
  const m = await original<typeof import("@/server/organisations")>();
  return { ...m, organisationsOf: (...a: Parameters<typeof m.organisationsOf>) => (read.organisations++, m.organisationsOf(...a)) };
});

describe("a comparison's page (#141)", () => {
  it("reads none of the forks, systems or organisations a version's page reads", async () => {
    const ana = await person("ana");
    for (const file of [example("compare/newsletter-1.yaml"), example("compare/newsletter-2.yaml")]) {
      const res = await request("POST", `/api/v1/${ana.username}/news/versions`, { as: { token: ana.token }, json: { workflow: file, visibility: "public" } });
      expect(res.status).toBe(201);
    }
    const as = { cookie: ana.cookie };
    Object.assign(read, { forks: 0, systems: 0, organisations: 0 });
    expect((await renderPage(ComparePage, { owner: ana.username, slug: "news", range: "1...2" }, { as })).status).toBe(200);
    expect(read).toEqual({ forks: 0, systems: 0, organisations: 0 });
    expect((await renderPage(VersionPage, { owner: ana.username, slug: "news", n: "2" }, { as })).status).toBe(200);
    expect(read.forks).toBeGreaterThan(0);
    expect(read.systems).toBeGreaterThan(0);
    expect(read.organisations).toBeGreaterThan(0);
  });
});
