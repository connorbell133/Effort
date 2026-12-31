import { randomUUID } from "node:crypto";
import {
  canUseLegacyPath, EngineError, managedLaunches, type BurstParams, type Client, type EngineParams,
  type TranscriptQuery, type TranscriptSlice, type UpkeepAction, type UpkeepRequest, type UpkeepSelection,
} from "@effort/client-ts";
import type { ProvisioningJournal } from "./provisioningJournal.ts";
import { browserCall, isBrowserMethod, type BlockReadTarget, type BrowserMethod } from "./browserRoutes.ts";
import { isNotFound, missingEffort, NotFoundError } from "./notFound.ts";
import { gatewaySetup, runProbe, type RunProbe, type SetupSnapshot } from "./setupProbes.ts";

interface EffortProposal {
  name: string;
  dir: string;
  agent?: string;
  model?: string;
  effort?: string;
  requestId?: string;
}

const upkeepTimeout = { timeoutMs: 152_000 };
type BurstOptions = Omit<BurstParams, "effort" | "requestId" | "task"> & { requestId?: string; task?: string };

const scope = (effort: string, global?: boolean): EngineParams<"settings.unset">["scope"] =>
  global ? { kind: "global" } : { kind: "effort", effort };

export function browserSdkHandlers(client: Client, changed: () => void, setupAttempt?: ProvisioningJournal, probe: RunProbe = runProbe,
  blockChanged: (block: string) => void = () => {}) {
  const launches = managedLaunches((...args) => client.requestEngine(...args), randomUUID);
  const reserveSetup: ProvisioningJournal = setupAttempt ?? (() => { throw Error("The gateway setup recovery journal is unavailable."); });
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
      const batch = await Promise.all(entries.slice(from, from + 4).map(async ([effort, live]): Promise<Inventory | null> => {
        try {
          const rows = await client.requestEngine("archived", { effort });
          const board = includeLive && live ? await client.requestEngine("board", { effort }) : null;
          return {
            effort,
            archived: new Set(rows.flatMap(row => typeof row.predecessor === "string" ? [row.id, row.predecessor] : [row.id])),
            live: new Set(board?.blocks.flatMap(row => [row.id, row.predecessor, ...(Array.isArray(row.previous) ? row.previous : [])]
              .filter((id): id is string => typeof id === "string"))),
          };
        } catch (error) {
          // One effort the engine cannot read (a damaged state file, EFT-314) holds none of the blocks this lookup can
          // see; the other efforts and plain sessions still resolve. Its own row names the file. The engine being
          // unavailable is not one effort's failure and still ends the lookup.
          if (!(error instanceof EngineError) || error.code !== "operation_failed") throw error;
          console.warn("Block lookup skipped effort " + effort + ": " + error.message);
          return null;
        }
      }));
      for (const row of batch) if (row) result.push(row);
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

  /**
   * The effort whose transcript of `block` to read, as the desktop app finds it (desktopTranscript.ts): the effort that
   * holds the block now, else the one whose state recorded its transcript (the engine's `transcript.resolve`), such as a
   * block that has since left for a plain Rex session. null: the block is on this host and no effort recorded it (an
   * empty chat, as in the desktop app). undefined: an older engine that can't say (EFT-286).
   */
  async function transcriptOwner(block: string): Promise<string | null | undefined> {
    let missing: unknown;
    try {
      const owner = await ownerOf(block);
      if (owner) return owner.effort;
    } catch (error) {
      if (!isNotFound(error)) throw error;
      missing = error;
    }
    if (!client.ready("transcript.resolve")) {
      if (missing) throw missing;
      return undefined;
    }
    const recorded = await client.requestEngine("transcript.resolve", { block });
    if (recorded) return recorded.effort;
    if (missing) throw missing; // not on this host at all: a stale link stays "not found" (EFT-263)
    return null;
  }

  // Blocks read on the current engine connection, told to read again when that connection is replaced. The engine
  // holds one watch for each, up to the same 64, and closes them with the connection.
  let watching: { generation: symbol; blocks: Set<string> } | undefined;
  // A turn being written changes its file many times a second: at most one event each 250 ms, as the desktop sends.
  const changing = new Map<string, ReturnType<typeof setTimeout>>();
  function transcriptChanged(block: string) {
    if (changing.has(block)) return;
    changing.set(block, setTimeout(() => { changing.delete(block); blockChanged(block); }, 250).unref());
  }
  /** The transcript page, watched as the desktop app's own is (desktopTranscript.ts): each later change is a `{block}` event. */
  async function watchedSlice(effort: string, block: string, query?: TranscriptQuery): Promise<TranscriptSlice> {
    const owner = await client.ownerLink();
    if (!owner.operations.includes("transcript.slice")) return client.requestEngine("terminal.history", { effort, block, query });
    if (watching?.generation !== owner.generation) {
      const blocks = new Set<string>();
      watching = { generation: owner.generation, blocks };
      owner.subscribeTranscript({
        changed: event => { if (blocks.has(event.block)) transcriptChanged(event.block); },
        disconnected() {
          // The next connection watches nothing until each block is read again.
          const off = client.subscribe({ onConnectionState: state => {
            if (state === "disconnected") return;
            if (state === "ready") off();
            blocks.forEach(transcriptChanged);
          } });
        },
      });
    }
    const { blocks } = watching;
    blocks.delete(block);
    if (blocks.size >= 64) blocks.delete(blocks.values().next().value!);
    blocks.add(block);
    return owner.requestEngine("transcript.slice", { effort, block, query });
  }

  const portfolio = () => client.requestEngine("portfolio", {});
  const read = (operation: "handoff" | "profiles" | "notes") => (effort: string) =>
    client.requestEngine(operation, { effort });
  const update = async (edit: Promise<unknown>) => { await edit; changed(); };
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
  const upkeepRequest = (effort: string, action: UpkeepAction, skip?: string[], block?: string): UpkeepRequest =>
    ({ effort, action, ...(skip?.length ? { skip } : {}), ...(block === undefined ? {} : { block, exactBlock: true }) });
  const previewUpkeep = (effort: string, action: UpkeepAction, skip?: string[], block?: string) =>
    client.requestEngine("upkeep.preview", upkeepRequest(effort, action, skip, block), undefined, upkeepTimeout);
  async function applyUpkeep(params: UpkeepRequest, expected?: UpkeepSelection[]) {
    const result = await client.requestEngine("upkeep.apply", { ...params, expected }, undefined, upkeepTimeout);
    changed();
    return result;
  }

  // One setup check at a time, reused for two seconds unless the person asks to check again.
  let setupLoad: Promise<SetupSnapshot> | null = null;
  let setupLoadedAt = 0;
  function setupStatus(explicit?: boolean) {
    if (setupLoad && explicit !== true && Date.now() - setupLoadedAt < 2000) return setupLoad;
    setupLoadedAt = Date.now();
    const load = gatewaySetup(client.connectionState?.() ?? client.up(), () => client.requestEngine("settings.global", {}),
      kind => client.requestEngine("setup.skills", { kind }), probe);
    setupLoad = load;
    load.then(() => { if (setupLoad === load) setupLoadedAt = Date.now(); }, () => { if (setupLoad === load) setupLoad = null; });
    return load;
  }

  const handlers = {
    setupStatus: (explicit?: boolean, _host?: "local") => setupStatus(explicit),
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
    async projectConfigUpdate(effort: string, changes: Record<string, string | null>, _host?: "local", setupRevision?: string) {
      const result = await client.requestEngine("project.config.update",
        { effort, changes, ...(setupRevision === undefined ? {} : { setup_revision: setupRevision }) });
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
      if (typeof target !== "string")
        return client.requestEngine("terminal.history", { ...target, query }).catch(error => missingEffort(target.effort, error, portfolio));
      const effort = await transcriptOwner(target);
      if (effort === undefined) throw new NotFoundError("No configured effort owns block " + target + " on this host.");
      if (effort === null) return { log: "", rev: 0, total: 0, start: 0, messages: [], changed: [] } satisfies TranscriptSlice;
      return watchedSlice(effort, target, query);
    },
    poll: async (effort?: string) => { await client.requestEngine("poll", { effort }); },
    operationLookup: (effort: string, requestId: string) => launches.lookup(effort, requestId),
    burstCheck: (effort: string, options?: BurstOptions) => launches.check(effort, options),
    burst: async (effort: string, options: BurstOptions & { task: string }) => (await launches.launch(effort, options)).receipt,
    send: async (effort: string, block: string, text: string, binding?: unknown) => {
      const result = await client.requestEngine("block.send", { effort, block, text, binding }, undefined, { timeoutMs: 120_000 }) as {
        status: string; message?: string;
      };
      if (result.status !== "delivered") throw Error(result.message ?? "The engine did not confirm delivery. Check the block before retrying.");
    },
    upkeepPreview: previewUpkeep,
    upkeepApply: (effort: string, action: UpkeepAction, expected: UpkeepSelection[], skip?: string[], block?: string) =>
      applyUpkeep(upkeepRequest(effort, action, skip, block), expected),
    sweep: async (effort: string, _dry: true, skip?: string[]) => (await previewUpkeep(effort, "sweep", skip)).lines,
    retire: async (effort: string) => (await previewUpkeep(effort, "retire")).lines,
    closeEffort: async (effort: string) => (await previewUpkeep(effort, "close")).lines,
    closeBlock: async (effort: string, block: string) => {
      const result = await applyUpkeep({ effort, action: "retire", block, exactBlock: true });
      const trouble = result.resources.find(item => item.status !== "applied");
      if (trouble) throw Error(trouble.reason || "Rex did not close the block.");
      return result.lines;
    },
    projectProvider: (effort: string) => client.requestEngine("project.provider", { host: "local", effort }),
    leadBinding: (effort: string, block: string, project: string) =>
      client.requestEngine("project.lead.binding", { host: "local", effort, block, project }),
    inspectProject: (effort: string) =>
      client.requestEngine("project.inspect", { host: "local", effort }).catch(error => missingEffort(effort, error, portfolio)),
    init: async (name: string) => {
      const attempt = reserveSetup("effort.init", { host: "local", name });
      await launches.provision("effort.init", attempt, async () => {
        const { sessions } = await client.requestEngine("call", { method: "session.list" });
        const matches = sessions.filter(item => item.label === name || item.session_id === name);
        const session = matches[0]?.session_id;
        if (matches.length !== 1 || typeof session !== "string" || !/^session:[A-Za-z0-9_-]{1,128}$/.test(session))
          throw Error("Choose an exact live Rex session to register.");
        return { host: "local", session };
      });
      changed();
    },
    async newEffort(request: EffortProposal) {
      const intent = {
        host: "local" as const, name: request.name, checkout: request.dir,
        agent: request.agent, model: request.model, level: request.effort,
      };
      const attempt = reserveSetup("effort.create", intent, request.requestId);
      const result = await launches.provision("effort.create", attempt, async () => {
        const project = await client.requestEngine("project.inspect", { host: "local", checkout: intent.checkout });
        return { ...intent, expectedProject: project.key };
      });
      changed();
      return result;
    },
    async openProjectLead(effort: string, _host: "local", agent?: string, expectedProject?: string, requestId?: string) {
      const selection = { host: "local" as const, effort };
      const intent = { ...selection, expectedProject, agent: agent ?? undefined };
      const attempt = reserveSetup("project.lead.open", intent, requestId);
      const result = await launches.provision("project.lead.open", attempt, async () => ({
        ...intent, expectedProject: expectedProject ?? (await client.requestEngine("project.inspect", selection)).key,
      }));
      changed();
      return result;
    },
  } satisfies Partial<Record<BrowserMethod, (...args: any[]) => Promise<unknown>>>;
  const strict = Object.fromEntries(Object.entries(handlers).map(([method, handler]) => [method, async (...raw: unknown[]) => {
    if (!isBrowserMethod(method)) throw Error("Unsupported browser operation.");
    const { args } = browserCall(method, raw, []);
    return (handler as (...values: unknown[]) => Promise<unknown>)(...args);
  }]));
  return { handlers: strict as typeof handlers };
}
