import { realpathSync } from "node:fs";
import {
  ENGINE_PROTOCOL_VERSION, engineRecord, EngineError, validateEngineRequest,
  type CheckoutTouchResult, type EngineOperation, type EngineParams, type EngineResult,
} from "../shared/engineProtocol.ts";
import { loadBurst, starter } from "./burst.ts";
import { holdLines, holdMessage } from "./checkoutRuntime.ts";
import { checkoutLines } from "./checkouts.ts";
import type { Bag } from "./core.ts";
import { topLevel } from "./gitinfo.ts";
import { requestLocalOperation } from "./operationClient.ts";
import { changedText, editDenial, parseTouch, runTouch } from "./sharedCheckouts.ts";

type CheckoutOperation = Extract<EngineOperation, `checkout.${string}`>;

async function request<K extends CheckoutOperation>(
  cfg: Bag | null, op: K, params: EngineParams<K>,
): Promise<{ result: EngineResult<K> } | undefined> {
  // The standalone command accepts some local values that are outside the private protocol's bounds.
  try {
    validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params });
  } catch {
    return;
  }
  if (op !== "checkout.touched") return requestLocalOperation(cfg, op, params);
  try {
    return await requestLocalOperation(cfg, op, params, AbortSignal.timeout(900), { timeoutMs: 8_000 });
  } catch (error) {
    if (error instanceof EngineError && error.code === "cancelled_before_dispatch") return;
    throw error;
  }
}

export async function touchCheckout(a: Bag, input: string, effort: string): Promise<string> {
  const touch = parseTouch(a, input);
  if ((!touch.block && !touch.session) || !touch.files.length) return "";
  let reply: CheckoutTouchResult | undefined;
  try {
    const answer = effort ? undefined : await request(null, "checkout.touched", touch);
    if (answer) reply = touchResult(answer.result);
  } catch {
    // A check that could have reserved an edit must not be replayed or permit the edit without confirmation.
    if (!touch.check) return "";
    let message = starter.texts.edit_unconfirmed;
    try {
      const configured = loadBurst({}).texts.edit_unconfirmed;
      if (typeof configured === "string" && configured.trim()) message = configured;
    } catch {
      /* An invalid configuration still needs a denial. */
    }
    return editDenial(message);
  }
  if (!reply || reply.status === "use-local") return runTouch(touch) ?? "";
  for (const warning of reply.warnings) console.error(warning);
  return reply.output;
}

/** Compatibility requires an explicit response. A malformed acknowledgment cannot permit a guarded edit. */
function touchResult(value: unknown): CheckoutTouchResult {
  if (engineRecord(value)) {
    if (value.status === "use-local" && Object.keys(value).length === 1) return { status: "use-local" };
    const { output, warnings } = value;
    if (value.status === "done" && Object.keys(value).length === 3
      && typeof output === "string" && Array.isArray(warnings) && warnings.every(message => typeof message === "string")) {
      const reply = { status: "done", output, warnings } as const;
      if (!output) return reply;
      try {
        const denial: unknown = JSON.parse(output);
        const hook = engineRecord(denial) ? denial.hookSpecificOutput : undefined;
        if (engineRecord(hook) && hook.hookEventName === "PreToolUse" && hook.permissionDecision === "deny"
          && typeof hook.permissionDecisionReason === "string" && hook.permissionDecisionReason.trim()) return reply;
      } catch {
        /* Malformed hook output is not a confirmation. */
      }
    }
  }
  throw Error("Invalid checkout edit response");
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
      try { path = topLevel(realpathSync(a.checkout)) ?? undefined; } catch { /* It's a block selector. */ }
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
