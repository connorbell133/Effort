// What Effort says when the Codex daemon no longer holds a running Team Lead's conversation: a short plain status
// first, the recovery steps only on request, and why the composer will not send. The Team Lead page and its chat use
// these words.

/** The status line, read at a glance. */
export const LEAD_UNREACHABLE_TITLE = "Team Lead can’t be reached";
/** What happened. */
export const LEAD_UNREACHABLE_CAUSE = "The current Codex daemon doesn’t hold this conversation.";
/** One line on what happened and what is kept. */
export const LEAD_UNREACHABLE_SUMMARY = `${LEAD_UNREACHABLE_CAUSE} Your history and draft are kept.`;
/** Why Send and Attach are off while the lead is unreachable. */
export const LEAD_UNREACHABLE_COMPOSER = "Messages send once the Team Lead reconnects. Your draft is kept.";

export type LeadUnreachable = { title: string; summary: string; steps: string[]; composer: string };

/** The notice for a Codex lead whose conversation `session` the daemon does not hold. */
export function leadUnreachable(session: string): LeadUnreachable {
  return {
    title: LEAD_UNREACHABLE_TITLE,
    summary: LEAD_UNREACHABLE_SUMMARY,
    steps: [
      "Meanwhile, use the Team Lead terminal: what you type there reaches the lead.",
      "When the lead is idle, exit Codex in the same Rex block.",
      `At “Harness exited”, press Enter to resume. If you see a shell prompt instead, run codex resume ${session} to keep the conversation.`,
      "Then choose Retry connection.",
    ],
    composer: LEAD_UNREACHABLE_COMPOSER,
  };
}
