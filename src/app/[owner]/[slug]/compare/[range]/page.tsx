import { CompareView } from "@/components/CompareView";
import { loadComparison } from "../../load";

// What changed between two versions of a workflow (#141), /{owner}/{slug}/compare/{m}...{n}.
export default async function ComparePage({ params }: { params: Promise<{ owner: string; slug: string; range: string }> }) {
  const { owner, slug, range } = await params;
  return <CompareView {...await loadComparison(owner, slug, range)} />;
}
