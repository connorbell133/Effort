// Private stdio transport. The candidate travels only through the owned stdin pipe
// as the separate line following a save header, and is never a JSON field.
import type { Readable, Writable } from "node:stream";
import { actionReceipt, createSetupActionAdapter } from "./setupActionAdapter.ts";

type Adapter = ReturnType<typeof createSetupActionAdapter>;
const MAX_HEADER = 1024;
const MAX_CANDIDATE = 4096;

export async function serveSetupActions(adapter: Adapter, input: Readable, output: Writable) {
  let candidateFor: Record<string, unknown> | undefined;
  const pending = new Map<number, Promise<void>>();
  const buffer = Buffer.alloc(MAX_CANDIDATE);
  let used = 0;
  let oversized = false;
  function submit(header: Record<string, unknown>, candidate?: string) {
    const id = header.id;
    const work = (header.op === "hello" ? adapter.receive(header) : adapter.activate(header, candidate))
      .then(result => { output.write(actionReceipt(result)); });
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0 && !pending.has(id)) {
      pending.set(id, work);
      void work.finally(() => pending.delete(id));
    }
  }
  try {
    for await (const chunk of input) {
      for (const byte of chunk as Buffer) {
        if (byte !== 10) {
          if (!oversized && used < (candidateFor ? MAX_CANDIDATE : MAX_HEADER)) buffer[used++] = byte;
          else oversized = true;
          continue;
        }
        if (candidateFor) {
          // Never decode an oversized credential or interpret its bytes as a header.
          submit(candidateFor, oversized ? undefined : buffer.toString("utf8", 0, used));
          candidateFor = undefined;
        } else if (!oversized) {
          let header: Record<string, unknown> | undefined;
          try {
            const parsed: unknown = JSON.parse(buffer.toString("utf8", 0, used));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) header = parsed as Record<string, unknown>;
          } catch { /* invalid frames are ignored */ }
          if (header) {
            if (Object.keys(header).length === 1 && typeof header.cancel === "number" && Number.isSafeInteger(header.cancel)) {
              adapter.cancel(header.cancel);
            } else if (header.op === "linear.save") {
              candidateFor = header;
            } else {
              submit(header);
            }
          }
        }
        buffer.fill(0, 0, used);
        used = 0;
        oversized = false;
      }
      // The source chunk can contain a secret; clear it once consumed.
      if (Buffer.isBuffer(chunk)) chunk.fill(0);
    }
  } finally {
    buffer.fill(0);
    // EOF cancels validation and abandoned previews. A write which already
    // started must finish its verified readback before the transport exits.
    for (const id of pending.keys()) adapter.cancel(id);
    await Promise.allSettled(pending.values());
  }
}
