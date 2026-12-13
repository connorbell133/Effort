import { realpathSync } from "node:fs";
import {
  ENGINE_PROTOCOL_VERSION, validateEngineRequest, type EngineParams, type EngineResult,
} from "../shared/engineProtocol.ts";
import { holdLines, holdMessage } from "./checkoutRuntime.ts";
import { checkoutLines } from "./checkouts.ts";
import type { Bag } from "./core.ts";
import { requestLocalOperation } from "./operationClient.ts";
import { changedText, parseTouch, runTouch } from "./sharedCheckouts.ts";

type CheckoutOperation = Extract<Parameters<typeof requestLocalOperation>[1], `checkout.${string}`>;

async function request<K extends CheckoutOperation>(
  cfg: Bag | null, op: K, params: EngineParams<K>,
): Promise<{ result: EngineResult<K> } | undefined> {
  // The standalone command accepts some local values that are outside the private protocol's bounds.
  try {
    validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params });
  } catch {
    return;
  }
  return requestLocalOperation(cfg, op, params, undefined, op === "checkout.touched" ? { timeoutMs: 8_000 } : undefined);
}

export async function touchCheckout(a: Bag, input: string, effort: string): Promise<string> {
  const touch = parseTouch(a, input);
  if ((!touch.block && !touch.session) || !touch.files.length) return "";
  const answer = effort ? undefined : await request(null, "checkout.touched", touch);
  if (!answer?.result) return runTouch(touch) ?? "";
  for (const warning of answer.result.warnings) console.error(warning);
  return answer.result.output;
}

export async function tryCheckoutCommand(cmd: string, cfg: Bag, a: Bag): Promise<boolean> {
  const effort: string = cfg.name;
  switch (cmd) {
    case "hold":
    case "release": {
      // The terminal owns a waiting hold, including progress on stderr and interruption.
      if (a.wait) return false;
      const answer = await request(cfg, cmd === "hold" ? "checkout.hold" : "checkout.release", {
        effort, items: a.items, forBlock: a.for_block, caller: process.env.REX_BLOCK,
      });
      if (!answer) return false;
      console.log(holdMessage(answer.result));
      return true;
    }
    case "holds": {
      const answer = await request(cfg, "checkout.holds", { effort });
      if (!answer) return false;
      console.log(holdLines(answer.result));
      return true;
    }
    case "writer": {
      let path: string | undefined;
      try { path = realpathSync(a.checkout); } catch { /* It's a block selector. */ }
      const by = process.env.REX_BLOCK || process.env.REX_EFFORT_BY;
      const answer = await request(cfg, "checkout.writer", { effort, name: a.name, checkout: a.checkout, path, owns: a.owns, by });
      if (!answer) return false;
      for (const warning of answer.result.warnings) console.error(warning);
      console.log(answer.result.message);
      return true;
    }
    case "changed": {
      const block = a.name || process.env.REX_BLOCK;
      if (!block) return false;
      const answer = await request(cfg, "checkout.changed", { effort, block });
      if (!answer) return false;
      console.log(changedText(answer.result, a.json));
      return true;
    }
    case "checkouts": {
      const answer = await request(cfg, "checkout.list", { effort });
      if (!answer) return false;
      if (a.json) console.log(JSON.stringify(answer.result));
      else for (const line of checkoutLines(answer.result)) console.log(line);
      return true;
    }
    default:
      return false;
  }
}
