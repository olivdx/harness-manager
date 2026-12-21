"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-renders the current route's server components every `intervalMs`. Renders nothing. */
export function AutoRefresh({ intervalMs = 3000 }: { intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [router, intervalMs]);
  return null;
}
