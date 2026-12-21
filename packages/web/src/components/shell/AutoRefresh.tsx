"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-renders the current route's server components every `intervalMs` while the tab is visible.
 * A hidden tab skips the refreshes and gets one as soon as it is shown again. Renders nothing.
 */
export function AutoRefresh({ intervalMs = 3000 }: { intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden";
    const timer = setInterval(() => {
      if (!hidden()) router.refresh();
    }, intervalMs);
    const onVisibility = () => {
      if (!hidden()) router.refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, intervalMs]);
  return null;
}
