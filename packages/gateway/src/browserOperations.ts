import { randomUUID } from "node:crypto";
import {
  canUseLegacyPath, EngineError, type BurstParams, type Client, type EngineParams,
  type ProvisioningReceipt, type TranscriptQuery, type UpkeepAction, type UpkeepRequest, type UpkeepSelection,
} from "@effort/client-ts";
import { browserCall, isBrowserMethod, type BlockReadTarget, type BrowserMethod } from "./browserRoutes.ts";

interface EffortProposal {
  name: string;
  dir: string;
  agent?: string;
  model?: string;
  effort?: string;
  requestId?: string;
}

const provisioningTimeout = { timeoutMs: 660_000 };
const upkeepTimeout = { timeoutMs: 152_000 };
type BurstOptions = Omit<BurstParams, "effort" | "requestId" | "task"> & { requestId?: string; task?: string };

function burstOptions(effort: string, options: BurstOptions = {}) {
  const { profile, repo, dir, base, name, parent, after, skills, without } = options;
  if (after && (repo || dir || base)) throw Error("A burst after another block uses that block's checkout.");
  return { effort, profile, repo, dir, base, name, parent, after, skills, without };
}

const scope = (effort: string, global?: boolean): EngineParams<"settings.unset">["scope"] =>
  global ? { kind: "global" } : { kind: "effort", effort };

function confirmed(receipt: ProvisioningReceipt) {
  if (receipt.phase === "complete") return receipt.effort;
  throw Error(receipt.message + " Check the Board before retrying. Request " + receipt.requestId + ".");
}

function isUnknown(error: unknown) {
  return error instanceof EngineError && ["timeout_after_dispatch", "disconnected_after_dispatch"].includes(error.code);
}

export function browserSdkHandlers(client: Client, changed: () => void) {
  type Inventory = { effort: string; archived: Set<string>; live: Set<string> };
  const scanning = new Map<boolean, Promise<Inventory[]>>();
  async function readInventory(includeLive: boolean) {
    const portfolio = await client.requestEngine("portfolio", {});
    const efforts = new Map(portfolio.flatMap(row =>
      row.effort === true && typeof row.name === "string" ? [[row.name, row.live === true] as const] : []));
    const result: Inventory[] = [];
    const entries = [...efforts];
    // Bound reads and share overlapping scans without keeping an ownership decision across requests.
    for (let from = 0; from < entries.length; from += 4) {
      const batch = await Promise.all(entries.slice(from, from + 4).map(async ([effort, live]) => {
        const rows = await client.requestEngine("archived", { effort });
        const board = includeLive && live ? await client.requestEngine("board", { effort }) : null;
        return {
          effort,
          archived: new Set(rows.flatMap(row => typeof row.predecessor === "string" ? [row.id, row.predecessor] : [row.id])),
          live: new Set(board?.blocks.flatMap(row => [row.id, row.predecessor, ...(Array.isArray(row.previous) ? row.previous : [])]
            .filter((id): id is string => typeof id === "string"))),
        };
      }));
      result.push(...batch);
    }
    return result;
  }

  async function ownerOf(block: string) {
    let callerError: EngineError | undefined;
    let legacy = false;
    const unavailable = () => Error("The host's block inventory is unavailable. Specify the effort to read this block.");
    if (!client.ready("caller.resolve")) throw unavailable();
    try {
      const owner = await client.requestEngine("caller.resolve", { block });
      if (owner?.block) return { effort: owner.effort, archived: false };
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      if (error.code === "operation_failed") callerError = error;
      else if (error.code === "unsupported_operation") legacy = true;
      else throw error;
    }
    // A closed block has no live caller. Older owners can resolve live blocks through current Boards.
    if (!client.ready("portfolio")) throw unavailable();
    let scan = scanning.get(legacy);
    if (!scan) {
      scan = readInventory(legacy).finally(() => scanning.delete(legacy));
      scanning.set(legacy, scan);
    }
    const matches = (await scan).filter(row => row.live.has(block) || row.archived.has(block));
    if (matches.length > 1) throw Error("Block " + block + " belongs to more than one effort on this host.");
    if (matches.length === 1) return { effort: matches[0].effort, archived: !matches[0].live.has(block) };
    if (callerError) throw callerError;
  }

  const read = (operation: "handoff" | "profiles" | "notes") => (effort: string) =>
    client.requestEngine(operation, { effort });
  const update = async (edit: Promise<unknown>) => { await edit; changed(); };
  const provision = async (id: string, run: Promise<ProvisioningReceipt>) => {
    try {
      const effort = confirmed(await run);
      changed();
      return effort;
    } catch (error) {
      if (isUnknown(error)) throw Error("The engine did not confirm this operation. Check the Board before retrying. Request " + id + ".");
      throw error;
    }
  };
  const liveScreen = async (block: string) => {
    const live = await client.requestEngine("screen", { block });
    return live.split("\n").slice(-400).join("\n");
  };
  const archivedScreen = async (block: string) => {
    if (!client.ready("archived.screen")) return null;
    try {
      return await client.requestEngine("archived.screen", { block });
    } catch (error) {
      if (!canUseLegacyPath(error)) throw error;
      return null;
    }
  };
  const previewUpkeep = (effort: string, action: UpkeepAction, skip?: string[]) =>
    client.requestEngine("upkeep.preview", { effort, action, ...(skip?.length ? { skip } : {}) }, undefined, upkeepTimeout);
  async function applyUpkeep(params: UpkeepRequest, expected?: UpkeepSelection[]) {
    const result = await client.requestEngine("upkeep.apply", { ...params, expected }, undefined, upkeepTimeout);
    changed();
    return result;
  }

  const handlers = {
    portfolio: () => client.requestEngine("portfolio", {}),
    board: (effort: string) => client.requestEngine("board", { effort }),
    archived: (effort: string) => client.requestEngine("archived", { effort }),
    handoff: read("handoff"),
    profiles: read("profiles"),
    notes: read("notes"),
    addNote: (effort: string, text: string, requestId = randomUUID()) =>
      client.requestEngine("notes.append", { effort, text, requestId }),
    settings: (effort: string, global?: boolean) => global
      ? client.requestEngine("settings.global", {}) : client.requestEngine("settings", { effort }),
    configSet: (effort: string, key: string, value: string, global?: boolean) =>
      update(client.requestEngine("settings.set", { scope: scope(effort, global), key, value })),
    configPatch: (effort: string, key: string, fields: Record<string, string>, global?: boolean) =>
      update(client.requestEngine("settings.patch", { scope: scope(effort, global), key, fields })),
    configUnset: (effort: string, key: string, global?: boolean) =>
      update(client.requestEngine("settings.unset", { scope: scope(effort, global), key })),
    projectConfig: (effort: string) => client.requestEngine("project.config", { effort }),
    async projectConfigUpdate(effort: string, changes: Record<string, string | null>) {
      const result = await client.requestEngine("project.config.update", { effort, changes });
      changed();
      return result;
    },
    prompt: (effort: string, name: string) => client.requestEngine("prompt.read", { effort, name }),
    promptSet: (effort: string, name: string, text: string | null) =>
      update(client.requestEngine("prompt.write", { effort, name, text })),
    capture: async (target: BlockReadTarget) => {
      if (typeof target !== "string") return (await client.requestEngine("terminal.capture", { ...target, lines: 400 })).text;
      const block = target;
      const owner = await ownerOf(block);
      if (owner && client.ready("terminal.capture")) {
        try {
          const screen = await client.requestEngine("terminal.capture", { effort: owner.effort, block, lines: 400 });
          return screen.text;
        } catch (error) {
          if (!canUseLegacyPath(error)) throw error;
        }
      }
      if (owner?.archived) {
        const saved = await archivedScreen(block);
        if (saved !== null) return saved;
        throw Error("This host cannot read the selected effort's saved screen.");
      }
      return liveScreen(block);
    },
    transcriptSlice: async (target: BlockReadTarget, query?: TranscriptQuery) => {
      if (typeof target !== "string") return client.requestEngine("terminal.history", { ...target, query });
      const owner = await ownerOf(target);
      if (!owner) throw Error("No configured effort owns block " + target + " on this host.");
      return client.requestEngine("terminal.history", { effort: owner.effort, block: target, query });
    },
    poll: async (effort?: string) => { await client.requestEngine("poll", { effort }); },
    operationLookup: (effort: string, requestId: string) => client.requestEngine("operation.lookup", { effort, requestId }),
    burstCheck: (effort: string, options?: BurstOptions) => client.requestEngine("burst.check", burstOptions(effort, options)),
    burst: async (effort: string, options: BurstOptions & { task: string }) => {
      const requestId = options.requestId ?? randomUUID();
      const params = { ...burstOptions(effort, options), task: options.task, requestId };
      try {
        return await client.requestEngine("burst.create", params);
      } catch (error) {
        if (error instanceof EngineError && error.code === "invalid_request") throw error;
        if (canUseLegacyPath(error)) return {
          phase: "failed" as const, effort, requestId,
          message: error instanceof Error ? error.message : "The engine does not accept this operation.",
        };
        return {
          phase: "uncertain" as const, effort, requestId,
          message: "The connection ended before the host confirmed the burst. Check the Board for this request.",
        };
      }
    },
    send: async (effort: string, block: string, text: string, binding?: unknown) => {
      const result = await client.requestEngine("block.send", { effort, block, text, binding }, undefined, { timeoutMs: 120_000 }) as {
        status: string; message?: string;
      };
      if (result.status !== "delivered") throw Error(result.message ?? "The engine did not confirm delivery. Check the block before retrying.");
    },
    upkeepPreview: previewUpkeep,
    upkeepApply: (effort: string, action: UpkeepAction, expected: UpkeepSelection[], skip?: string[]) =>
      applyUpkeep({ effort, action, ...(skip?.length ? { skip } : {}) }, expected),
    sweep: async (effort: string, _dry: true, skip?: string[]) => (await previewUpkeep(effort, "sweep", skip)).lines,
    retire: async (effort: string) => (await previewUpkeep(effort, "retire")).lines,
    closeEffort: async (effort: string) => (await previewUpkeep(effort, "close")).lines,
    closeBlock: async (effort: string, block: string) => {
      const result = await applyUpkeep({ effort, action: "retire", block, exactBlock: true });
      const trouble = result.resources.find(item => item.status !== "applied");
      if (trouble) throw Error(trouble.reason || "Rex did not close the block.");
      return result.lines;
    },
    inspectProject: (effort: string) => client.requestEngine("project.inspect", { host: "local", effort }),
    init: async (name: string) => {
      const { sessions } = await client.requestEngine("call", { method: "session.list" });
      const matches = sessions.filter(item => item.label === name || item.session_id === name);
      const session = matches[0]?.session_id;
      if (matches.length !== 1 || typeof session !== "string" || !/^session:[A-Za-z0-9_-]{1,128}$/.test(session))
        throw Error("Choose an exact live Rex session to register.");
      const requestId = randomUUID();
      await provision(requestId, client.requestEngine("effort.init", { host: "local", session, requestId }, undefined, provisioningTimeout));
    },
    async newEffort(request: EffortProposal) {
      const requestId = request.requestId ?? randomUUID();
      const project = await client.requestEngine("project.inspect", { host: "local", checkout: request.dir });
      return provision(requestId, client.requestEngine("effort.create", {
        host: "local", requestId, name: request.name, checkout: request.dir, expectedProject: project.key,
        agent: request.agent, model: request.model, level: request.effort,
      }, undefined, provisioningTimeout));
    },
    async openProjectLead(effort: string, _host: "local", agent?: string, expectedProject?: string, requestId = randomUUID()) {
      const key = expectedProject ?? (await client.requestEngine("project.inspect", { host: "local", effort })).key;
      return provision(requestId, client.requestEngine("project.lead.open", {
        host: "local", effort, requestId, expectedProject: key, agent: agent ?? undefined,
      }, undefined, provisioningTimeout));
    },
  } satisfies Partial<Record<BrowserMethod, (...args: any[]) => Promise<unknown>>>;
  const strict = Object.fromEntries(Object.entries(handlers).map(([method, handler]) => [method, async (...raw: unknown[]) => {
    if (!isBrowserMethod(method)) throw Error("Unsupported browser operation.");
    const { args } = browserCall(method, raw, []);
    return (handler as (...values: unknown[]) => Promise<unknown>)(...args);
  }]));
  return { handlers: strict as typeof handlers };
}
