// The private peer speaks in its local namespace. Only the bound relay may add or remove
// the selected host. Persist the route digest for receipt lookup, never its credentials.
import { createHash } from "node:crypto";
import { posix } from "node:path";

const INSPECT = "project.inspect", OPEN = "project.lead.open", LOOKUP = "provisioning.lookup";
const methods = new Map([
  [INSPECT, "privateProjectInspect"],
  [OPEN, "privateProjectLeadOpen"],
  [LOOKUP, "privateProvisioningLookup"],
]);
export const projectOperations = [...methods.keys()];
const paths = new Set([...methods.values()].map(name => "/bridge/" + name));
export const projectPath = path => paths.has(path);

export function projectOwner(connection, selector) {
  if (![...methods.values()].every(name => connection.methods?.has(name))) return;
  const route = [connection.name, new URL(connection.url).origin, selector ?? null];
  return createHash("sha256").update(JSON.stringify(route)).digest("hex");
}

function folder(path) {
  return typeof path === "string" && path.startsWith("/") && !path.includes("\0") && posix.resolve(path) === path;
}

function request(op, params, host) {
  if (!params || typeof params !== "object" || Array.isArray(params)) return;
  const n = Object.keys(params).length;
  const { checkout, expectedProject, requestId } = params;
  if (op !== INSPECT && (typeof requestId !== "string" || !/^rune-[a-f0-9]{32}$/.test(requestId))) return;
  if (op === LOOKUP) return n === 1 ? { requestId } : undefined;
  if (params.host !== host || !folder(checkout)) return;
  if (op === INSPECT) return n === 2 ? { host: "local", checkout } : undefined;
  if (n !== 4 || typeof expectedProject !== "string") return;
  let key;
  try { key = JSON.parse(expectedProject); } catch { return; }
  if (!Array.isArray(key) || key.length !== 2 || key[0] !== host || !folder(key[1])) return;
  return { host: "local", checkout, requestId, expectedProject: JSON.stringify(["local", key[1]]) };
}

function answer(op, input, result, host) {
  if (op === INSPECT) {
    const { root, selected } = result ?? {};
    if (result?.host !== "local" || !folder(root) || !folder(selected)
        || result.key !== JSON.stringify(["local", root])) return;
    return { host, key: JSON.stringify([host, root]), root, selected };
  }
  if (op === LOOKUP && result === null) return null;
  if (result?.operation !== OPEN || result.requestId !== input.requestId) return;
  const receipt = { operation: OPEN, requestId: input.requestId, phase: result.phase };
  if (result.phase === "complete") {
    const { name, orchestrator } = result.effort ?? {};
    if (result.effort?.host !== "local" || typeof name !== "string" || !name.trim()
        || typeof orchestrator !== "string" || !/^block:[a-zA-Z0-9_-]{1,64}$/.test(orchestrator)) return;
    return { ...receipt, effort: { host, name, orchestrator } };
  }
  if (result.phase === "failed") return { ...receipt, message: "The selected host could not open the Team Lead." };
  if (result.phase === "in_progress" || result.phase === "uncertain")
    return { ...receipt, message: "Check the original request on the selected host." };
}

// One call only. Missing or malformed launch acknowledgements are uncertain even when
// the peer reported an HTTP error. Only a read may resolve the original submission.
export async function projectCall(connection, currentOwner, op, params, password) {
  const refusal = code => ({ code, error: "The selected host did not confirm this project request." });
  try {
    const owner = currentOwner();
    if (!owner) return refusal("unsupported_operation");
    const input = request(op, params, connection.name);
    if (!input) return refusal("invalid_request");
    const wire = await connection.call(methods.get(op), [input]);
    const result = answer(op, input, wire, connection.name);
    if (op === LOOKUP && currentOwner() !== owner) return refusal("unavailable");
    if (currentOwner() !== owner || result === undefined || (password && JSON.stringify(result).includes(password)))
      return refusal("host_failed");
    return { result };
  } catch (error) {
    // Only the bound owner's own failure answers a lookup. A lost reply, a refused password or a
    // changed route says nothing about the receipt.
    return refusal(op === LOOKUP && error?.cause?.answered !== true ? "unavailable" : "host_failed");
  }
}
