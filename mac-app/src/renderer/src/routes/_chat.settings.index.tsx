import { createFileRoute, redirect } from "@tanstack/react-router";

/** /settings opens its first section, as t3code's settings route does with General. */
export const Route = createFileRoute("/_chat/settings/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/appearance", search: true, replace: true });
  },
});
