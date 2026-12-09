import { cli, connectedAppIds } from "./cli.ts";

// Selecting a client is an explicit external action. Only this path may change layout.
export async function openInRex(blockId: string, run = cli) {
  const { clients } = JSON.parse(await run("rex", "client", "ls", "--json"));
  const apps = connectedAppIds(clients);
  if (!apps.length) throw Error("Open a Rex app connected to this server, then try again.");
  const api = (method: string, args: object) => run("rex", "api", "call", "-s", blockId, method, JSON.stringify(args));
  const view = JSON.parse(await run("rex", "session", "inspect", blockId, "--json"));
  const shownIn = (w: any): string[] => (w.layers ?? []).flatMap((l: any) => l.blocks.map((b: any) => b.block_id));
  let win = view.windows.find((w: any) => shownIn(w).includes(blockId));
  const effects: string[] = [];
  let placeholder: string | undefined;
  try {
    if (win) {
      await api("session.focus_block", { block_id: blockId });
      effects.push("Rex focused the block.");
    } else {
      win = view.windows.find((w: any) => w.label === "Block");
      let shown: string[];
      if (win) {
        shown = shownIn(win);
      } else {
        win = JSON.parse(await run("rex", "window", "new", "Block", "-s", blockId, "--focus=false", "--json"));
        placeholder = win.block_ids[0];
        effects.push("Rex created the Block window.");
        shown = [];
      }
      await api("session.move_block", { block_id: blockId, anchor_block_id: placeholder ?? shown[0] });
      effects.push("Rex moved the block into its Block window.");
      for (const old of shown) {
        await api("session.detach_block", { block_id: old });
        effects.push(`Rex detached ${old}.`);
      }
      if (placeholder) {
        await api("block.close", { block_id: placeholder });
        placeholder = undefined;
        effects.push("Rex closed the placeholder.");
      }
      await api("session.focus_window", { window_id: win.window_id });
      effects.push("Rex focused the Block window.");
    }
    await Promise.any(apps.map(id => run("rex", "-C", id, "do", "session.select",
      `session_id=${view.session_id}`, `window_id=${win.window_id}`, "--timeout", "5s")));
  } catch (error) {
    if (placeholder) {
      try {
        await api("block.close", { block_id: placeholder });
        effects.push("Rex closed the placeholder.");
      } catch (cleanup) { effects.push(`Could not close the placeholder: ${cleanup}.`); }
    }
    const reason = error instanceof AggregateError ? `No app opened it. ${error.errors.map(String).join("\n")}` : String(error);
    throw Error([...effects, reason].join(" "));
  }
}
