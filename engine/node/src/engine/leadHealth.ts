// A project's Team Lead whose Codex conversation the daemon no longer holds (the daemon restarted under it) can't be
// sent to. Its page says so from the bridge's own check; this turns the same finding into one of the effort's
// problems, so the project dashboard's Needs you and the lead's sidebar row show it too.
import { homedir } from "node:os";
import { connect, daemonSocket } from "../adapters/harness/appserver.ts";
import { LEAD_UNREACHABLE_CAUSE, LEAD_UNREACHABLE_TITLE } from "../shared/leadUnreachable.ts";
import type { Bag } from "./core.ts";

/** The problem, in the words the Team Lead page uses. */
export const LEAD_UNREACHABLE_PROBLEM = `${LEAD_UNREACHABLE_TITLE}. ${LEAD_UNREACHABLE_CAUSE} Open the Team Lead to reconnect.`;

/** A thread's status in the Codex daemon (`thread/read`, which does not load it); null when the daemon can't say. */
export type ThreadStatus = (thread: string) => Promise<string | null>;

const THREAD_ID = /^[\w-]{1,128}$/;

export const daemonThreadStatus: ThreadStatus = async (thread) => {
  if (!THREAD_ID.test(thread)) return null;
  const c = await connect(daemonSocket(homedir()), 2000);
  if (!c) return null;
  try {
    const { thread: read } = await c.request<{ thread?: { status?: { type?: string } } }>("thread/read", { threadId: thread }, 3000);
    return read?.status?.type ?? null;
  } catch {
    return null;
  } finally {
    c.close();
  }
};

/**
 * The effort's Team Lead problem, if it has one: its active lead (the one the effort state names, started and not
 * archived) runs Codex in its block now (its foreground process, or Rex's status app without one), and the daemon reports the lead's recorded thread as not loaded. A daemon
 * that is down or does not answer is not this problem.
 */
export async function leadProblems(cfg: Bag, st: Bag, blocks: Bag[] | undefined, status: ThreadStatus = daemonThreadStatus): Promise<string[]> {
  const lead = st.project_lead;
  if (!cfg.project_lead || !lead?.block || lead.starting || lead.failed_start || st.closed || st.archived?.[lead.block]) return [];
  const log = st.transcripts?.[lead.block];
  if (log?.kind !== "codex" || typeof log.session_id !== "string") return [];
  const block = blocks?.find((b) => b.id === lead.block);
  // What runs in the block now: its foreground process, as the page's own check reads it, else Rex's status app.
  const running = String(block?.proc || block?.app || "").toLowerCase();
  if (!running.startsWith("codex")) return [];
  return (await status(log.session_id).catch(() => null)) === "notLoaded" ? [LEAD_UNREACHABLE_PROBLEM] : [];
}
