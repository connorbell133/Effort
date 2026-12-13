import { readFileSync } from "node:fs";
import { loadConfig, recordTranscript, type Bag } from "./core.ts";

export function transcriptHook(effort = "") {
  try {
    const block = process.env.REX_BLOCK;
    if (!block) return;
    const hook = JSON.parse(readFileSync(0, "utf8"));
    const target = JSON.parse(process.env.REX_EFFORT_HOOK_TARGET || "null");
    const bound = !effort && target?.block === block && typeof target.effort === "string" && target.effort;
    const cfg = loadConfig(bound || effort);
    if ((cfg._path || bound) && hook.session_id)
      recordTranscript(cfg, block, hook, undefined, process.env.REX_EFFORT_GENERATION);
  } catch {
    /* A SessionStart hook must stay silent even outside Rex. */
  }
}

export async function touchHook(options: Bag, effort = "") {
  try {
    const out = await (await import("./checkoutClient.ts")).touchCheckout(options, readFileSync(0, "utf8"), effort);
    if (out) console.log(out);
  } catch {
    /* A tool hook must never stop the harness. */
  }
}
