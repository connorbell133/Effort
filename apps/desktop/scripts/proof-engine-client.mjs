import { createInterface } from "node:readline";
import { createClient } from "@effort/client-ts";

/** Only the installed tests use the raw ping. Regular operations use the public SDK. */
export function proofEngineClient({ start, onEvent, onPatch, onState, retryMs, timeoutMs = 30_000 }) {
  let wire;
  let next = Number.MAX_SAFE_INTEGER;
  const pings = new Map();

  const client = createClient({
    onEvent, onPatch, onState, retryMs, timeoutMs,
    connect(receiver) {
      const peer = start();
      const child = "stdin" in peer;
      const input = child ? peer.stdin : peer;
      const output = createInterface({ input: child ? peer.stdout : peer, crlfDelay: Infinity });
      const transport = {
        write(line) {
          if (!input?.writable) throw Error("Proof engine connection closed.");
          input.write(line);
        },
        close() {
          output.close();
          if (child) input?.end();
          else peer.destroy();
        },
      };
      wire = transport;
      peer.on("error", () => {});
      input?.on("error", () => {});
      output.on("error", () => {});
      output.on("line", line => {
        let reply;
        try { reply = JSON.parse(line); } catch { return; }
        const ping = pings.get(reply?.id);
        if (!ping) return receiver.line(line);
        pings.delete(reply.id);
        clearTimeout(ping.timer);
        if (reply.error) ping.reject(Error(reply.error));
        else ping.resolve(reply.result);
      });
      peer.once("close", () => {
        output.close();
        if (wire === transport) wire = undefined;
        for (const [id, ping] of pings) {
          if (ping.transport !== transport) continue;
          pings.delete(id);
          clearTimeout(ping.timer);
          ping.reject(Error("Proof engine connection closed."));
        }
        receiver.closed();
      });
      return transport;
    },
  });

  return Object.assign(client, {
    async request(op) {
      if (op !== "ping") throw Error("The proof client only exposes the raw ping.");
      if (!wire || !client.up()) throw Error("Proof engine connection is not ready.");
      const transport = wire;
      const id = next--;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pings.delete(id);
          reject(Error("The proof engine did not answer the ping."));
        }, timeoutMs);
        pings.set(id, { resolve, reject, timer, transport });
        try { transport.write(JSON.stringify({ id, op }) + "\n"); }
        catch (error) {
          pings.delete(id);
          clearTimeout(timer);
          reject(error);
        }
      });
    },
  });
}
