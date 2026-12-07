// The MCP server at /mcp: a person's own AI checks, reads and publishes
// workflows as them. Every tool goes through the same functions in
// src/server as the website and the API, so it sees exactly what the person
// may see, and the audit log records the same events.
import { createMcpHandler, McpServer, type AuthInfo, type CallToolResult } from "@modelcontextprotocol/server";
import {
  createDpopReplayStore,
  enforceDpopBinding,
  isDpopBindingError,
  parseAccessTokenAuthorization,
  verifyJwsAccessToken,
} from "better-auth/oauth2";
import { errors as jose, type JSONWebKeySet } from "jose";
import * as z from "zod";
import { mayUse, naturalList } from "@/components/words";
import { getDb, type Db } from "@/db/client";
import { engine } from "@/engine";
import { graphOf } from "@/components/flow/graph";
import { getAuth } from "./auth";
import { mcpUrl, ownUrl } from "./http";
import { fitWorkflow, type Fit, type PartsFit } from "./fit";
import { organisationsOf } from "./organisations";
import { pushPlatformVersion, readPlatformVersion, searchPlatforms } from "./platforms";
import { checkWorkflow, explore, forkWorkflow, ownerWorkflows, pushVersion, readVersion } from "./registry";
import { pushSystemVersion } from "./systems";
import { comparePath, compareVersions, comparisonAnswer, countsOf } from "./compare";
import { userIdForSecret } from "./tokens";
import { renamedTo, savedNotice, setUsername } from "./usernames";
import { viewerFor, type Viewer } from "./viewer";

type Person = NonNullable<Viewer>;

export const resourceMetadataUrl = () => ownUrl("/.well-known/oauth-protected-resource/mcp");

// A 401 that tells an MCP client where to start signing in (RFC 9728).
function challenge(message: string, error?: { code: string; description: string }) {
  const params = [`resource_metadata="${resourceMetadataUrl()}"`];
  if (error) params.push(`error="${error.code}"`, `error_description="${error.description}"`);
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32001, message }, id: null },
    { status: 401, headers: { "WWW-Authenticate": `Bearer ${params.join(", ")}` } },
  );
}

const SIGN_IN = `Sign in to use the AWML registry: connect with OAuth, or send a registry token from ${ownUrl("/settings/tokens")} as Authorization: Bearer <token>.`;

// The user an OAuth access token acts as: a JWT this registry signed for /mcp,
// sender-bound when the client used DPoP. Null when it is not one.
async function oauthUserId(req: Request, authorization: { scheme: "Bearer" | "DPoP"; token: string }) {
  const auth = await getAuth();
  const { baseURL, internalAdapter } = await auth.$context;
  try {
    const payload = await verifyJwsAccessToken(authorization.token, {
      jwksFetch: async () => (await auth.api.getJwks()) as JSONWebKeySet,
      jwksCacheKey: auth,
      verifyOptions: { issuer: baseURL, audience: mcpUrl(), typ: "at+jwt", requiredClaims: ["sub", "azp"] },
    });
    await enforceDpopBinding({
      payload,
      authorization,
      proofJwt: req.headers.get("dpop"),
      method: req.method,
      url: req.url,
      replayStore: createDpopReplayStore(internalAdapter),
    });
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch (error) {
    // A token that is not a JWT at all makes jose throw a TypeError.
    if (error instanceof jose.JOSEError || error instanceof TypeError || isDpopBindingError(error)) return null;
    throw error;
  }
}

// Who is calling: the user of a registry token or of an OAuth access token.
// Anything else is answered with a 401, so a client that connects without a
// token learns at once where to sign in.
async function caller(req: Request): Promise<{ person: Person; authInfo: AuthInfo } | Response> {
  const authorization = parseAccessTokenAuthorization(req.headers.get("authorization"));
  if (!authorization?.token) return challenge(SIGN_IN);
  const invalid = () =>
    challenge(SIGN_IN, { code: "invalid_token", description: "The token is not valid. Sign in again." });
  if (authorization.scheme === "Unknown") return invalid();
  const db = await getDb();
  const userId =
    authorization.scheme === "Bearer" && authorization.token.startsWith("awml_")
      ? await userIdForSecret(db, authorization.token)
      : await oauthUserId(req, authorization as { scheme: "Bearer" | "DPoP"; token: string });
  const person = userId ? await viewerFor(db, userId) : null;
  if (!person) return invalid();
  return { person, authInfo: { token: authorization.token, clientId: "awml", scopes: [], extra: { person } } };
}

const answer = (text: string, data?: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text }],
  ...(data ? { structuredContent: data } : {}),
});
const refused = (errors: string[]): CallToolResult => ({ content: [{ type: "text", text: errors.join("\n") }], isError: true });
const NOT_FOUND = refused(["Not found."]);

const page = (owner: string, slug: string) => ownUrl(`/${owner}/${slug}`);

const workflowFile = z
  .string()
  .optional()
  .describe('The workflow\'s one AWML 0.11 file (awml: "0.11"), as YAML text: its design and any implementations');
// The fields of AWML 0.3's pair, kept so a client that still sends them hears
// how to convert. A 0.11 file sent alone as security is taken as the workflow.
const legacyFile = (view: string) =>
  z
    .string()
    .optional()
    .describe(`Not used: AWML 0.3's ${view} view, which the registry no longer takes. Send the 0.11 file as workflow.`);
const owner = z
  .string()
  .describe(
    "A username or an organisation's slug, as in <registry>/owner/slug. A username its person has since changed leads to their current one",
  );

// The name an owner goes by now: a username its person gave up, while no
// person or organisation holds it, leads to the one they took, as the old
// addresses on the website and the API do. The tool then checks access under
// that name, so following an old name shows nobody anything more.
const current = async (db: Db, name: string) => (await renamedTo(db, name)) ?? name;

// owner/slug or owner/slug@version, with its owner as current gives it.
async function currentRef(db: Db, ref: string) {
  const at = ref.indexOf("/");
  return at > 0 ? `${await current(db, ref.slice(0, at))}${ref.slice(at)}` : ref;
}

const slug = z.string().describe("The workflow's slug: lowercase letters, digits and single hyphens");

type Listed = { owner: string; slug: string; title: string; visibility?: string; updatedAt: Date };
const listing = (rows: Listed[]) => {
  const workflows = rows.map((w) => ({ ...w, updatedAt: w.updatedAt.toISOString(), url: page(w.owner, w.slug) }));
  const text = workflows.length
    ? workflows
        .map((w) => `${w.owner}/${w.slug}${w.visibility ? ` (${w.visibility})` : ""}: ${w.title}. ${w.url}`)
        .join("\n")
    : "No workflows.";
  return answer(text, { workflows });
};

const platformPage = (owner: string, slug: string, number?: number) =>
  ownUrl(`/${owner}/platforms/${slug}${number === undefined ? "" : `/v/${number}`}`);

// Each part's fit, as `awml fit --parts` says it: the platforms that hold
// each part and why each other doesn't, then each option with where each
// part may go in it, and beside an option of several platforms, that whether
// its parts can reach each other isn't judged.
function partsText(parts: PartsFit) {
  const lines = ["Each part alone:"];
  for (const p of parts.parts)
    lines.push(
      `${p.part}: held by ${p.platforms.length ? naturalList(p.platforms) : "none"}` +
        p.reasons.map((r) => `; not by ${r.platform}: ${r.reasons.join("; ")}`).join(""),
    );
  const unheld = parts.parts.filter((p) => p.platforms.length === 0).map((p) => p.part);
  if (unheld.length) lines.push(`No option: ${naturalList(unheld)} ${unheld.length === 1 ? "is" : "are"} held by no platform.`);
  for (const o of parts.options)
    lines.push(
      `Option: ${naturalList(o.platforms)}: ${o.placement.map((p) => `${p.part} on ${p.platforms.join(" or ")}`).join(", ")}` +
        (o.note ? `. ${o.note}` : ""),
    );
  return lines;
}

function fitText(fit: Fit) {
  if (fit.gaps.length) return ["The workflow doesn't say all the fit needs:", ...fit.gaps].join("\n");
  const lines = fit.workflow ? [`${fit.workflow.owner}/${fit.workflow.slug} v${fit.workflow.number}:`] : [];
  if (fit.implementation !== null) lines.push(`The implementation ${fit.implementation}, block by block:`);
  if (!fit.results.length) lines.push("No platforms to fit against.");
  for (const r of fit.results) {
    const where =
      "block" in r ? (r.platform === null ? r.block : `${r.block} on ${r.platform} v${r.number}`) : `${r.platform} v${r.number}`;
    if ("block" in r && !r.judged) lines.push(`${r.block} isn't judged: it names no platform`);
    else if (r.fits) lines.push(`${where} fits${Object.keys(r.models).length ? `: ${mayUse(r.models)}` : ""}`);
    else lines.push(`${where} doesn't fit: ${r.reasons.join("; ")}`);
  }
  if (fit.parts && fit.results.length) lines.push(...partsText(fit.parts));
  return lines.join("\n");
}

function server(person: Person) {
  const s = new McpServer(
    { name: "awml-registry", version: "1.0.0" },
    {
      instructions:
        "The AWML registry stores and draws AWML 0.11 workflows, each one file holding its design and any " +
        "implementations, and the platforms they can run on. It refuses an invalid file, and keeps a drawing with " +
        "errors, drawing its errors, the lines that break a rule, in red. Use check to find mistakes and errors in a workflow's file, " +
        "publish to save a new version of owner/slug, fork_workflow to copy a public one into an owner of yours, " +
        "get to read one, compare to see what changed between two of its versions, list for an " +
        "owner's workflows and search for public ones. Use search_platforms and get_platform to find platforms and " +
        "read their descriptions and install recipes, add_platform to save one, and fit_workflow to find where a " +
        "workflow can run. Use publish_system to save a system, several workflows seen together. Use set_username to change the signed-in person's own username. Every call acts as the " +
        "signed-in person.",
    },
  );

  s.registerTool(
    "check",
    {
      title: "Check a workflow",
      description:
        "Check an AWML 0.11 workflow's file with the registry's AWML engine, the same check `awml check` runs. Gives its mistakes, which make the file invalid, so that publish refuses it, and its errors, the lines that break a rule, which its drawing draws red and publish saves all the same; or none of either. Saves nothing. The registry takes only AWML 0.11: upgrade an older file with `awml convert workflow.yaml > upgraded.yaml` first.",
      inputSchema: z.object({ workflow: workflowFile, security: legacyFile("security"), platform: legacyFile("platform") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ workflow, security, platform }) => {
      const checked = await checkWorkflow({ workflow, security, platform });
      if (!checked.ok) return refused(checked.errors);
      const { mistakes, errors } = checked;
      const said: string[] = [];
      if (mistakes.length)
        said.push(
          `${mistakes.length} ${mistakes.length === 1 ? "mistake" : "mistakes"}, so the file is invalid and the registry refuses it:\n${mistakes.join("\n")}`,
        );
      else said.push("No mistakes.");
      if (errors.length)
        said.push(
          `${errors.length} ${errors.length === 1 ? "error" : "errors"}, lines that break a rule, which its drawing draws red` +
            (mistakes.length ? ":" : "; the registry saves it all the same:") +
            `\n${errors.join("\n")}`,
        );
      return answer(said.join(mistakes.length ? "\n" : " "), { mistakes, errors });
    },
  );

  s.registerTool(
    "publish",
    {
      title: "Publish a workflow",
      description:
        "Save a new version of the workflow owner/slug from its one AWML 0.11 file. The file is checked first and refused if it is invalid, with the mistakes that make it so, and an older AWML is refused: upgrade it with `awml convert workflow.yaml > upgraded.yaml` first. A drawing with errors, lines that break a rule such as untrusted text reaching an outside action with nothing to stop it, is valid: it is saved, and its page draws the errors red. The owner is your own username or an organisation you belong to. The first version sets whether the workflow is public or private. A private one on your own account is seen by you alone; one on an organisation's, by its members. A part's ref to a file alongside, such as shopping.yaml#list, is saved as owner/shopping#list, so publish each file under its name without .yaml; a public workflow may refer only to public ones. Gives the workflow's page, the new version number, each ref rewritten, and each warning and each error AWML gave, by its check's id; neither ever refuses a push.",
      inputSchema: z.object({
        owner,
        slug,
        workflow: workflowFile,
        security: legacyFile("security"),
        platform: legacyFile("platform"),
        visibility: z
          .enum(["public", "private"])
          .optional()
          .describe("Only for the first version. Default public. Private on your own account is seen by you alone."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ owner, slug, workflow, security, platform, visibility }) => {
      const db = await getDb();
      const pushed = await pushVersion(db, person, await current(db, owner), slug, { workflow, security, platform, visibility });
      if (!pushed.ok) return refused(pushed.errors);
      const url = page(pushed.owner, pushed.slug);
      const rewrote = pushed.rewrites.map((r) => `\nRewrote the ref of part ${r.part} from ${r.from} to ${r.to}.`);
      const warned = pushed.warnings.map((w) => `\nWarning, ${w.check}: ${w.message}`);
      const erred = pushed.errors.map((e) => `\nError, ${e.check}: ${e.message}`);
      return answer(
        `Saved version ${pushed.number} of ${pushed.owner}/${pushed.slug}: ${url}${rewrote.join("")}${warned.join("")}${erred.join("")}`,
        {
          owner: pushed.owner,
          slug: pushed.slug,
          number: pushed.number,
          url,
          rewrites: pushed.rewrites,
          warnings: pushed.warnings,
          errors: pushed.errors,
        },
      );
    },
  );

  s.registerTool(
    "fork_workflow",
    {
      title: "Fork a workflow",
      description:
        "Copy one version of a public workflow, owner/slug, into your own account or an organisation you belong to, as version 1 of a new workflow there. The file is copied unchanged, and the fork's page says where it came from. Only public workflows can be forked. Gives the fork's page and version number.",
      inputSchema: z.object({
        owner,
        slug,
        version: z.number().int().positive().optional().describe("The version to copy. Default: the latest."),
        to_owner: owner.describe("Where the fork goes: your own username or an organisation you belong to"),
        to_slug: slug.optional().describe("The fork's slug. Default: the original's"),
        visibility: z.enum(["public", "private"]).optional().describe("Default public. Private on your own account is seen by you alone."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ owner, slug, version, to_owner, to_slug, visibility }) => {
      const db = await getDb();
      const forked = await forkWorkflow(db, person, await current(db, owner), slug, {
        owner: await current(db, to_owner),
        slug: to_slug,
        version,
        visibility,
      });
      if (!forked.ok) return refused(forked.errors);
      const url = page(forked.owner, forked.slug);
      return answer(`Forked ${owner}/${slug} to ${forked.owner}/${forked.slug}: ${url}`, {
        owner: forked.owner,
        slug: forked.slug,
        number: forked.number,
        url,
      });
    },
  );

  s.registerTool(
    "compare",
    {
      title: "Compare two versions of a workflow",
      description:
        "What changed between two versions of a workflow, as `awml diff` says: the parts, scopes, notes and lines " +
        "added, removed and changed, the errors new and fixed, and the file's unified diff. `from` defaults to the " +
        "version before `to`. Gives the comparison's page as url, to show the change to a person.",
      inputSchema: z.object({
        owner,
        slug,
        from: z.number().int().positive().optional().describe("The older version. Default: the one before `to`."),
        to: z.number().int().positive().describe("The newer version."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ owner, slug, from, to }) => {
      const db = await getDb();
      const compared = await compareVersions(db, person, await current(db, owner), slug, { from: from ?? to - 1, to });
      if (!compared) return NOT_FOUND;
      if ("refused" in compared) return refused([compared.refused]);
      if ("unreadable" in compared) return refused([compared.unreadable]);
      const v = compared.to;
      const url = ownUrl(comparePath(v.owner, v.slug, compared.from.number, v.number));
      const [older, newer] = await Promise.all([engine.graph(compared.files.from), engine.graph(compared.files.to)]);
      const c = countsOf(compared.diff, { older: graphOf(older), newer: graphOf(newer) });
      const said = [
        `${c.added} ${c.added === 1 ? "part" : "parts"} added, ${c.changed} changed, ${c.removed} removed`,
        `${c.linesAdded} ${c.linesAdded === 1 ? "line" : "lines"} added, ${c.linesChanged} changed, ${c.linesRemoved} removed`,
        ...(c.scopesRemoved ? [`${c.scopesRemoved} ${c.scopesRemoved === 1 ? "scope" : "scopes"} removed`] : []),
        ...(c.notesRemoved ? [`${c.notesRemoved} ${c.notesRemoved === 1 ? "note" : "notes"} removed`] : []),
        `${c.newErrors} new ${c.newErrors === 1 ? "error" : "errors"}, ${c.fixed} fixed`,
      ];
      return answer(
        `${v.title}: ${v.owner}/${v.slug}, version ${compared.from.number} to ${v.number}: ${said.join("; ")}. ${url}\n\n${compared.diff.file}`,
        comparisonAnswer(compared, url),
      );
    },
  );

  s.registerTool(
    "get",
    {
      title: "Read a workflow",
      description:
        "Read a workflow's YAML files, its check result and its summary: the latest version, or the version given.",
      inputSchema: z.object({
        owner,
        slug,
        version: z.number().int().positive().optional().describe("A version number. Default: the latest."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ owner, slug, version }) => {
      const db = await getDb();
      const v = await readVersion(db, person, await current(db, owner), slug, version ?? "latest");
      if (!v) return NOT_FOUND;
      const url = version === undefined ? page(v.owner, v.slug) : ownUrl(`/${v.owner}/${v.slug}/v/${v.number}`);
      const versions = v.versions.map((x) => x.number);
      const files = Object.entries(v.files).map(([view, yaml]) => `${view}.yaml:\n${yaml}`);
      const text = [
        `${v.title}: ${v.owner}/${v.slug}, version ${v.number} of ${versions[0]}, ${v.visibility}. ${url}`,
        ...files,
        `Summary: ${JSON.stringify(v.summary)}`,
      ].join("\n\n");
      return answer(text, {
        owner: v.owner,
        slug: v.slug,
        title: v.title,
        visibility: v.visibility,
        number: v.number,
        versions,
        url,
        pushedAt: v.pushedAt.toISOString(),
        pushedBy: v.pushedBy,
        files: v.files,
        check: v.check,
        summary: v.summary,
      });
    },
  );

  s.registerTool(
    "list",
    {
      title: "List workflows",
      description:
        "List an owner's workflows that you may see: public ones, and private ones of organisations you belong to. With no owner, lists your own workflows and your organisations'.",
      inputSchema: z.object({ owner: owner.optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ owner }) => {
      const db = await getDb();
      const owners = owner
        ? [await current(db, owner)]
        : [person.username, ...(await organisationsOf(db, person.id)).map((o) => o.slug)];
      const rows: Listed[] = [];
      for (const o of owners) {
        const found = await ownerWorkflows(db, person, o);
        if (!found) return NOT_FOUND;
        rows.push(...found.workflows.map((w) => ({ owner: found.owner.slug, ...w })));
      }
      return listing(rows);
    },
  );

  s.registerTool(
    "search",
    {
      title: "Search public workflows",
      description: "Search the public gallery by title, newest first. With no query, gives the newest public workflows.",
      inputSchema: z.object({ query: z.string().optional().describe("Words in the title") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query }) => {
      const found = await explore(await getDb(), query ?? "");
      return listing(found.map(({ owner, slug, title, updatedAt }) => ({ owner, slug, title, updatedAt })));
    },
  );

  const platformSlug = z.string().describe("The platform's slug: lowercase letters, digits and single hyphens");

  s.registerTool(
    "search_platforms",
    {
      title: "Search platforms",
      description:
        "Search the platforms you may see by words in their label or slug, newest first: public platforms, your own private ones, and the private ones of organisations you belong to. With no query, gives them all.",
      inputSchema: z.object({ query: z.string().optional().describe("Words in the label or slug") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query }) => {
      const found = await searchPlatforms(await getDb(), person, query ?? "");
      const platforms = found.map((p) => ({ ...p, updatedAt: p.updatedAt.toISOString() }));
      const text = platforms.length
        ? platforms.map((p) => `${p.owner}/${p.slug} (${p.visibility}): ${p.label}`).join("\n")
        : "No platforms.";
      return answer(text, { platforms });
    },
  );

  s.registerTool(
    "get_platform",
    {
      title: "Read a platform",
      description:
        "Read a platform's description (AWML's platform description, as YAML) and its install recipe (Markdown steps an agent follows to install a workflow there), the latest version or the version given.",
      inputSchema: z.object({
        owner,
        slug: platformSlug,
        version: z.number().int().positive().optional().describe("A version number. Default: the latest."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ owner, slug, version }) => {
      const db = await getDb();
      const p = await readPlatformVersion(db, person, await current(db, owner), slug, version ?? "latest");
      if (!p) return NOT_FOUND;
      const versions = p.versions.map((x) => x.number);
      const text = [
        `${p.label}: platform ${p.owner}/${p.slug}, version ${p.number} of ${versions[0]}, ${p.visibility}.`,
        `description.yaml:\n${p.description}`,
        p.recipe === null ? "No install recipe." : `recipe.md:\n${p.recipe}`,
      ].join("\n\n");
      return answer(text, {
        owner: p.owner,
        slug: p.slug,
        label: p.label,
        visibility: p.visibility,
        number: p.number,
        versions,
        url: platformPage(p.owner, p.slug, version === undefined ? undefined : p.number),
        pushedAt: p.pushedAt.toISOString(),
        pushedBy: p.pushedBy,
        description: p.description,
        recipe: p.recipe,
      });
    },
  );

  s.registerTool(
    "add_platform",
    {
      title: "Add a platform",
      description:
        "Save a new version of the platform owner/slug from its description, and its install recipe if it has one. The description is checked first and refused if it has mistakes. A recipe says what to create, where each secret goes, how to schedule the triggers and how to check the workflow runs; it must never hold a secret itself. The owner is your own username or an organisation you belong to. The first version sets whether the platform is public or private: a private one on your own account is seen by you alone, and one of an organisation's by its members. Gives the platform's page and the new version number.",
      inputSchema: z.object({
        owner,
        slug: platformSlug,
        description: z
          .string()
          .describe(
            'The platform description, as YAML: awml (which must be "0.11"), platform, off_for_up_to, steps, agents, calls, holds. The platform id may be owner/platforms/slug, this platform\'s own address, so that blocks can name it',
          ),
        recipe: z.string().optional().describe("The install recipe, as Markdown. Never a secret."),
        visibility: z
          .enum(["public", "private"])
          .optional()
          .describe("Only for the first version. Default public."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ owner, slug, description, recipe, visibility }) => {
      const db = await getDb();
      const pushed = await pushPlatformVersion(db, person, await current(db, owner), slug, { description, recipe, visibility });
      if (!pushed.ok) return refused(pushed.errors);
      const url = platformPage(pushed.owner, pushed.slug);
      return answer(`Saved version ${pushed.number} of the platform ${pushed.owner}/${pushed.slug}: ${url}`, {
        owner: pushed.owner,
        slug: pushed.slug,
        number: pushed.number,
        url,
      });
    },
  );

  s.registerTool(
    "publish_system",
    {
      title: "Publish a system",
      description:
        "Save a new version of the system owner/systems/slug: several workflows given to the engine together, which the registry draws as one map, checks together and fits together. Each member, as owner/slug, follows that workflow's latest version. The owner is your own username or an organisation you belong to, and a member must be a workflow the owner may see: a public one of any owner, the owner's own, and for a person, the private ones of their organisations. So an organisation's system holds only its own workflows and public ones. Another owner's public workflow may be a member, read-only; to change one, fork it and put the fork in the system. The first version sets whether the system is public or private. A public system may hold private workflows: anyone who may not see one sees only that the system has it. Gives the system's page and the new version number.",
      inputSchema: z.object({
        owner,
        slug: z.string().describe("The system's slug: lowercase letters, digits and single hyphens"),
        title: z.string().describe("The system's title"),
        description: z.string().optional().describe("What the system is for, as Markdown"),
        members: z.array(z.string()).describe("The workflows in it, each as owner/slug, at least one, each once"),
        visibility: z
          .enum(["public", "private"])
          .optional()
          .describe("Only for the first version. Default public. Private on your own account is seen by you alone."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ owner, slug, title, description, members, visibility }) => {
      const db = await getDb();
      const pushed = await pushSystemVersion(db, person, await current(db, owner), slug, { title, description, members, visibility });
      if (!pushed.ok) return refused(pushed.errors);
      const url = ownUrl(`/${pushed.owner}/systems/${pushed.slug}`);
      return answer(`Saved version ${pushed.number} of the system ${pushed.owner}/systems/${pushed.slug}: ${url}`, {
        owner: pushed.owner,
        slug: pushed.slug,
        number: pushed.number,
        url,
      });
    },
  );

  s.registerTool(
    "fit_workflow",
    {
      title: "Find where a workflow can run",
      description:
        "Judge a workflow against platforms with the AWML engine, as `awml fit` does: for each platform, whether the workflow's design fits, every reason it doesn't, and the companies each AI step may use there. With an implementation, as `awml fit --implementation` does, judges that implementation's placement instead, each block against the platform whose description it names: by the description's id, or by the platform's address, owner/platforms/slug. With parts, as `awml fit --parts` does, also judges each trigger, step that runs on a platform, context and connector of the design on its own, giving the platforms that can hold it and why each other can't, and every option: each set of the platforms that between them hold every part with none to spare, smallest first, with where each part may go in it. Parts are judged one by one, so whether the parts of an option on several platforms can reach each other isn't judged yet (awml#107), and each such option says so in its note. Name the workflow as owner/slug or owner/slug@version, or send its AWML 0.11 file as YAML. A drawing with errors is fitted, and an invalid file refused. Name the platforms as owner/slug or owner/slug@version, or leave them out to fit against every platform you may see. When the workflow doesn't say all the fit needs, gives the gaps instead.",
      inputSchema: z.object({
        workflow: z.string().optional().describe("owner/slug or owner/slug@version"),
        file: z.string().optional().describe("The workflow's AWML 0.11 file, as YAML, in place of a workflow"),
        security: legacyFile("security"),
        implementation: z.string().optional().describe("The id of one of the workflow's implementations, to judge its placement"),
        platforms: z.array(z.string()).optional().describe("Platforms as owner/slug or owner/slug@version. Default: every one you may see."),
        parts: z
          .boolean()
          .optional()
          .describe(
            "Also judge each part of the design on its own, and give every option of platforms that holds them all. Not with implementation. At most 8 platforms and a design of 80 parts, each id at most 64 characters.",
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ workflow, file, security, implementation, platforms, parts }) => {
      const db = await getDb();
      const fitted = await fitWorkflow(db, person, {
        workflow: workflow === undefined ? undefined : await currentRef(db, workflow),
        file,
        security,
        implementation,
        platforms: platforms && (await Promise.all(platforms.map((p) => currentRef(db, p)))),
        parts,
      });
      if (!fitted.ok) return refused(fitted.errors);
      return answer(fitText(fitted.fit), fitted.fit);
    },
  );

  s.registerTool(
    "set_username",
    {
      title: "Set your username",
      description:
        "Change your own username, the name in the address of your page and of your workflows and platforms, as in <registry>/username/slug. It follows the rules of an organisation's slug: 1 to 40 lowercase letters, digits and single hyphens, not reserved, and not taken by a person or an organisation. Your workflows and platforms move with you, and links to your old name redirect to the new one until someone else takes it. Gives your new username, the old one and your page.",
      inputSchema: z.object({
        username: z.string().describe("The new username: lowercase letters, digits and single hyphens"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ username }) => {
      const saved = await setUsername(await getDb(), person.id, username);
      if (!saved.ok) return refused(saved.errors);
      return answer(savedNotice(saved), { username: saved.username, previous: saved.previous, url: ownUrl(`/${saved.username}`) });
    },
  );

  return s;
}

const handler = createMcpHandler(({ authInfo }) => server(authInfo?.extra?.person as Person));

export async function handleMcp(req: Request): Promise<Response> {
  const who = await caller(req);
  if (who instanceof Response) return who;
  return handler.fetch(req, { authInfo: who.authInfo });
}
