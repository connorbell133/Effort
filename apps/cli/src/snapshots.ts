import type { Client, WireObject } from "@effort/client-ts";
import { boardText, blockLines, portfolioLines, ticketLines } from "./projectionOutput.ts";
import { assertCheckoutList, checkoutLine } from "./checkoutList.ts";
import type { ShellInvocation } from "./shell/run.ts";

type Options = Record<string, unknown>;

export function snapshotOperation(command: string, options: Options) {
  if (command === "checkouts") return "checkout.list";
  if (command === "portfolio") return options.json ? "portfolio" : "portfolio.programs";
  if (command === "handoff") return "handoff";
  if (command === "archived") return "archived.inventory";
  if (command === "inbox" || (command === "board" && options.json)) return "board";
  if (command === "board" || command === "blocks" || command === "tickets") return "board.details";
  return undefined;
}

function hotkeyItem(row: WireObject) {
  const merge = row.kind === "merge";
  const verdict = row.verdict as WireObject | undefined;
  const text = row.text;
  if (typeof text !== "string") throw Error("Invalid inbox text from the Effort engine.");
  return {
    id: merge ? row.id : row.block,
    title: row.title,
    subtitle: merge ? text : (verdict ? `${text} (${verdict.verdict} before: ${verdict.text || "-"})` : text).slice(0, 160),
  };
}

/** Use an already connected owner. False leaves the original CLI projection in charge of output. */
export async function runSnapshot(
  shell: Pick<ShellInvocation, "command" | "write" | "color">, options: Options,
  client: Pick<Client, "requestEngine">, effort?: string,
): Promise<boolean> {
  const op = snapshotOperation(shell.command, options);
  if (!op) return false;
  if (op === "portfolio") {
    shell.write({ kind: "json", value: await client.requestEngine("portfolio", {}) });
    return true;
  }
  if (op === "portfolio.programs") {
    for (const text of portfolioLines(await client.requestEngine(op, {}))) shell.write({ kind: "text", text });
    return true;
  }
  if (!effort) return false;
  if (op === "board.details") {
    const d = await client.requestEngine(op, { effort });
    if (shell.command === "board") shell.write({ kind: "text", text: boardText(d, Date.now(), !!shell.color) });
    else if (shell.command === "blocks") {
      for (const text of blockLines(d)) shell.write({ kind: "text", text });
    } else {
      const parent = typeof options.parent === "string" ? options.parent.toUpperCase() : undefined;
      const rows = parent ? d.tickets.filter(t => t.parent?.toUpperCase() === parent) : d.tickets;
      if (options.json) shell.write({ kind: "json", value: rows });
      else shell.write({ kind: "text", text: ticketLines(rows).join("\n") || (parent ? "no subtickets of " + options.parent : "no tickets") });
    }
    return true;
  }
  if (op === "archived.inventory") {
    const { rows } = await client.requestEngine(op, { effort });
    if (options.json) shell.write({ kind: "json", value: rows });
    else if (!rows.length) shell.write({ kind: "text", text: "nothing archived" });
    else for (const row of rows) shell.write({ kind: "text",
      text: `${row.closed_at.slice(0, 16)} ${row.name.padEnd(22)} ${row.role.padEnd(12)} ${row.transcript || row.screen || "-"}`,
    });
    return true;
  }
  if (op === "checkout.list") {
    const rows = await client.requestEngine(op, { effort });
    assertCheckoutList(rows);
    if (options.json) shell.write({ kind: "json", value: rows });
    else for (const text of rows.map(row => checkoutLine(row))) shell.write({ kind: "text", text });
    return true;
  }
  if (op === "handoff") {
    const value = await client.requestEngine("handoff", { effort });
    if (!value || typeof value !== "object" || !("final" in value) || typeof value.final !== "boolean" ||
        !("text" in value) || typeof value.text !== "string") throw Error("Invalid handoff from the Effort engine.");
    if (options.json) shell.write({ kind: "json", value });
    else if (!value.final) shell.write({ kind: "raw", text: value.text });
    else return false; // The text command regenerates a handoff and reports a missing session.
    return true;
  }

  const board = await client.requestEngine("board", { effort });
  // Live snapshots always include queue, even if empty. A closed home also has empty
  // blocks and inbox but cannot establish that a live hotkey read succeeded.
  if (!Array.isArray(board.queue)) return false;
  if (shell.command === "inbox") shell.write({ kind: "json", value: board.inbox.map(hotkeyItem) });
  else {
    // Revision is transport metadata absent from the standalone EffortHome JSON.
    const { revision: _revision, ...home } = board;
    shell.write({ kind: "json", value: home });
  }
  return true;
}
