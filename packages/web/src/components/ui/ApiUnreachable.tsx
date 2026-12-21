import { PlugZap } from "lucide-react";
import { EmptyState } from "./EmptyState";

/**
 * Inline notice for a page whose API call could not connect (an ApiUnreachableError's `url`).
 * The shell's AutoRefresh re-renders the page every 3 seconds, so it recovers on its own.
 */
export function ApiUnreachable({ url }: { url: string }) {
  return (
    <EmptyState icon={<PlugZap />} title="API unreachable">
      <p>Nothing answered at</p>
      <code className="mt-1 block break-all font-mono text-[12px] text-fg/80">{url}</code>
      <p className="mt-2">This page retries every 3 seconds.</p>
    </EmptyState>
  );
}
