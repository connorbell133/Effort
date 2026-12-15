// A fake Rex CLI and link endpoint. All processes share the temporary fixture's block and event files.
const fs = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");

const dir = process.env.EFFORT_BURST_FIXTURE;
const [op, ...args] = process.argv.slice(2);
const read = name => JSON.parse(fs.readFileSync(join(dir, name), "utf8"));
const option = flag => args[args.indexOf(flag) + 1];
const settings = read("rex.json");
const sessions = { sessions: [{ session_id: settings.sid, label: "Baseline" }] };
const blocksPath = join(dir, "blocks.json");
const eventsPath = join(dir, "events.jsonl");
const reply = value => console.log(JSON.stringify(value));
const snapshot = only => ({
  sid: settings.sid,
  here: settings.sid,
  view: { windows: [] },
  blocks: Object.values(read("blocks.json")).filter(row => !only || row.block.block_id === only),
});
const makeBlock = (id, name, cwd) => ({
  block: { block_id: id, label: name, creator_name: "com.superlogical.terminal" },
  status: { records: [{ app: "opencode", state: "working" }] },
  process: { foreground: { cwd, name: "fixture-harness" } },
});
function change(event, id, update) {
  const blocks = read("blocks.json");
  update(blocks);
  fs.writeFileSync(blocksPath + ".next", JSON.stringify(blocks));
  fs.renameSync(blocksPath + ".next", blocksPath);
  fs.appendFileSync(eventsPath, JSON.stringify({ event, session: settings.sid, block: id }) + "\n");
}

if (op === "do" && args[0] === "--all") {
  const offline = join(dir, "rex-link-offline");
  if (fs.existsSync(offline)) process.exit(1);
  if (fs.existsSync(join(dir, "rex-link-control"))) {
    const file = join(dir, "rex-link.pid");
    fs.writeFileSync(file + ".next", String(process.pid));
    fs.renameSync(file + ".next", file);
  }
  // The real serve still creates and writes to its FIFO, reads replies, and processes layout events.
  let sent = 0;
  const flushEvents = () => {
    const events = fs.readFileSync(eventsPath, "utf8").trim().split("\n").filter(Boolean);
    for (const line of events.slice(sent)) reply(JSON.parse(line));
    sent = events.length;
  };
  const watcher = fs.watch(eventsPath, flushEvents);
  const fifo = JSON.parse(option("--args")).fifo;
  const input = createInterface({ input: fs.createReadStream(fifo) });
  input.on("line", line => {
    const { id, op, args, method } = JSON.parse(line);
    if (op === "snap") {
      const result = snapshot(args.only);
      if (!result.blocks.length) result.blocks = {};
      reply({ id, result });
      const targetFile = join(dir, "clientless-snapshot-target");
      if (Array.isArray(result.blocks) && fs.existsSync(targetFile)) {
        const target = fs.readFileSync(targetFile, "utf8");
        if (result.blocks.some(row => row.block.block_id === target && row.status.records[0].state === "idle"))
          fs.writeFileSync(join(dir, "clientless-snapshot-observed"), "");
      }
    }
    else if (op === "call" && method === "session.list") reply({ id, result: sessions });
    else reply({ id, error: "Unexpected fixture link request: " + line });
  });
  input.on("close", () => watcher.close());
} else if (op === "do") reply(snapshot());
else if (op === "session" && args[0] === "list") reply(sessions);
else if (op === "window" && args[0] === "new") {
  const name = args[1];
  const id = settings.ids[name];
  if (!id || !args.some(arg => arg.endsWith("/supervisor.ts"))) throw new Error("Unexpected fixture window command");
  const [command, prompt] = JSON.parse(fs.readFileSync(option("--argv-file"), "utf8"));
  if (command !== "fixture-harness" || !prompt.includes(name + ".md"))
    throw new Error("Unexpected fixture harness invocation");
  change("block_created", id, blocks => { blocks[id] = makeBlock(id, name, option("-c")); });
  if (name === "Lost") {
    console.error("Fixture Rex disconnected before acknowledging creation");
    process.exit(1);
  }
  reply({ block_ids: [id] });
} else if (op === "api") {
  const method = args[3];
  const { block_id: id, label } = JSON.parse(args[4]);
  if (method === "session.set_block_label") {
    change("block_label_changed", id, blocks => { blocks[id].block.label = label; });
  } else if (method === "session.detach_block") change("session_view_changed", id, () => {});
  else throw new Error("Unexpected fixture API method: " + method);
  reply({});
} else if (op === "block" && args[0] === "close") {
  const id = args.at(-1);
  change("block_closed", id, blocks => { delete blocks[id]; });
  reply({});
} else if (op === "block" && args.includes("process")) {
  reply(read("blocks.json")[option("-b")]?.process ?? {});
} else if (op === "block" && args.includes("format")) reply({ content: "" });
else throw new Error("Unexpected fixture Rex command: " + process.argv.slice(2).join(" "));
