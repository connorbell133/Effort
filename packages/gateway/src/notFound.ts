/**
 * Reads of something this host does not have (a stale or mistyped link): the HTTP bridge answers them 404 with
 * code "not_found", so a client can tell a missing session from a broken engine (EFT-263).
 */
export class NotFoundError extends Error {
  readonly code = "not_found";
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NotFoundError";
  }
}

/**
 * The engine names a Rex session that is not there, or a block no session has, this way (core.ts sessionId), and a
 * name with no effort config, such as a plain Rex session asked for its project, this way (launch.ts selectedOwner,
 * EFT-276).
 */
const MISSING_SESSION = /\bno (?:Rex session|configured effort) named\b|\bno Rex session has block\b/;

/** True for an error that means the thing asked for is not on this host. */
export function isNotFound(error: unknown): boolean {
  if (error instanceof NotFoundError || (error as { name?: unknown } | null)?.name === "NotFoundError") return true;
  return MISSING_SESSION.test((error as { message?: unknown } | null)?.message as string ?? "");
}

type PortfolioRow = { name?: unknown; session?: unknown };

/**
 * After a read of `effort` failed: rethrow it as not found when this host has no effort or Rex session by that
 * name, else rethrow it as it was. The portfolio is only asked after a failure, so a working read costs nothing.
 */
export async function missingEffort(effort: string, error: unknown, portfolio: () => Promise<readonly PortfolioRow[]>): Promise<never> {
  if (isNotFound(error)) throw error;
  let known = true;
  try {
    known = (await portfolio()).some(row => row.name === effort || row.session === effort);
  } catch {
    // Unknown: keep the read's own error.
  }
  if (known) throw error;
  throw new NotFoundError(`No effort or Rex session named ${effort} on this host.`, { cause: error });
}
