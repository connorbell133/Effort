import { canUseLegacyPath, serveLink, type RexEvent } from "../../../../engine/node/src/node/engineClient.ts";
import type { engineRelay } from "./cli.ts";

export { canUseLegacyPath, serveLink, type RexEvent };

export type RelayOptions = Pick<Parameters<typeof serveLink>[0], "onEvent" | "onPatch" | "onState">
  & { start: typeof engineRelay };
export type RelayClient = Pick<ReturnType<typeof serveLink>, "start" | "stop" | "up" | "ready" | "requestEngine">;
