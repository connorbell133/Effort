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
  const result = state.error ? null : state.value;
  const target = result && ("detached" in result ? result.detached : result);
  const matches = !!target && target.project === project && target.effort === route?.effort && target.block === route.block;
  const detached = matches && result && "detached" in result ? result.detached : null;
  const live = matches && result && !("detached" in result) ? result : null;
  const bound = !!live;
  const writable = bound && !history.error && history.binding?.block === live.block &&
    history.binding.session === live.session && history.binding.kind === live.kind ? live : null;
  useEffect(() => {
    if (bound && !writable) void refreshChat(live.block);
  }, [bound, live?.session, !!writable]);
  useEffect(() => {
    if (bound) trace?.mark("transport-bound");
    if (writable) trace?.mark("send-writable");
  }, [bound, writable, trace]);
  const recovery = detached && "The current Codex daemon doesn’t hold this conversation. You can use the terminal meanwhile. " +
    "When the lead is idle, exit Codex in the same Rex block. At “Harness exited”, press Enter to resume. " +
    `If you see a shell prompt, run codex resume ${detached.session} to keep the conversation.`;
  return { writable, detached, recovery, error: state.error, retry: state.retry };
}
