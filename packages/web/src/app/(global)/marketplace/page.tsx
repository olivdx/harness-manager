import { skillSources } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { Marketplace } from "@/components/marketplace/Marketplace";
import {
  addSource,
  install,
  installAll,
  loadEntry,
  refreshSource,
  removeSource,
  uninstall,
  update,
} from "./actions";

export const dynamic = "force-dynamic";

/** Global Marketplace: skill sources, catalogs, and install actions for every agent. */
export default async function MarketplacePage() {
  const loaded = await load(skillSources(), { notFoundOn404: false });
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Marketplace" description="Skills for every agent connected to the harness." />
      <Marketplace
        sources={loaded}
        actions={{ addSource, refreshSource, removeSource, install, installAll, update, uninstall, loadEntry }}
      />
    </div>
  );
}
