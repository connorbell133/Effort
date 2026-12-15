// Ported from t3code apps/web/src/router.ts.
import { createRouter, type RouterHistory } from "@tanstack/react-router";

import { RouteIncidentBoundary } from "./components/IncidentBoundary";
import { routeTree } from "./routeTree.gen";

export function getRouter(history: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    context: {},
    defaultPreload: "intent",
    defaultErrorComponent: RouteIncidentBoundary,
  });
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
