import { machines } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { centreUrl } from "@/lib/machines";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { Machines } from "@/components/machines/Machines";
import { addMachine, replaceKey, revokeMachine } from "./actions";

export const dynamic = "force-dynamic";

/** Global Machines page: the machines that may connect, their open connections, and their keys. */
export default async function MachinesPage() {
  const loaded = await load(machines(), { notFoundOn404: false });
  const problem = isApiProblem(loaded) ? loaded : null;

  // On an API problem <Machines> stays mounted: a refresh during an outage must not drop a key shown only once.
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Machines"
        description="Each machine connects with its own key, shared by all clients on it."
      />
      {problem ? <ApiNotice error={problem} /> : null}
      <Machines
        machines={isApiProblem(loaded) ? null : loaded}
        now={Date.now()}
        centreUrl={centreUrl()}
        actions={{ addMachine, replaceKey, revokeMachine }}
      />
    </div>
  );
}
