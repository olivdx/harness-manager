import { PlugZap, ServerCrash } from "lucide-react";
import { ApiUnreachableError } from "@/lib/api";
import type { ApiProblem } from "@/lib/load";
import { EmptyState } from "./EmptyState";

/**
 * Inline notice for a page whose API call failed, shown inside the shell instead of Next's error
 * page: "API unreachable at <url>" when nothing answered, "API error <status>: <message>" for any
 * other failure (e.g. 503 while Postgres is down). The shell's AutoRefresh re-renders the page
 * every 3 seconds, so it recovers on its own.
 */
export function ApiNotice({ error }: { error: ApiProblem }) {
  const unreachable = error instanceof ApiUnreachableError;
  return (
    <div role="status">
      <EmptyState icon={unreachable ? <PlugZap /> : <ServerCrash />} title="Can’t load this page">
        {unreachable ? (
          <p>
            API unreachable at{" "}
            <code className="mt-1 block break-all font-mono text-[12px] text-fg/80">{error.url}</code>
          </p>
        ) : (
          <p>
            API error {error.status}:{" "}
            <span className="break-words text-fg/80">{error.message}</span>
          </p>
        )}
        <p className="mt-2">This page retries every 3 seconds.</p>
      </EmptyState>
    </div>
  );
}
