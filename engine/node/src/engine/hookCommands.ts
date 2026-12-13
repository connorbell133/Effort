import { readFileSync } from "node:fs";
import { loadConfig, recordTranscript, type Bag } from "./core.ts";

const stdin = () => readFileSync(0, "utf8");

export function transcriptHook(effort = "", read = stdin) {
  try {
    const block = process.env.REX_BLOCK;
    if (!block) return;
    const hook = JSON.parse(read());
    const target = JSON.parse(process.env.REX_EFFORT_HOOK_TARGET || "null");
    const bound = !effort && target?.block === block && typeof target.effort === "string" && target.effort;
    const cfg = loadConfig(bound || effort);
    if ((cfg._path || bound) && hook.session_id)
      recordTranscript(cfg, block, hook, undefined, process.env.REX_EFFORT_GENERATION);
  } catch {
    /* A SessionStart hook must stay silent even outside Rex. */
  }
}

export async function touchHook(options: Bag, effort = "", read = stdin, write = (text: string) => console.log(text)) {
  try {
    const out = await (await import("./checkoutClient.ts")).touchCheckout(options, read(), effort);
    if (out) write(out);
  } catch {
    /* A tool hook must never stop the harness. */
  }
}
