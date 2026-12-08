// Ported from t3code apps/web/src/routes/_chat.index.tsx: instead of starting a draft in the most recent
// project, it opens the most recently active live effort.
import { Navigate, createFileRoute } from "@tanstack/react-router";

import { NoActiveThreadState } from "../components/NoActiveThreadState";
import { useEfforts } from "../lib/api";

function ChatIndexRouteView() {
  const efforts = useEfforts();
  if (!efforts) return null;
  const live = efforts
    .filter((e) => e.live)
    .toSorted((a, b) => (b.last_activity ?? "").localeCompare(a.last_activity ?? ""))[0];
  if (live) return <Navigate to="/$host/$effort" params={{ host: live.host, effort: live.name }} replace />;
  return <NoActiveThreadState />;
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
