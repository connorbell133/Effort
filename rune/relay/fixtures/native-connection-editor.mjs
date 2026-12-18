// The native fixture speaks the approved v1 envelopes over stdio. It reuses the
// offline owner, which confines storage to a disposable directory and accepts
// only loopback URLs and synthetic credentials.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { connectionValidators } from "../../../engine/node/src/shared/connectionProtocol.ts";
import { fixtureOwner } from "./atomic-connection-owner.mjs";

const READ = "hosts.connections.read";
const EDIT = "hosts.connections.edit";
const LOOKUP = "hosts.connections.lookup";
const operations = [READ, EDIT, LOOKUP];

export async function nativeFixture(directory, { loseFirst = false, unknownFirst = false, conflictFirst = false } = {}) {
  let lose = false;
  let unknown = unknownFirst;
  let conflict = conflictFirst;
  const owner = await fixtureOwner(directory, {
    checkpoint: name => {
      if (lose && name === "after_commit") {
        lose = false;
        throw Error("Synthetic reply loss");
      }
    },
  });
  const input = (scope, action) => ({ version: 1, ...scope, ...action });
  if (!(await owner.read()).some(row => row.name === "studio")) {
    const seeded = await owner.apply(input({
      ownerId: owner.id, requestId: randomUUID(), name: "studio", expectedRevision: 0,
    }, { kind: "add", url: "http://127.0.0.1:4100", credential: { kind: "change", value: "fixture-" + randomUUID() } }));
    if (seeded.receipt?.outcome !== "committed") throw Error("Could not seed the synthetic connection");
  }
  lose = loseFirst;

  return async ({ id, op, version, params }) => {
    if (op === "ping") return [{ id, result: { runtime: "typescript", protocol: { version: 1, operations } } }];
    const envelope = result => [{ id, version: 1, result }];
    const validators = Object.hasOwn(connectionValidators, op) && connectionValidators[op];
    if (version !== 1 || !validators || !params || typeof params !== "object" || Array.isArray(params)
      || Object.keys(params).length !== Object.keys(validators).length
      || !Object.entries(validators).every(([key, valid]) => valid(params[key]))) {
      return [{ id, version: 1, code: "invalid_request" }];
    }
    if (op === READ) return envelope({ status: "ready", ownerId: owner.id, rows: await owner.read() });
    if (op === LOOKUP) {
      if (unknown && params.ownerId === owner.id) {
        unknown = false;
        return envelope({ status: "unknown" });
      }
      const reply = await owner.lookup(input(params));
      return envelope(reply.status === "unavailable" ? { status: "unknown" } : reply);
    }

    const { action, ...scope } = params;
    if (action.credential?.kind === "change") {
      const previous = await owner.lookup(input({ ownerId: scope.ownerId, requestId: scope.requestId }));
      if (previous.status === "known") return envelope({ status: "request_id_reused" });
    }
    if (conflict && action.kind === "edit" && scope.ownerId === owner.id) {
      conflict = false;
      const row = (await owner.read()).find(row => row.name === scope.name && row.url !== null);
      if (row) {
        const drop = lose;
        lose = false;
        await owner.apply(input({
          ownerId: owner.id, requestId: randomUUID(), name: row.name, expectedRevision: row.revision,
        }, { kind: "edit", url: row.url, credential: { kind: "keep" } }));
        lose = drop;
      }
    }
    const reply = await owner.apply(input(scope, action));
    if (reply.status === "ambiguous" || reply.status === "not_committed") return envelope({ status: "ambiguous" });
    if (reply.reason === "request_id_reused") return envelope({ status: "request_id_reused" });
    if (reply.status === "refused") return [{ id, version: 1, code: "invalid_request" }];
    const frames = envelope(reply);
    if (reply.receipt?.outcome === "committed") frames.push({ version: 1, event: { event: "effort.config_changed" } });
    return frames;
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , directory, ...flags] = process.argv;
  const send = frame => process.stdout.write(JSON.stringify(frame) + "\n");
  try {
    const answer = await nativeFixture(directory, {
      loseFirst: flags.includes("--ambiguous"), unknownFirst: flags.includes("--unknown-lookup"),
      conflictFirst: flags.includes("--conflict"),
    });
    send({ version: 1, link: "down", engine: "typescript" });
    const lines = createInterface({ input: process.stdin });
    for await (const line of lines) {
      let request;
      try { request = JSON.parse(line); } catch { continue; }
      if (!request || typeof request !== "object") continue;
      for (const frame of await answer(request)) send(frame);
    }
  } catch {
    process.stderr.write("The synthetic connection owner is unavailable.\n");
    process.exitCode = 1;
  }
}
