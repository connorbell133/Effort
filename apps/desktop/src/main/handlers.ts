import { randomUUID } from "node:crypto";
import {
  advancedWorkflowTimeout, checkDependentPlacement, scopedSettingEditable, scopedSettingSetEditable, UPKEEP_TIMEOUT_MS,
  validOperationId, validUpkeepAction, validUpkeepSelection, validUpkeepSkip,
} from "./requestPolicy.ts";
import { reviewAction } from "./reviewAction.ts";
import { engineRequired } from "./engineRequired.ts";
import type { CheckoutIdentity } from "@effort/ui/advanced-workflow";
import type { UpkeepAction, UpkeepRequest, UpkeepSelection } from "@effort/ui/upkeep";
import type { EngineResult } from "./engineContracts.ts";
import { leadFailureMessage, recoveryAgentArgs } from "@effort/ui/lead-recovery";
import { openInRex } from "./openInRex.ts";
import { openSetupTerminal, setupAction } from "./setupTerminal.ts";
import { collectSetup, setupHarnessConfig, setupHarnessKind } from "./setup.ts";
import { manageLinearKey, retryLinearCredentialAccess } from "./linearKeychain.ts";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { effortRoot } from "./appPath.ts";
import { CHECKOUT_ACTIONS } from "@effort/ui/checkout-actions";
import { listFolders } from "./folders.ts";
import { assertSkillList, burstArgs, burstCheckArgs, effortArg, effortArgs, newEffortArgs, noteText } from "./legacyArguments.ts";
import type { LeadBinding, LeadBindingResult, ProjectSelection, TerminalLead } from "@effort/ui/project-open";
import { EngineError, type LocalProjectSelection, type SettingsScope } from "@effort/client-ts";
import { setupRequests } from "./setupRequests.ts";
import {
  TERMINAL_KEYS,
  type BlockDiff,
  type BlockLive,
  type Bridge,
  type BridgeEvent,
  type BurstRequest,
  type SkillCheck,
  type NewEffort,
  type NewEffortRequest,
  type Note,
  type TranscriptQuery,
  type Profile,
  type PromptFile,
  type ReopenResult,
  type SettingRow,
  type SwitchTarget,
} from "@effort/ui/bridge";
import * as rex from "./rexConnection.ts";
import { cli, legacyDesktopConfig, legacyDesktopRead, legacyWorkflow, which } from "./cli.ts";
import { capFiles, checkoutDiff, nothing, parsePatch } from "./diff.ts";
import { harnessReads, profileCatalog } from "./harnessReads.ts";
import { harnessTargets, switchBlock, switchRequest, switchTargets } from "./switchHarness.ts";
import { favoritesFrom, toggleFavorite } from "@effort/ui/favorites";
import type { HostMethod } from "@effort/ui/host-ids";
import { PENDING } from "./http.ts";
import { checkEffort, effortHome } from "./localPaths.ts";
import { fileRoots, findTexts, readText } from "./files.ts";
import { desktopTranscript } from "./desktopTranscript.ts";
import { readUpload, saveUpload } from "./uploads.ts";
import { DEFAULT_DICTATION_MODEL, OLLAMA_DICTATION_PREFIX } from "@effort/ui/dictation";
import { ollamaModels } from "./ollamaDictation.ts";
import { boardTerms, dispose as disposeModel, dictationState, glossary, transcribe } from "./dictate.ts";

/** The desktop app sets how a file opens (Electron's shell.openPath); a headless bridge has none. */
let openPath: ((file: string) => Promise<string>) | null = null;
export const setOpenPath = (open: (file: string) => Promise<string>) => { openPath = open; };

const setupWrites = setupRequests(rex.viaEngineMutation, undefined,
  problem => leadFailureMessage(JSON.stringify(problem)));
export const setSetupJournal = (directory: string) => setupWrites.useJournal(directory);
const folderSelection = (checkout: string): LocalProjectSelection => ({ host: "local", checkout });
const effortSelection = (effort: string): LocalProjectSelection => ({ host: "local", effort: effortArg(effort) });
const selectionArgs = (selection: LocalProjectSelection) => selection.checkout === undefined
  ? effortArgs(selection.effort, "project-lead", "--json")
  : ["project-lead", "--repo=" + selection.checkout, "--json"];

const legacyProject = async <T>(selection: LocalProjectSelection, ...opts: string[]): Promise<T> =>
  JSON.parse((await cli("rex-effort", ...selectionArgs(selection), ...opts)).trim().split("\n").at(-1)!);

export const inspectSetupProject = (selection: LocalProjectSelection): Promise<ProjectSelection> =>
  rex.viaServe("project.inspect", selection, () => legacyWorkflow("project.inspect", selection), "compatibility");

export const setupProjectProvider = (selection: LocalProjectSelection) =>
  rex.viaServe("project.provider", selection, () => legacyWorkflow("project.provider", selection), "compatibility");

export function setupProjectGit(effort: string, expectedProject?: string) {
  const params = { host: "local" as const, effort: effortArg(effort), expectedProject };
  return rex.viaEngineMutation("project.git", params, () => legacyWorkflow("project.git", params));
}

export async function launchProjectLead(selection: LocalProjectSelection, agent?: string, expectedProject?: string): Promise<NewEffort> {
  const recovery = recoveryAgentArgs(agent);
  const intent = { ...selection, expectedProject, agent: recovery[1] };
  const result = await setupWrites.provision("project.lead.open", intent, async () => ({
    ...intent, expectedProject: expectedProject ?? (await inspectSetupProject(selection)).key,
  }), () => legacyProject(selection, "--host", "local", ...recovery, ...(expectedProject ? ["--project-key=" + expectedProject] : [])));
  rex.changed({ portfolio: true });
  return result;
}

function readEffort<K extends "board" | "archived" | "handoff">(command: K, name: string): Promise<EngineResult<K>> {
  const effort = effortArg(name);
  return rex.viaServe(command, { effort }, () => legacyDesktopRead(command, { effort }), "compatibility");
}

let credentialRefreshPending = false;
let setupLoad: ReturnType<typeof collectSetup> | null = null;
let setupLoadedAt = 0;
let setupRunning = false;
let credentialRefresh: Promise<void> | null = null;
async function refreshCredentialEngine() {
  if (credentialRefresh) return credentialRefresh;
  if (!credentialRefreshPending || !rex.up()) return;
  credentialRefresh = (async () => {
    try { credentialRefreshPending = !(await rex.refreshLinearCredential()); } catch { /* retain pending for reconnect/check again */ }
  })().finally(() => { credentialRefresh = null; });
  return credentialRefresh;
}
async function setupStatus(explicit = false) {
  if (explicit === true) { retryLinearCredentialAccess(); setupLoad = null; credentialRefreshPending = true; }
  if (setupLoad && (setupRunning || Date.now() - setupLoadedAt < 2000)) return setupLoad;
  setupLoadedAt = Date.now();
  setupRunning = true;
  setupLoad = refreshCredentialEngine().then(() => collectSetup(rex.up(), credentialRefreshPending, globalSettings)).then(snapshot => ({
    ...snapshot,
    items: snapshot.items.map(item => item.id === "rex-link" && !rex.up() ? {...item, state: "unknown" as const, detail: "Effort link disconnected. Check again after reconnecting."} : item),
  })).finally(() => { setupRunning = false; });
  return setupLoad;
}
async function changeLinearKey(key: unknown, remove: boolean) {
  await manageLinearKey(key, remove);
  credentialRefreshPending = true;
  setupLoad = null;
  await refreshCredentialEngine();
  rex.changed({setup:true});
}
/** Every setting with no effort's own: what a new effort starts with, and the global ones (model favourites). */
export const globalSettings = (): Promise<SettingRow[]> => rex.viaServe("settings.global", {},
  () => legacyDesktopRead("settings.global", {}), "compatibility");
export const setGlobalPreference = (key: string, value: string) => {
  const params = { scope: { kind: "global" as const }, key: "burst." + key, value };
  return rex.viaEngineMutation("settings.set", params, () => legacyDesktopConfig("settings.set", params));
};
const settingsScope = (effort: string, global: boolean | undefined): SettingsScope => {
  const name = effortArg(effort);
  return global ? { kind: "global" } : { kind: "effort", effort: name };
};
const dictationSelection = async () => {
  const rows = await globalSettings().catch(() => []);
  const saved = rows.find(row => row.key === "burst.dictation_model")?.value;
  return typeof saved === "string" && saved.startsWith(OLLAMA_DICTATION_PREFIX) ? saved : DEFAULT_DICTATION_MODEL;
};
let favoriteWrites: Promise<unknown> = Promise.resolve();

async function leadBinding(effort: string, block: string, project: string): Promise<LeadBindingResult> {
  if (typeof project !== "string") return null;
  const params = { host: "local" as const, effort: effortArg(effort), block, project };
  return rex.viaServe("project.lead.binding", params, () => legacyDesktopRead("project.lead.binding", params), "compatibility");
}

const transcript = desktopTranscript(rex.liveChanged);

/**
 * The cwd and file roots of a block of this effort, live or closed: the effort's own board says, never the caller.
 * Kept 30 s: a chat's links and a document's images ask for many files at once, and a closed block costs a CLI run.
 */
const fileRootsOf = new Map<string, { at: number; roots: Promise<{ cwd: string; roots: string[] }> }>();
function blockFiles(effort: string, blockId: string): Promise<{ cwd: string; roots: string[] }> {
  const key = `${checkEffort(effort)}\n${blockId}`;
  const hit = fileRootsOf.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.roots;
  const roots = lookUpBlockFiles(effort, blockId);
  fileRootsOf.set(key, { at: Date.now(), roots });
  roots.catch(() => fileRootsOf.delete(key));
  return roots;
}
async function lookUpBlockFiles(effort: string, blockId: string): Promise<{ cwd: string; roots: string[] }> {
  const { block } = await effortBlock(effort, blockId);
  return { cwd: block.cwd, roots: await fileRoots(effort, block.cwd) };
}

async function effortBlock(effort: string, id: string) {
  const home = await handlers.board(effort);
  const live = home.blocks.find((block) => block.id === id);
  if (live) return { block: live, host: live.host ?? home.host, archived: false as const };
  const closed = (await handlers.archived(effort)).find((block) => block.id === id);
  if (closed) return { block: closed, host: home.host, archived: true as const };
  throw new Error(`no block ${id} in ${effort}`);
}

// A closed block's PR diff, by url: a merged or closed PR never changes; an open one is asked again after a minute.
const prDiffs = new Map<string, { at: number; diff: BlockDiff }>();

/**
 * What a block changed: read-only git in its own folder, as the effort's board (or archive) has it; the caller names
 * only the effort and the block. A closed block whose worktree is gone: its PR's diff.
 */
async function blockDiff(effort: string, blockId: string, recorded = false): Promise<BlockDiff> {
  if (typeof effort !== "string" || typeof blockId !== "string" || !effort || !blockId) throw new Error("diff: effort and block id");
  const { block, host, archived } = await effortBlock(effort, blockId);
  if (host !== "local") return nothing("This block runs on another host.");
  const own = block.cwd ? await checkoutDiff(block.cwd, recorded === true, async () => {
    try {
      const [project, workspace] = await Promise.all([
        handlers.projectConfig(effort),
        inspectSetupProject(folderSelection(block.cwd)),
      ]);
      return project.host === "local" && project.key === workspace.key
        ? { projectKey: project.key, enabled: project.jj_enabled === true }
        : null;
    } catch {
      return null;
    }
  }) : null;
  if (own || !archived) return own ?? nothing("Outside a Git or Jujutsu workspace.");
  const pr = block.prs[0];
  if (!pr) return nothing("Its worktree is gone and it has no PR.");
  const hit = prDiffs.get(pr.url);
  if (hit && (pr.state !== "open" || Date.now() - hit.at < 60_000)) return hit.diff;
  const { files, note } = capFiles(parsePatch(await cli("gh", "pr", "diff", String(pr.n), "--repo", pr.repo, "--color=never")));
  const diff: BlockDiff = { source: "pr", base: pr.url, branch: block.branch ?? null, files, note };
  prDiffs.set(pr.url, { at: Date.now(), diff });
  return diff;
}

/**
 * A block's screen and scrollback, the tail the terminal view shows: over serve, the last 64 KiB (the view asks every
 * 250 ms). Without serve, a whole `rex capture`, at most one per block every 2 s.
 * Implementation note: the process path reads the whole scrollback (up to ~64 MiB) to keep the tail.
 */
const captures = new Map<string, { at: number; text: Promise<string> }>();
function screenTail(blockId: string): Promise<string> {
  return rex.viaServe("screen", { block: blockId, bytes: 65536 }, () => {
    const hit = captures.get(blockId);
    if (hit && Date.now() - hit.at < 2000) return hit.text;
    const text = cli("rex", "capture", "-s", blockId, "-b", blockId, "--trim", "--unwrap");
    captures.set(blockId, { at: Date.now(), text });
    text.catch(() => captures.delete(blockId));
    return text;
  });
}

const upkeepTimeout = { timeoutMs: UPKEEP_TIMEOUT_MS + 2000 };
const upkeepRequest = (effort: string, action: UpkeepAction, skip?: string[]): UpkeepRequest => {
  if (!validUpkeepAction(action) || !validUpkeepSkip(skip)) throw Error("Invalid upkeep action or skip list.");
  return { effort: effortArg(effort), action, ...(skip?.length ? { skip } : {}) };
};
const readUpkeep = (params: UpkeepRequest) =>
  rex.viaEngineMutation("upkeep.preview", params, engineRequired, undefined, upkeepTimeout);
async function writeUpkeep(params: UpkeepRequest, expected?: UpkeepSelection[]) {
  const result = await rex.viaEngineMutation("upkeep.apply", { ...params, expected },
    engineRequired, undefined, upkeepTimeout);
  rex.changed({ effort: params.effort, ...(params.action === "close" ? { portfolio: true } : {}), ...(params.block ? { block: params.block } : {}) });
  return result;
}
/** Older dialogs can still list the work. Their unbound confirmation cannot safely apply that list. */
async function legacyUpkeep(effort: string, action: UpkeepAction, dry: boolean, skip?: string[]): Promise<string[]> {
  if (dry !== true) throw Error("Refresh Effort and confirm a new cleanup preview before applying it.");
  return (await readUpkeep(upkeepRequest(effort, action, skip))).lines;
}

/**
 * Whisper's glossary for a dictation into `blockId` of `effort` (dictate.ts): the board's names, the effort's
 * dictation_vocabulary, then the files the block changed. Built for each segment (about 50 ms, beside the model's
 * queue): no cache. Each part is left out when it fails or takes over 3 s.
 */
type GlossarySource = Required<Pick<Bridge, "board" | "settings" | "diff">>;

async function effortGlossary(effort: string, blockId: string | null, from: GlossarySource): Promise<string> {
  const soon = <T,>(p: Promise<T>, none: T) => Promise.race([p.catch(() => none), new Promise<T>((r) => setTimeout(() => r(none), 3000))]);
  const [home, rows, diff] = await Promise.all([
    soon(from.board(effort), null),
    soon(from.settings(effort), [] as SettingRow[]),
    blockId ? soon(from.diff(effort, blockId), null) : null,
  ]);
  const vocab = rows.find((r) => r.key === "dictation_vocabulary")?.value;
  const [general, others, own] = home ? boardTerms(home, blockId) : [[effort], [], []];
  return glossary([general!, others!, Array.isArray(vocab) ? vocab.map(String) : [], own!, (diff?.files ?? []).slice(0, 40).map((f) => f.path)]);
}
/** Speech to text on this machine, whichever host the effort is on: only the glossary is read from `from`. */
export const dictateWith = async (from: GlossarySource, effort: string, blockId: string | null, pcm: string): ReturnType<typeof transcribe> =>
  transcribe(pcm, () => effortGlossary(effort, blockId, from), undefined, await dictationSelection());

function terminalResult<T>(receipt: { status: "done"; value: T } | { status: "in_progress" | "uncertain"; message: string }): T {
  if (receipt.status !== "done") throw Error(receipt.message);
  return receipt.value;
}

// IPC and HTTP serve the same request handlers.
export const handlers = {
  setupStatus,
  openSetupTerminal: async (id: string) => {
    const open = openPath;
    if (!open) throw new Error("Setup actions open a Terminal window: use the Effort desktop app on this Mac.");
    const kind = setupHarnessKind(setupHarnessConfig(await globalSettings().catch(() => [])));
    await openSetupTerminal(setupAction(id,kind,effortRoot(),effortHome(),process.env.GH_HOST || "github.com"),file => open(file));
  },
  saveLinearKey: (key: string) => changeLinearKey(key, false),
  removeLinearKey: () => changeLinearKey(undefined, true),
  // From serve's model (milliseconds); the process path (a collect and gh calls per effort) only while serve is down.
  portfolio: rex.portfolio,
  board: (effort: string) => readEffort("board", effort),
  // GitHub now: on window focus and after a merge. Without serve nothing polls: the next board asks gh itself.
  poll: rex.poll,
  transcript: async (block: string) => (await transcript.read("slice", { block, query: null })).messages,
  transcriptSlice: (block: string, query: TranscriptQuery = {}) =>
    transcript.read("slice", { block, query: query && typeof query === "object" ? query : {} }),
  toolImage: (block: string, tool: string, index: number) => transcript.read("image", { block, tool, index }),
  leadBinding,
  send: async (effort: string, block: string, text: string, binding?: LeadBinding | TerminalLead) => {
    const params = { effort: effortArg(effort), block, text, binding };
    try {
      const result = await rex.viaEngineMutation("block.send", params, engineRequired, undefined, { timeoutMs: 120_000 });
      if (result.status !== "delivered") throw Error(result.message);
      rex.changed({ effort, block });
    } catch (error) {
      if (error instanceof EngineError && ["timeout_after_dispatch", "disconnected_after_dispatch"].includes(error.code)) {
        const unknown = new Error("The host could not confirm delivery. Check the block before sending the message again.", { cause: error });
        unknown.name = "UnknownDelivery";
        throw unknown;
      }
      throw error;
    }
  },
  key: async (effort: string, blockId: string, key: string) => {
    if (!(TERMINAL_KEYS as readonly string[]).includes(key)) throw new Error(`key: one of ${TERMINAL_KEYS.join(", ")}`);
    terminalResult(await rex.viaEngineMutation("terminal.key",
      { effort: effortArg(effort), block: blockId, keys: [key], requestId: randomUUID() }, engineRequired));
    rex.changed({ effort, block: blockId }); // its screen changed: the peek reads it again
  },
  answerPrompt: async (effort: string, blockId: string, kind: string, label: string) => {
    if (kind !== "codex-hooks" || typeof label !== "string") throw new Error("answerPrompt: a prompt kind and a choice");
    captures.delete(blockId);
    const result = terminalResult(await rex.viaEngineMutation("terminal.answer",
      { effort: effortArg(effort), block: blockId, kind, label, requestId: randomUUID() }, engineRequired));
    if (!result.applied) throw new Error("answerPrompt: that prompt is no longer on the block's screen");
    rex.changed({ effort, block: blockId });
  },
  run: async (effort: string, fromBlockId: string, cwd: string, command: string) => {
    const label = `run ${command.split("\n")[0]!.replace(/[/\s]+/g, " ").trim().slice(0, 40)}`;
    const out = JSON.parse(
      await cli("rex", "window", "new", "-s", fromBlockId, label, ...(cwd ? ["-c", cwd] : []), "--focus=false", "--json", "--", "zsh", "-ilc", `${command}\nexec zsh -il`),
    ) as { block_ids: string[] };
    rex.changed({ effort });
    return out.block_ids[0]!;
  },
  upload: (effort: string, blockId: string, name: string, base64: string) => saveUpload(effort, blockId, name, base64),
  file: (path: string) => readUpload(path),
  findFiles: async (effort: string, blockId: string, paths: string[]) => {
    const { cwd, roots } = await blockFiles(effort, blockId);
    return findTexts(paths, cwd, roots);
  },
  readFile: async (effort: string, blockId: string, path: string) => {
    const { cwd, roots } = await blockFiles(effort, blockId);
    return readText(path, cwd, roots);
  },
  openInRex: (block: string) => openInRex(block),
  reopen: async (effort: string, blockId: string): Promise<ReopenResult> => {
    if (typeof blockId !== "string" || !/^block:[\w-]{1,64}$/.test(blockId)) throw new Error("reopen: a block id");
    const out = terminalResult(await rex.viaEngineMutation("terminal.reopen",
      { effort: effortArg(effort), block: blockId, requestId: randomUUID() }, engineRequired, undefined, { timeoutMs: 125_000 }));
    rex.changed({ effort });
    return out;
  },
  ...harnessReads(rex.viaServe),
  switchTargets: async (effort: string, blockId: string): Promise<SwitchTarget[]> => {
    const block = await switchBlock(effort, blockId, handlers.board);
    return switchTargets(block, await handlers.settings(effort), handlers.which, profileCatalog(rex.viaServe));
  },
  switchCheck: async (effort: string, blockId: string, agent: string, model: string): Promise<SkillCheck> => {
    const params = switchRequest(effort, blockId, agent, model, await handlers.switchTargets(effort, blockId));
    const timeouts = advancedWorkflowTimeout("switch.check");
    return rex.viaEngineMutation("switch.check", params,
      () => legacyWorkflow("switch.check", params, timeouts.workerMs), undefined, timeouts);
  },
  switchHarness: async (effort: string, blockId: string, agent: string, model: string, without?: string[]): Promise<string> => {
    const params = switchRequest(effort, blockId, agent, model, await handlers.switchTargets(effort, blockId), without);
    const timeouts = advancedWorkflowTimeout("switch.harness");
    const result = await rex.viaEngineMutation("switch.harness", params,
      () => legacyWorkflow("switch.harness", params, timeouts.workerMs), undefined, timeouts);
    rex.changed({ effort });
    for (const warning of result.warnings ?? []) console.error(warning);
    return result.block;
  },
  live: (blockId: string): Promise<BlockLive> => rex.viaEngineMutation("terminal.live", { block: blockId },
    async () => ({ approvals: [], text: null })),
  session: (block: string) => transcript.read("session", { block }),
  approve: async (effort: string, blockId: string, id: number | string, decision: string) => {
    if (typeof id !== "number" && typeof id !== "string") throw new Error("approve: a request id");
    if (typeof decision !== "string") throw new Error("approve: a decision");
    const result = terminalResult(await rex.viaEngineMutation("terminal.approve",
      { effort: effortArg(effort), block: blockId, approvalId: id, decision, requestId: randomUUID() }, engineRequired));
    if (!result.applied) throw new Error("approve: not an open question of this block");
    rex.changed({ effort, block: blockId });
  },
  diff: blockDiff,
  capture: async (block: string) => {
    const saved = await rex.viaServe("archived.screen", { block },
      () => legacyDesktopRead("archived.screen", { block }), "compatibility");
    return saved ?? (await screenTail(block)).split("\n").slice(-400).join("\n");
  },
  settings: async (effort: string, global?: boolean): Promise<SettingRow[]> => {
    if (global) return globalSettings();
    const name = effortArg(effort);
    return rex.viaServe("settings", { effort: name },
      () => legacyDesktopRead("settings", { effort: name }), "compatibility");
  },
  projectConfig: async (effort: string, host = "local") => {
    if (host !== "local") throw Error("Project configuration on remote hosts is not supported yet");
    const name = effortArg(effort);
    return rex.viaServe("project.config", { effort: name },
      () => legacyDesktopRead("project.config", { effort: name }), "compatibility");
  },
  projectConfigUpdate: async (effort: string, changes: Record<string, string | null>, host?: string) => {
    if (host !== undefined && host !== "local") throw Error("Project configuration on remote hosts is not supported yet");
    const params = { effort: effortArg(effort), changes };
    const result = await rex.viaEngineMutation("project.config.update", params,
      () => legacyDesktopConfig<"project.config.update", EngineResult<"project.config.update">>("project.config.update", params));
    rex.changed({});
    return result;
  },
  profiles: async (effort: string): Promise<Profile[]> => {
    const name = effortArg(effort);
    return rex.viaServe("profiles", { effort: name },
      () => legacyDesktopRead("profiles", { effort: name }), "compatibility");
  },
  configPatch: async (effort: string, key: string, fields: Record<string, string>, global: boolean) => {
    const scope = settingsScope(effort, global);
    const params = { scope, key, fields };
    const direct = () => legacyDesktopConfig("settings.patch", params);
    if (scopedSettingEditable(key, scope.kind === "global")) await rex.viaEngineMutation("settings.patch", params, direct);
    else await direct();
    setupLoad = null; rex.changed({setup:true});
  },
  configSet: async (effort: string, key: string, value: string, global?: boolean) => {
    const scope = settingsScope(effort, global);
    const params = { scope, key, value };
    const direct = () => legacyDesktopConfig("settings.set", params);
    if (scopedSettingSetEditable(key, value, scope.kind === "global"))
      await rex.viaEngineMutation("settings.set", params, direct);
    else await direct();
    setupLoad = null; rex.changed({setup:true});
  },
  configUnset: async (effort: string, key: string, global?: boolean) => {
    const scope = settingsScope(effort, global);
    const params = { scope, key };
    const direct = () => legacyDesktopConfig("settings.unset", params);
    if (scopedSettingEditable(key, scope.kind === "global")) await rex.viaEngineMutation("settings.unset", params, direct);
    else await direct();
    setupLoad = null; rex.changed({setup:true});
  },
  prompt: async (effort: string, name: string): Promise<PromptFile> => {
    const params = { effort: effortArg(effort), name };
    return rex.viaServe("prompt.read", params, () => legacyDesktopRead("prompt.read", params), "compatibility");
  },
  promptSet: async (effort: string, name: string, text: string | null) => {
    const params = { effort: effortArg(effort), name, text };
    await rex.viaEngineMutation("prompt.write", params, () => legacyDesktopConfig("prompt.write", params));
  },
  which,
  folders: (path?: string | null) => listFolders(path),
  burstCheck: async (effort: string, req: Omit<BurstRequest, "task">): Promise<SkillCheck> => {
    const name = effortArg(effort);
    const options = req ?? {};
    checkDependentPlacement(options);
    const { profile, repo, dir, base, name: burstName, parent, after, skills, without } = options;
    assertSkillList(skills);
    assertSkillList(without);
    return rex.viaServe("burst.check", { effort: name, profile, repo, dir, base, name: burstName, parent, after, skills, without },
      async () => JSON.parse(await cli("rex-effort", ...burstCheckArgs(name, options))), "compatibility");
  },
  operationLookup: async (effort: string, requestId: string) => {
    const target = effortArg(effort);
    if (!validOperationId(requestId)) throw Error("Invalid operation request ID.");
    return rex.viaServe("operation.lookup", { effort: target, requestId }, async () => null, "compatibility");
  },
  reviewAction,
  burst: async (effort: string, req: BurstRequest) => {
    const target = effortArg(effort);
    checkDependentPlacement(req);
    const { profile, repo, dir, base, name, parent, after, skills, without, task, requestId = randomUUID() } = req;
    assertSkillList(skills);
    assertSkillList(without);
    if (!validOperationId(requestId)) throw Error("Invalid burst request ID.");
    const result = await rex.launchViaServe({
      effort: target, profile, repo, dir, base, name, parent, after, skills, without, task, requestId,
    }, async () => (await cli("rex-effort", ...burstArgs(target, req))).trim().split("\n").pop() ?? "");
    rex.burstChanged(target, result);
    return result;
  },
  upkeepPreview: (effort: string, action: UpkeepAction, skip?: string[]) => readUpkeep(upkeepRequest(effort, action, skip)),
  upkeepApply: (effort: string, action: UpkeepAction, expected: UpkeepSelection[], skip?: string[]) => {
    if (!validUpkeepSelection(expected) || !expected.length) throw Error("Confirm a current cleanup preview before applying it.");
    return writeUpkeep(upkeepRequest(effort, action, skip), expected);
  },
  sweep: (effort: string, dry: boolean, skip?: string[]) => legacyUpkeep(effort, "sweep", dry, skip),
  retire: (effort: string, dry: boolean) => legacyUpkeep(effort, "retire", dry),
  doctor: async (effort: string): Promise<string[]> =>
    (await legacyDesktopRead<{ problems: string[] }>("diagnosis", { effort: effortArg(effort) })).problems,
  checkoutActions: async (effort: string) => {
    effortArg(effort);
    return CHECKOUT_ACTIONS.map(action => action.id);
  },
  // The host rechecks the exact checkout from its own state. An older host can use the installed engine before dispatch.
  checkoutAction: async (effort: string, action: string, path: string, name?: string, expected?: CheckoutIdentity): Promise<string> => {
    const choice = CHECKOUT_ACTIONS.find(item => item.id === action);
    if (!choice) throw new Error(`${String(action)}: not a checkout command this rex-effort has`);
    const params = { effort: effortArg(effort), action: choice.id, path, name, expected };
    const timeouts = advancedWorkflowTimeout("checkout.action", choice.id);
    const result = await rex.viaEngineMutation("checkout.action", params,
      () => legacyWorkflow("checkout.action", params, timeouts.workerMs), undefined, timeouts);
    if (result.exitCode) throw new Error(result.text);
    rex.changed({ effort });
    return result.text;
  },
  closeBlock: async (effort: string, blockId: string): Promise<string[]> => {
    if (typeof blockId !== "string" || !/^block:[\w-]{1,64}$/.test(blockId)) throw Error("Invalid Rex block ID.");
    const result = await writeUpkeep({ effort: effortArg(effort), action: "retire", block: blockId, exactBlock: true });
    const trouble = result.resources.find(item => item.status !== "applied");
    if (trouble) throw Error(trouble.reason || "Rex did not close the block.");
    return result.lines;
  },
  archived: (effort: string) => readEffort("archived", effort),
  closeEffort: (effort: string, dry: boolean) => legacyUpkeep(effort, "close", dry),
  handoff: (effort: string) => readEffort("handoff", effort),
  notes: async (effort: string): Promise<Note[]> => {
    const name = effortArg(effort);
    return rex.viaServe("notes", { effort: name },
      () => legacyDesktopRead("notes", { effort: name }), "compatibility");
  },
  addNote: async (effort: string, text: string): Promise<Note[]> => {
    const name = effortArg(effort);
    const note = noteText(text);
    return setupWrites.note(name, note, requestId => legacyDesktopConfig("notes.append", { effort: name, text: note, requestId }));
  },
  newTargets: async (): Promise<SwitchTarget[]> => harnessTargets(await globalSettings(), handlers.which, profileCatalog(rex.viaServe), null),
  newEffort: async (req: unknown): Promise<NewEffort> => {
    const args = newEffortArgs(req, (req as { agent?: unknown } | null)?.agent === undefined ? [] : await handlers.newTargets());
    const { name, dir, agent, model, effort: level } = req as NewEffortRequest;
    if (!(await stat(dir).then((s) => s.isDirectory(), () => false))) throw new Error(`${dir} is not a directory`);
    const selection = folderSelection(dir);
    const intent = { host: "local" as const, name, checkout: dir, agent, model, level };
    const legacy = async (): Promise<NewEffort> => JSON.parse(await cli("rex-effort", ...args));
    const out = await setupWrites.provision("effort.create", intent, async () => {
      const project = await rex.viaEngineMutation("project.inspect", selection, async () => null);
      return project ? { ...intent, expectedProject: project.key } : null;
    }, legacy);
    rex.changed({ portfolio: true });
    return out;
  },
  inspectProject: (effort: string): Promise<ProjectSelection> => inspectSetupProject(effortSelection(effort)),
  projectProvider: (effort: string) => setupProjectProvider(effortSelection(effort)),
  openProjectLead: async (effort: string, host: string, agent?: string, expectedProject?: string): Promise<NewEffort> => {
    if (host !== "local") throw new Error("Project leads on remote hosts are not supported yet");
    return launchProjectLead(effortSelection(effort), agent, expectedProject);
  },
  favorites: async (): Promise<string[]> => favoritesFrom(await globalSettings()),
  // One write at a time, each on the list as the last one left it: two quick stars both land.
  favorite: (kind: unknown, model: unknown, on: unknown): Promise<string[]> => {
    const next = favoriteWrites.then(async () => {
      const list = toggleFavorite(favoritesFrom(await globalSettings()), kind, model, on);
      await setGlobalPreference("model_favorites", JSON.stringify(list));
      return list;
    });
    favoriteWrites = next.catch(() => {});
    return next;
  },
  // Speech to text on this Mac (dictate.ts): the page sends 16 kHz PCM, never a path, model or prompt.
  dictate: (effort: string, blockId: string | null, pcm: string): ReturnType<typeof transcribe> => {
    if (blockId !== null && (typeof blockId !== "string" || !/^block:[0-9A-Za-z-]{1,64}$/.test(blockId))) throw new Error("bad block id");
    checkEffort(effort);
    return dictateWith({ board: handlers.board, settings: handlers.settings, diff: blockDiff }, effort, blockId, pcm);
  },
  dictation: async (start?: boolean) => dictationState(start === true, undefined, await dictationSelection()),
  dictationModels: async (select?: string) => {
    if (select === undefined) return { selected: await dictationSelection(), ollama: await ollamaModels() };
    const ollama = await ollamaModels();
    if (select !== DEFAULT_DICTATION_MODEL && !ollama.names.some((name) => select === OLLAMA_DICTATION_PREFIX + name))
      throw Error("That local dictation model is unavailable. Refresh the model list and try again.");
    await setGlobalPreference("dictation_model", JSON.stringify(select));
    rex.changed({ dictation: true });
    return { selected: select, ollama };
  },
  init: async (session: string) => {
    const name = effortArg(session);
    await setupWrites.provision("effort.init", { name }, async () => {
      const sessions = await rex.viaEngineMutation("call", { method: "session.list" }, async () => null);
      if (!sessions) return null;
      const matches = sessions.sessions.filter(item => item.session_id === name || item.label === name);
      if (matches.length !== 1) throw Error("Choose an exact Rex session to register.");
      return { host: "local", session: matches[0]!.session_id };
    }, async () => ({ name, session: name, path: (await cli("rex-effort", ...effortArgs(name, "init"))).trim() }));
    rex.changed({});
  },
} satisfies Required<Omit<Bridge, "onChange" | "onPatch" | HostMethod>>;


/** What every bridge does on an engine event before passing it on: setup is asked again, a saved key reaches serve. */
export function noteEvent(event: BridgeEvent) {
  if ("setup" in event) setupLoad = null;
  if (credentialRefreshPending && rex.up()) void refreshCredentialEngine();
}

/** Stops what the handlers hold: the engine link and the speech model. */
export function stopHandlers() {
  transcript.stop();
  rex.stop();
  disposeModel();
}

/** A project's Team lead for a checkout on this host, named by its path. */
export async function addLocalProject(path: string, agent?: string): Promise<NewEffort> {
  if (!(await stat(path).then((s) => s.isDirectory(), () => false))) throw new Error(`${path} is not a directory on this host`);
  return launchProjectLead(folderSelection(path), agent);
}
