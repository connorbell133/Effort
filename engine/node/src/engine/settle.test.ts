import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { address } from "./supervisor.ts";

/**
 * Runs `settle` against a fake Rex whose block shows a picker: `down`/`up` move its cursor, `enter` takes the highlighted
 * row. The harness exits on the row `quits`, and shows its composer on any other.
 */
async function settleOn(rows: string[], cursor: number, quits: string, dialogs: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-settle-"));
  const bid = "block:" + randomUUID(),
    stateFile = join(dir, "picker.json"),
    log = join(dir, "keys");
  writeFileSync(stateFile, JSON.stringify({ rows, cursor, chosen: null }));
  writeFileSync(log, "");
  const fake = join(dir, "rex");
  writeFileSync(
    fake,
    `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2), s = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"));
    const quit = s.chosen === ${JSON.stringify(quits)};
    let out = {};
    if (args[0] === "send-key") {
      for (const k of args.slice(5)) {
        fs.appendFileSync(${JSON.stringify(log)}, k + "\\n");
        if (s.chosen !== null) continue;
        if (k === "down") s.cursor = Math.min(s.rows.length - 1, s.cursor + 1);
        else if (k === "up") s.cursor = Math.max(0, s.cursor - 1);
        else if (k === "enter") s.chosen = s.rows[s.cursor];
      }
      fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(s));
    } else if (args.includes("process")) out = quit ? {} : { foreground: { name: "harness" } };
    else if (args.includes("format"))
      out = { content: quit ? "" : s.chosen !== null ? "❯ \\n  ? for shortcuts"
        : " Do you trust the files in this folder?\\n\\n" + s.rows.map((r, i) => (i === s.cursor ? " ❯ " : "   ") + r).join("\\n") + "\\n\\n enter to confirm · esc to cancel" };
    console.log(JSON.stringify(out));`,
  );
  chmodSync(fake, 0o700);
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    const program = `
      import { settle } from ${JSON.stringify(new URL("./switch.ts", import.meta.url).href)};
      console.log(JSON.stringify(await settle("session:fixture", ${JSON.stringify(bid)}, ${JSON.stringify(dialogs)})));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, PATH: dir + ":" + process.env.PATH, REX_EFFORT_HOME: dir },
    });
    return { settled: JSON.parse(stdout), keys: readFileSync(log, "utf8").split("\n").filter(Boolean) };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

test("settle chooses the trust row a dialog names when the harness highlights No first (EFT-312)", async () => {
  // On main Enter went at once, on "No, exit", and the burst quit right after starting.
  const { settled, keys } = await settleOn(["No, exit", "Yes, I trust this folder"], 0, "No, exit", {
    "Yes, I trust this folder": "enter",
  });
  assert.deepEqual(keys, ["down", "enter"]);
  assert.equal(settled.started, true);
  assert.equal(settled.waiting, null);
});

test("settle presses nothing into a picker that does not offer its dialog's text, and says why", async () => {
  const { settled, keys } = await settleOn(["Trust and continue", "Quit"], 1, "Quit", { "Do you trust the files": "enter" });
  assert.deepEqual(keys, []);
  assert.equal(settled.started, true);
  assert.match(settled.waiting, /not one of the choices on screen \(Trust and continue · Quit\)/);
});

test("settle keeps the last screen of a harness that quit, for the launch error", async () => {
  // A dialog that names the quitting row: the fake harness then exits, as a harness that fails at once does.
  const { settled } = await settleOn(["Quit", "Stay"], 0, "Quit", { Quit: "enter" });
  assert.equal(settled.started, false);
  assert.match(settled.screen, /❯ Quit/);
});

test("settle leaves a picker no dialog names for the person, instead of calling the start quiet", async () => {
  // A harness that reworded its trust choice: none of the configured texts is on screen.
  const { settled, keys } = await settleOn(["Yes, proceed", "No, exit"], 1, "No, exit", { "Yes, I trust this folder": "enter" });
  assert.deepEqual(keys, []);
  assert.equal(settled.started, true);
  assert.match(settled.waiting, /no answer for \(Yes, proceed · No, exit\)/);
});
