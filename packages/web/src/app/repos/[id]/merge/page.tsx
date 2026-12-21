import { features } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { ReadyToMergeTable } from "@/components/merge/ReadyToMergeTable";

export const dynamic = "force-dynamic";

/** Passing tasks: the branch and commit their verification passed on, ready for the user to merge. */
export default async function MergePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(features(id));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const ready = loaded.filter((f) => f.state === "passing");

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Ready to merge"
        description="Tasks whose verification passed on this branch and commit. Merge them by hand."
      />
      <ReadyToMergeTable rows={ready} />
    </div>
  );
}
