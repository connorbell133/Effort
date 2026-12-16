import { createInterface } from "node:readline";
import { createClient, EngineError, type ClientOptions } from "@effort/client-ts";
import type { Patch } from "@effort/ui/bridge";
import type { engineRelay } from "./cli.ts";

export type RelayOptions = Pick<ClientOptions, "onEvent" | "onState"> & {
  start: typeof engineRelay;
  onPatch?: (patch: Patch) => void;
};

/** The desktop owns the stdio relay. The relay can connect to an engine that outlives the app. */
export const sdkRelay = {
  error: EngineError,
  connect({ start, onEvent, onPatch, onState }: RelayOptions) {
    return createClient({
      // The desktop's users act through the app's controls, so refusals are worded for them, not for the CLI.
      audience: "app",
      onEvent,
      onPatch: patch => onPatch?.(patch as Parameters<NonNullable<typeof onPatch>>[0]),
      onState,
      connect(receiver) {
        const relay = start();
        const input = relay.stdin!;
        const output = createInterface({ input: relay.stdout! });
        relay.on("error", () => {}); // close also follows a failed spawn
        input.on("error", () => {}); // close settles any in-flight write
        output.on("error", () => {});
        output.on("line", receiver.line);
        relay.once("close", () => {
          output.close();
          receiver.closed();
        });
        return {
          write(line) {
            if (!input.writable) throw Error("Effort relay closed");
            input.write(line);
          },
          close() {
            output.close();
            input.end();
          },
        };
      },
    });
  },
};
