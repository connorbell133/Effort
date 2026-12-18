// Standalone fixture for the proposed owner contract. No engine, listeners or real settings.
import { randomUUID } from "node:crypto";
import { open, readFile, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const VERSION = 1;
const HOST = /^[a-z0-9][a-z0-9-]{0,31}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function load(path) {
  let json;
  try {
    json = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw Error("Fixture snapshot is unavailable");
  }
  try {
    const snapshot = JSON.parse(json);
    if (snapshot.version !== VERSION || !UUID.test(snapshot.ownerId)
        || !Array.isArray(snapshot.rows) || !Array.isArray(snapshot.receipts)) throw Error();
    return snapshot;
  } catch {
    throw Error("Invalid fixture snapshot");
  }
}

function intentOf(request) {
  if (!request || typeof request !== "object") return null;
  const { requestId, kind, name, expectedRevision, url, credential } = request;
  if (typeof requestId !== "string" || !UUID.test(requestId) || typeof name !== "string" || !HOST.test(name)
      || name === "local" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return null;
  const intent = { kind, name, expectedRevision };
  if (kind === "remove") return url === undefined && credential === undefined ? { requestId, intent } : null;
  if (kind !== "add" && kind !== "edit") return null;
  // The model accepts only fixture loopback origins and generated synthetic markers. It performs no network probe.
  if (typeof url !== "string" || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(url) || !URL.canParse(url)) return null;
  if (!["keep", "change", "forget"].includes(credential?.kind)) return null;
  const value = credential.value;
  if (credential.kind === "change"
    ? typeof value !== "string" || !value.startsWith("fixture-") || !UUID.test(value.slice(8))
    : value !== undefined) return null;
  return { requestId, intent: { ...intent, url, credential: credential.kind }, value };
}

const known = receipt => ({ status: "known", receipt: { ...receipt } });
const refused = reason => ({ status: "refused", reason });

export async function fixtureOwner(directory, { checkpoint = async () => {} } = {}) {
  const root = await realpath(directory);
  if (dirname(root) !== await realpath(tmpdir()) || !/^rune-atomic-connections-[A-Za-z0-9]+$/.test(basename(root))) {
    throw Error("Use a disposable atomic connection fixture directory");
  }
  const path = join(root, "owner.json");

  async function replace(snapshot, inspect) {
    const temp = join(root, `.candidate-${randomUUID()}`);
    let renamed = false;
    try {
      const file = await open(temp, "wx", 0o600);
      try {
        await file.writeFile(JSON.stringify(snapshot) + "\n");
        await file.sync();
      } finally {
        await file.close();
      }
      if (inspect) await checkpoint("before_rename");
      await rename(temp, path);
      renamed = true;
      const dir = await open(root, "r");
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
      if (inspect) await checkpoint("after_commit");
      return "done";
    } catch {
      return renamed ? "ambiguous" : "not_committed";
    } finally {
      // A killed process can leave its unpublished candidate behind. The owner never reads candidates.
      await rm(temp, { force: true }).catch(() => {});
    }
  }

  let initial = await load(path);
  if (initial === null) {
    initial = { version: VERSION, ownerId: randomUUID(), rows: [], receipts: [] };
    if (await replace(initial, false) !== "done") throw Error("Could not initialize fixture snapshot");
  }
  const id = initial.ownerId;
  const scoped = request => {
    if (request?.version !== VERSION) return { status: "unsupported_version" };
    if (request.ownerId !== id) return { status: "wrong_owner" };
    return null;
  };

  async function current() {
    const snapshot = await load(path);
    if (snapshot?.ownerId !== id) throw Error("Fixture owner changed");
    return snapshot;
  }

  let queue = Promise.resolve();

  async function apply({ requestId, intent, value }) {
    let snapshot;
    try {
      snapshot = await current();
    } catch {
      return { status: "ambiguous", requestId };
    }
    const duplicate = snapshot.receipts.find(entry => entry.receipt.requestId === requestId);
    if (duplicate) {
      return JSON.stringify(duplicate.intent) === JSON.stringify(intent)
        ? known(duplicate.receipt)
        : refused("request_id_reused");
    }
    const index = snapshot.rows.findIndex(row => row.name === intent.name);
    const previous = snapshot.rows[index];
    const revision = previous?.revision ?? 0;
    const present = !!previous?.url;
    const admissible = revision === intent.expectedRevision && (intent.kind === "add" ? !present : present);
    const receipt = {
      version: VERSION, ownerId: id, requestId, name: intent.name,
      outcome: admissible ? "committed" : "conflict", revision: admissible ? revision + 1 : revision,
    };
    if (admissible) {
      const password = intent.credential === "change" ? value
        : intent.credential === "keep" ? previous?.password : undefined;
      const row = { name: intent.name, revision: receipt.revision, url: intent.url ?? null, password };
      if (index === -1) snapshot.rows.push(row);
      else snapshot.rows[index] = row;
    }
    snapshot.receipts.push({ intent, receipt });
    const result = await replace(snapshot, true);
    if (result === "done") return known(receipt);
    if (result === "ambiguous") return { status: "ambiguous", requestId };
    return { status: "not_committed" };
  }

  return {
    id,
    async read() {
      const { rows } = await current();
      return rows.map(({ name, revision, url, password }) => ({ name, revision, url, passwordPresent: password !== undefined }));
    },
    async lookup(request) {
      const refusal = scoped(request);
      if (refusal) return refusal;
      if (typeof request.requestId !== "string" || !UUID.test(request.requestId)) return refused("invalid_request_id");
      try {
        const { receipts } = await current();
        const entry = receipts.find(entry => entry.receipt.requestId === request.requestId);
        return entry ? known(entry.receipt) : { status: "unknown" };
      } catch {
        return { status: "unavailable" };
      }
    },
    apply(request) {
      const refusal = scoped(request);
      if (refusal) return Promise.resolve(refusal);
      const input = intentOf(request);
      if (!input) return Promise.resolve(refused("invalid_action"));
      const result = queue.then(() => apply(input));
      queue = result.then(() => {}, () => {});
      return result;
    },
  };
}
