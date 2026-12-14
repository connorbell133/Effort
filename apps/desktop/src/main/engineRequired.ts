/** A client cannot authorize a workflow that the selected engine does not support. */
export async function engineRequired(): Promise<never> {
  throw new Error("This action needs a connected Effort engine that supports it. Start or update the engine and try again.");
}
