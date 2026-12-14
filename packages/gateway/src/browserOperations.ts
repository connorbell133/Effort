import { randomUUID } from "node:crypto";
import {
  canUseLegacyPath, EngineError, type BurstParams, type Client, type EngineParams,
  type Patch, type ProvisioningReceipt, type TranscriptQuery, type UpkeepAction, type UpkeepRequest, type UpkeepSelection,
} from "@effort/client-ts";
import { browserCall, isBrowserMethod, type BrowserMethod } from "./browserRoutes.ts";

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
  const active = new Map<string, Set<string>>();
  const history = new Map<string, Set<string>>();
  const served = new Set<string>();
  function observeOwner(effort: string, engine: unknown) {
    if (engine === "serve") served.add(effort);
    else served.delete(effort);
  }
  const remember = (effort: string, rows: unknown, index: Map<string, Set<string>>) => {
    if (!Array.isArray(rows)) return;
    const ids = rows.flatMap(row => typeof row?.id === "string" ? [row.id] : []);
    index.set(effort, new Set(ids));
  };
  function observePatch(patch: Patch) {
    if (!("effort" in patch)) return;
    const { effort } = patch;
    if ("home" in patch) {
      observeOwner(effort, patch.home.engine);
      remember(effort, patch.home.blocks, active);
    } else if ("block" in patch) {
      const known = active.get(effort) ?? new Set<string>();
      known.add(patch.block);
      active.set(effort, known);
    } else if ("fields" in patch) {
      if ("engine" in patch.fields) observeOwner(effort, patch.fields.engine);
      remember(effort, patch.fields.blocks, active);
    }
  }

  const ownerOf = (block: string) => {
    const efforts = new Set([...active, ...history].filter(([, blocks]) => blocks.has(block)).map(([effort]) => effort));
    return efforts.size === 1 ? efforts.values().next().value : undefined;
  };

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
  const previewUpkeep = (effort: string, action: UpkeepAction, skip?: string[]) =>
    client.requestEngine("upkeep.preview", { effort, action, ...(skip?.length ? { skip } : {}) }, undefined, upkeepTimeout);
  async function applyUpkeep(params: UpkeepRequest, expected?: UpkeepSelection[]) {
    const result = await client.requestEngine("upkeep.apply", { ...params, expected }, undefined, upkeepTimeout);
    changed();
    return result;
  }

  const handlers = {
    portfolio: () => client.requestEngine("portfolio", {}),
    board: async (effort: string) => {
      const board = await client.requestEngine("board", { effort });
      observeOwner(effort, board?.engine);
      remember(effort, board?.blocks, active);
      return board;
    },
    archived: async (effort: string) => {
      const archived = await client.requestEngine("archived", { effort });
      remember(effort, archived, history);
      return archived;
    },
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
    capture: async (block: string) => {
      const effort = ownerOf(block);
      if (effort && client.ready("terminal.capture")) {
        // Only configured efforts have a serve lease. A missing lease alone does not
        // establish that the session is plain, so check the owner's registration bit.
        if (active.get(effort)?.has(block) && !served.has(effort) && client.ready("portfolio")) {
          const matches = (await client.requestEngine("portfolio", {})).filter(row => row.name === effort);
          if (matches.length === 1 && matches[0]?.effort === false && matches[0].live === true)
            return liveScreen(block);
        }
        try {
          const screen = await client.requestEngine("terminal.capture", { effort, block, lines: 400 });
          return screen.text;
        } catch (error) {
          if (!canUseLegacyPath(error)) throw error;
        }
      }
      if (client.ready("archived.screen")) {
        try {
          const saved = await client.requestEngine("archived.screen", { block });
          if (saved !== null) return saved;
        } catch (error) {
          if (!canUseLegacyPath(error)) throw error;
        }
      }
      return liveScreen(block);
    },
    transcriptSlice: (block: string, query?: TranscriptQuery) => {
      const effort = ownerOf(block);
      if (!effort) throw Error("Open the block in its effort's Board or archive before reading its history.");
      return client.requestEngine("terminal.history", { effort, block, query });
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
  return { handlers: strict as typeof handlers, observePatch };
}
