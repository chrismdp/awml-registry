import { getDb } from "@/db/client";
import { json, notFound, refusal, siteUrl, type Params } from "@/server/http";
import { compareVersions, comparePath, comparisonAnswer, rangeOf } from "@/server/compare";
import { oldNameRedirect } from "@/server/usernames";
import { requestViewer } from "@/server/viewer";

// What changed between two versions of a workflow (#141), `{m}...{n}`: the
// engine's diff, with `from`, `to` and the comparison's page as `url`. The
// same 404 as a missing workflow to anyone who may not see it, whatever the
// range; a 400 for a range that isn't two of its versions, the older first;
// a 422 when an old version can't be read as AWML 0.11.
export async function GET(req: Request, { params }: Params<"owner" | "slug" | "range">) {
  const { owner, slug, range } = await params;
  const moved = await oldNameRedirect(req, owner, "/api/v1/");
  if (moved) return moved;
  const asker = await requestViewer(req.headers);
  if (!asker.ok) return refusal(asker);
  const compared = await compareVersions(await getDb(), asker.viewer, owner, slug, rangeOf(range));
  if (!compared) return notFound();
  if ("refused" in compared) return json({ errors: [compared.refused] }, 400);
  if ("unreadable" in compared) return json({ errors: [compared.unreadable] }, 422);
  const { from, to } = compared;
  return json(comparisonAnswer(compared, siteUrl(req, comparePath(to.owner, to.slug, from.number, to.number))));
}
