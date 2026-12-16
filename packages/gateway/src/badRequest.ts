/**
 * A refusal of the request's own input: the caller's mistake, which the HTTP bridge answers 400 with code
 * "invalid_request" and the reason, so a client and the logs can tell it from a fault (EFT-302, EFT-332). Every
 * gateway check of a caller's arguments throws this, so no refusal of input can reach a client as a 500.
 */
export class BadRequest extends Error {
  readonly code = "invalid_request";
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BadRequest";
  }
}

/**
 * True for a refusal of the request's own input anywhere in the cause chain: the gateway's own BadRequest, or an
 * SDK or engine refusal of it as an invalid request (a wrong type, an unknown setting).
 */
export const isBadRequest = (error: unknown): boolean => {
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    if (e instanceof BadRequest) return true;
    const { name, code } = e as { name?: unknown; code?: unknown };
    if ((name === "EngineError" || name === "BadRequest") && code === "invalid_request") return true;
  }
  return false;
};
