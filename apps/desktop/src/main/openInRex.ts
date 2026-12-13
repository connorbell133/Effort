import { cli, connectedAppIds } from "./cli.ts";
import { openInRexPrefix, remoteControlHelp, remoteControlRefused } from "../../../../engine/node/src/shared/openInRexFeedback.ts";

// Selecting a client is an explicit external action. Only this path may change layout.
export async function openInRex(blockId: string, run = cli) {
  const api = (method: string, args: object) => run("rex", "api", "call", "-s", blockId, method, JSON.stringify(args));
  const shownIn = (w: any): string[] => (w.layers ?? []).flatMap((l: any) => l.blocks.map((b: any) => b.block_id));
  let effect = "", placeholder: string | undefined;
  let failure = "Effort could not find connected Rex apps. Check the connection and retry.";
  try {
    const { clients } = JSON.parse(await run("rex", "client", "ls", "--json"));
    const apps = connectedAppIds(clients);
    if (!apps.length) {
      failure = "Open a Rex app connected to this server, then try again.";
      throw Error(failure);
    }
    failure = "Rex could not find the block’s session.";
    const view = JSON.parse(await run("rex", "session", "inspect", blockId, "--json"));
    let win = view.windows.find((w: any) => shownIn(w).includes(blockId));
    if (win) {
      failure = "Rex could not focus the block.";
      await api("session.focus_block", { block_id: blockId });
      effect = "Rex focused the block.";
    } else {
      win = view.windows.find((w: any) => w.label === "Block");
      let shown: string[];
      if (win) {
        shown = shownIn(win);
      } else {
        failure = "Rex could not create the Block window.";
        win = JSON.parse(await run("rex", "window", "new", "Block", "-s", blockId, "--focus=false", "--json"));
        placeholder = win.block_ids[0];
        effect = "Rex created the Block window.";
        shown = [];
      }
      failure = "Rex could not move the block.";
      await api("session.move_block", { block_id: blockId, anchor_block_id: placeholder ?? shown[0] });
      effect = "Rex moved the block into its Block window.";
      for (const old of shown) {
        failure = "Rex could not detach the previous block.";
        await api("session.detach_block", { block_id: old });
      }
      if (placeholder) {
        failure = "Rex could not close the placeholder.";
        await api("block.close", { block_id: placeholder });
        placeholder = undefined;
      }
      failure = "Rex could not focus the Block window.";
      await api("session.focus_window", { window_id: win.window_id });
      effect = "Rex moved the block into its Block window and focused that window.";
    }
    failure = "No connected Rex app confirmed the switch. Try again.";
    await Promise.any(apps.map(id => run("rex", "-C", id, "do", "session.select",
      `session_id=${view.session_id}`, `window_id=${win.window_id}`, "--timeout", "5s")));
  } catch (cause) {
    if (cause instanceof AggregateError) {
      if (cause.errors.some(error => remoteControlRefused(String(error)))) failure = remoteControlHelp;
      else if (cause.errors.some(error => /timed out|deadline exceeded|(?:^|:\s*)timeout\b/i.test(String(error))))
        failure = "Rex.app did not respond in time. Try again.";
    }
    if (placeholder) {
      try {
        await api("block.close", { block_id: placeholder });
        effect += " Rex closed the placeholder.";
      } catch { effect += " The placeholder may still be open."; }
    }
    throw Error(openInRexPrefix + [effect, failure].filter(Boolean).join(" "), { cause });
  }
}
