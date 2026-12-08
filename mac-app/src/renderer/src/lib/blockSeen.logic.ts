// Pure rules for a block row's status beside Rex's state: a send shows Working at once, and Done means "finished
// since you last looked" (t3code's unread), so a finished chat you have read shows nothing.

/** How long a send shows Working when Rex has not reported anything since. */
export const SENT_FOR_MS = 60_000;

const ms = (iso: string | null) => (iso ? Date.parse(iso) : 0);

/** Sent `sentAt` and Rex has said nothing newer yet: show Working. */
export const sentPending = (since: string | null, sentAt: number | undefined, now: number) =>
  sentAt !== undefined && now - sentAt < SENT_FOR_MS && ms(since) < sentAt;

/** Done with activity after the last visit: unread. */
export const unread = (since: string | null, visitedAt: number | undefined) => ms(since) > (visitedAt ?? 0);
