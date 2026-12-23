import { secrets } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { Secrets } from "@/components/secrets/Secrets";
import { addSecret, removeSecret, updateSecret } from "./actions";

export const dynamic = "force-dynamic";

/** Global Secrets page: add, edit and delete the secrets agents can read. Values are never shown. */
export default async function SecretsPage() {
  const loaded = await load(secrets(), { notFoundOn404: false });
  const problem = isApiProblem(loaded) ? loaded : null;

  // On an API problem <Secrets> stays mounted: a refresh during an outage must not drop what is typed in its form.
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Secrets"
        description="Every agent on this machine can read these. Use tokens you can revoke."
      />
      {problem ? <ApiNotice error={problem} /> : null}
      <Secrets
        secrets={isApiProblem(loaded) ? null : loaded}
        now={Date.now()}
        actions={{ addSecret, updateSecret, removeSecret }}
      />
    </div>
  );
}
