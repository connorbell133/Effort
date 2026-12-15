// Ported from t3code apps/web/src/routes/_chat.tsx: thread routing is the effort/block routes below.
import { Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat")({
  component: Outlet,
});
