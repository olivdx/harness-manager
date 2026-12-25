"use client";

import { useEffect, useId, useRef } from "react";
import { CopyChip } from "@/components/live/CopyChip";
import { CodeBlock } from "@/components/docs/CodeBlock";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

/** Where harness-mcp looks for the centre when its configuration does not say (packages/plug/src/config.ts). */
const DEFAULT_CENTRE_URL = "http://127.0.0.1:4000";

/** A key as the server just issued it. It exists only in this card's props: closing the card forgets it. */
export function IssuedKey({
  name,
  issuedKey,
  centreUrl,
  onDone,
}: {
  name: string;
  issuedKey: string;
  centreUrl: string;
  onDone: () => void;
}) {
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => cardRef.current?.focus(), []);

  const config = JSON.stringify(
    {
      mcpServers: {
        harness: {
          command: "harness-mcp",
          env: { ...(centreUrl === DEFAULT_CENTRE_URL ? {} : { HARNESS_CENTRE_URL: centreUrl }), HARNESS_KEY: issuedKey },
        },
      },
    },
    null,
    2,
  );

  return (
    <Card
      ref={cardRef}
      role="region"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-3 p-4 text-[13px] leading-5 outline-none"
    >
      <h2 id={titleId} className="break-words text-[15px] font-medium text-fg">
        Key for {name}
      </h2>
      <p className="font-medium text-amber">This key is shown only once.</p>
      <code className="break-all rounded-lg border border-border bg-panel-2 px-3 py-2 font-mono text-[12.5px] text-fg">
        {issuedKey}
      </code>
      <div>
        <CopyChip text={issuedKey} label="Copy key" />
      </div>
      <p className="break-words text-fg/80">
        On {name}, run <code className="font-mono text-[12px]">pnpm plug:install</code> once in the harness-manager
        folder (Windows; the README has the configuration for other systems). Then add this to the client&apos;s
        settings. Claude Code reads{" "}
        <code className="font-mono text-[12px]">~/.claude.json</code>, Cursor reads{" "}
        <code className="font-mono text-[12px]">~/.cursor/mcp.json</code>. All clients on the machine use the same key.
      </p>
      <CodeBlock code={config} lang="json" />
      <div className="flex flex-wrap gap-1.5">
        <CopyChip text={config} label="Copy configuration" />
        <Button onClick={onDone}>Done</Button>
      </div>
    </Card>
  );
}
