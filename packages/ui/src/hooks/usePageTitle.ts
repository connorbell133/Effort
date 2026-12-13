import { useEffect } from "react";

import { sampleData } from "../lib/api";
import { countedTitle } from "../lib/notifications.logic";

// The page's title and the Needs you count are set apart (pages, notifications) and shown together: "(3) Effort".
let base = document.title;
let count = 0;
const apply = () => void (document.title = countedTitle(base, count));

/** The Needs you count in front of the tab title; 0 drops it. */
export function setTitleCount(n: number) {
  count = n;
  apply();
}

/** The window title as t3code builds it: the page's names, then the app's ("orchestrator · Mac app · Effort"). */
export function usePageTitle(...parts: Array<string | null | undefined>) {
  const title = [sampleData ? "Sample data" : null, ...parts, "Effort"].filter(Boolean).join(" · ");
  useEffect(() => {
    const before = base;
    base = title;
    apply();
    return () => {
      base = before;
      apply();
    };
  }, [title]);
}
