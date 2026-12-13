const fs = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const home = process.env.HOME;
const db = join(home, "sessions.json");
const sequence = join(home, "rex-id");
const [op, ...args] = process.argv.slice(2);
const sessions = () => JSON.parse(fs.readFileSync(db, "utf8"));
const send = value => console.log(JSON.stringify(value));
function snapshot(sid) {
  const session = sessions().find(row => row.session_id === sid);
  const delayed = session?.label.includes(" lead-") && fs.existsSync(join(home, "delay-lead"));
  return { view: { windows: [] }, blocks: session && !delayed ? [{
    block: { block_id: session.block, label: "Orchestrator", creator_name: "com.superlogical.terminal" },
    process: { foreground: { cwd: session.checkout, name: "fixture" } },
    status: { records: [{ app: "opencode", state: "idle" }] },
    screen: { content: "" },
  }] : [] };
}

if (op === "do" && args[0] === "--all") {
  const { fifo } = JSON.parse(args.at(-1));
  createInterface({ input: fs.createReadStream(fifo) }).on("line", line => {
    const { id, op, args, method } = JSON.parse(line);
    const result = op === "snap" ? (args.name ? { sid: sessions().find(row => row.label === args.name)?.session_id } : snapshot(args.sid))
      : method === "session.list" ? { sessions: sessions() } : {};
    send({ id, result });
  });
} else if (op === "do") {
  const query = JSON.parse(args.at(-1));
  send(query.sid ? snapshot(query.sid) : { sid: sessions().find(row => row.label === query.name)?.session_id });
} else if (op === "session" && args[0] === "list") {
  send({ sessions: sessions() });
} else if (op === "api" && args[0] === "call" && args[1] === "session.create") {
  const request = JSON.parse(args[2]);
  const all = sessions();
  const id = fs.existsSync(sequence) ? Number(fs.readFileSync(sequence, "utf8")) + 1 : 0;
  fs.writeFileSync(sequence, String(id));
  const session = {
    label: request.label,
    session_id: "session:fixture-" + id,
    block: "block:fixture-" + id,
    checkout: request.initial_windows[0].layout.block.options.cwd,
  };
  fs.writeFileSync(db, JSON.stringify([...all, session]));
  const reply = () => send({ session_id: session.session_id, initial_windows: [{ block_ids: [session.block] }] });
  if (session.label === "Interrupted") {
    fs.writeFileSync(join(home, "created-without-ack"), session.session_id);
    // The test releases the fake process after killing only its own daemon.
    const timer = setInterval(() => {
      if (fs.existsSync(join(home, "release-create"))) {
        clearInterval(timer);
        reply();
      }
    }, 15);
    setTimeout(() => process.exit(1), 15_000).unref();
  } else reply();
} else send({});
