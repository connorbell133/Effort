import { useEffect } from "react";
import type { LeadRoute } from "../../../shared/projectOpen";
import { api, everything, useLiveState } from "./api";
import { refreshChat, type ChatState } from "./chat";
import type { OpenTrace } from "./projectOpening";

export function useLeadChannel(route: LeadRoute | null, project: string | null, history: ChatState, trace?: OpenTrace) {
  const key = route && project ? JSON.stringify([project, route.host, route.effort, route.block]) : null;
  const state = useLiveState(key && api.leadBinding ? key : null,
    () => api.leadBinding!(route!.effort, route!.block, project!),
    { everyMs: 4000, onFocus: true, onChange: c => !!c.setup || everything(c) || c.block === route?.block || c.effort === route?.effort });
  const live = state.value;
  const bound = !!live && !state.error && live.project === project && live.effort === route?.effort && live.block === route.block;
  const writable = bound && !history.error && history.binding?.block === live.block &&
    history.binding.session === live.session && history.binding.kind === live.kind ? live : null;
  useEffect(() => {
    if (bound && !writable) void refreshChat(live.block);
  }, [bound, live?.session, !!writable]);
  useEffect(() => {
    if (bound) trace?.mark("transport-bound");
    if (writable) trace?.mark("send-writable");
  }, [bound, writable, trace]);
  return { writable, error: state.error, retry: state.retry };
}
