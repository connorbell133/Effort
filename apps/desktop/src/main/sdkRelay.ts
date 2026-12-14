import { createInterface } from "node:readline";
import { createClient, EngineError } from "@effort/client-ts";
import type { RelayOptions } from "./serve.ts";

/** The desktop owns the stdio relay. The relay can connect to an engine that outlives the app. */
export const sdkRelay = {
  error: EngineError,
  connect({ start, onEvent, onPatch, onState }: RelayOptions) {
    return createClient({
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
