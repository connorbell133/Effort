import { randomUUID } from "node:crypto";
import { EngineError, checkDependentPlacement, validOperationId, type SettingsScope } from "../../../../engine/node/src/shared/engineProtocol.ts";
import { UnknownDelivery, type SendBinding } from "../../../../engine/node/src/shared/signalProtocol.ts";
import { reviewAction } from "./reviewAction.ts";
import { advancedWorkflowTimeout, type CheckoutIdentity } from "../../../../engine/node/src/shared/advancedWorkflow.ts";
import { applyUpkeep, previewUpkeep, UPKEEP_TIMEOUT_MS } from "../../../../engine/node/src/engine/upkeepOperation.ts";
import { withCommandDeadline } from "../../../../engine/node/src/engine/commandDeadline.ts";
import { validUpkeepAction, validUpkeepSelection, validUpkeepSkip, type UpkeepAction, type UpkeepRequest, type UpkeepSelection } from "../../../../engine/node/src/shared/upkeep.ts";
import type { EngineResult } from "../../../../engine/node/src/shared/engineProtocol.ts";
import { recoveryAgentArgs } from "../../../../engine/node/src/shared/leadRecovery.ts";
import { openInRex } from "./openInRex.ts";
import { openSetupTerminal, setupAction } from "./setupTerminal.ts";
import { engineResources, loadConfig, terminalPrompt } from "../../../../engine/node/src/engine/core.ts";
import { lockDeliveryWork } from "../../../../engine/node/src/engine/signalDelivery.ts";
import { jjDiffProject } from "../../../../engine/node/src/engine/projectConfig.ts";
import { effortHome } from "../../../../engine/node/src/adapters/effortPaths.ts";
import { collectSetup } from "./setup.ts";
import type { GlossarySource } from "../../../../packages/gateway/index.ts";
import { manageLinearKey, retryLinearCredentialAccess } from "../../../../engine/node/src/node/linearCredential.ts";
import { type FSWatcher, watch, watchFile } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { effortRoot } from "./appPath.ts";
import { availableActions, checkoutActionArgs, CHECKOUT_ACTIONS } from "../../../../engine/node/src/shared/checkoutActions.ts";
import { listFolders } from "./folders.ts";
import { assertSkillList, burstArgs, burstCheckArgs, projectConfigArgs, effortArg, effortArgs, newEffortArgs, noteArgs } from "../../../../engine/node/src/adapters/args.ts";
import { createBlockSender } from "../../../../engine/node/src/adapters/blockSend.ts";
import { resolveLeadBinding } from "../../../../engine/node/src/adapters/leadBinding.ts";
import type { LeadBindingResult, ProjectSelection } from "../../../../engine/node/src/shared/projectOpen.ts";
import type { LocalProjectSelection } from "../../../../engine/node/src/shared/provisioning.ts";
import { setupRequests } from "./setupRequests.ts";
import { scopedSettingEditable } from "../../../../engine/node/src/shared/settingsPolicy.ts";
import { TERMINAL_KEYS } from "../../../../engine/node/src/shared/effort.ts";
import type {
  BlockDiff,
  BlockLive,
  BlockModels,
  BlockSession,
  Bridge,
  BridgeEvent,
  BurstRequest,
  SkillCheck,
  NewEffort,
  NewEffortRequest,
  Note,
  TranscriptQuery,
  Profile,
  PromptFile,
  ReopenResult,
  SettingRow,
  SwitchTarget,
} from "../../../../engine/node/src/shared/effort.ts";
import * as rex from "./rexConnection.ts";
import { cli, loginPath, which } from "./cli.ts";
import { capFiles, checkoutDiff, nothing, parsePatch } from "./diff.ts";
import { blockHarness } from "../../../../engine/node/src/adapters/commands.ts";
import { harnessFor } from "../../../../engine/node/src/adapters/harness/index.ts";
import { harnessTargets, switchArgs, switchBlock, switchRequest, switchTargets } from "./switchHarness.ts";
import { favoritesFrom, toggleFavorite } from "../../../../engine/node/src/shared/favorites.ts";
import type { HostMethod } from "../../../../engine/node/src/shared/hostIds.ts";
import { PENDING } from "./http.ts";
import { checkEffort, STATE_DIR } from "../../../../engine/node/src/adapters/effortPaths.ts";
import { fileRoots, findTexts, readText } from "./files.ts";
import { recordedLog, recordedScreen, chatImage, chatSlice } from "../../../../engine/node/src/adapters/transcriptHistory.ts";
import { readUpload, saveUpload } from "./uploads.ts";
import { DEFAULT_DICTATION_MODEL, OLLAMA_DICTATION_PREFIX } from "../../../../engine/node/src/shared/dictation.ts";
import { ollamaModels } from "./ollamaDictation.ts";
import { boardTerms, dispose as disposeModel, dictationState, glossary, transcribe } from "./dictate.ts";

/** The desktop app sets how a file opens (Electron's shell.openPath); a headless bridge has none. */
let openPath: ((file: string) => Promise<string>) | null = null;
export const setOpenPath = (open: (file: string) => Promise<string>) => { openPath = open; };

const setupWrites = setupRequests(rex.viaEngineMutation);
export const setSetupJournal = (directory: string) => setupWrites.useJournal(directory);
const folderSelection = (checkout: string): LocalProjectSelection => ({ host: "local", checkout });
const effortSelection = (effort: string): LocalProjectSelection => ({ host: "local", effort: effortArg(effort) });
const selectionArgs = (selection: LocalProjectSelection) => selection.checkout === undefined
  ? effortArgs(selection.effort, "project-lead", "--json")
  : ["project-lead", "--repo=" + selection.checkout, "--json"];

const legacyProject = async <T>(selection: LocalProjectSelection, ...opts: string[]): Promise<T> =>
  JSON.parse((await cli("rex-effort", ...selectionArgs(selection), ...opts)).trim().split("\n").at(-1)!);

export const inspectSetupProject = (selection: LocalProjectSelection): Promise<ProjectSelection> =>
  rex.viaServe("project.inspect", selection, () => legacyProject(selection, "--inspect"), "compatibility");

export const setupProjectProvider = (selection: LocalProjectSelection) =>
  rex.viaServe("project.provider", selection, () => legacyProject(selection, "--provider"), "compatibility");

export function setupProjectGit(effort: string, expectedProject?: string) {
  const selection = effortSelection(effort);
  return rex.viaEngineMutation("project.git", { host: "local", effort: effortArg(effort), expectedProject },
    () => legacyProject<EngineResult<"project.git">>(selection,
      ...(expectedProject ? ["--initialize-git", "--project-key=" + expectedProject] : ["--git-state"])));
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
  return rex.viaServe(command, { effort }, async () => JSON.parse(await cli("rex-effort", "-e", effort, command, "--json")));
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
  async () => JSON.parse(await cli("rex-effort", "settings", "--global", "--json")), "compatibility");
export const setGlobalPreference = (key: string, value: string) =>
  rex.viaEngineMutation("settings.set", { scope: { kind: "global" }, key: "burst." + key, value },
    () => cli("rex-effort", "config", "set", key, value, "--global"));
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

/** How much of a block's screen and scrollback the terminal view shows. */
const SCREEN_LINES = 400;

/** The block's foreground process, as Rex reports it. */
async function foregroundOf(blockId: string) {
  const proc = await rex.viaServe("block", { block: blockId, method: "process" }, async () =>
    JSON.parse(await cli("rex", "block", "call", "-s", blockId, "-b", blockId, "process", "{}")),
  );
  return proc.foreground ?? proc.child ?? {};
}

/**
 * The harness a block runs (the board's, else its foreground process), with its folder and command line; harness null
 * for a shell.
 */
async function harnessIn(blockId: string, board?: unknown) {
  const fg = await foregroundOf(blockId);
  const harness = blockHarness(board, fg);
  const args = harness && fg.pid ? await cli("ps", "-ww", "-o", "args=", "-p", String(fg.pid)).catch(() => "") : "";
  return { harness, cwd: String(fg.cwd ?? ""), args };
}

async function leadBinding(effort: string, block: string, project: string): Promise<LeadBindingResult> {
  if (typeof project !== "string") return null;
  const name = effortArg(effort);
  return rex.viaServe("project.lead.binding", { host: "local", effort: name, block, project }, async () => {
    const cfg = loadConfig(checkEffort(name));
    return cfg._path ? resolveLeadBinding(name, block, project, cfg, JSON.parse(await readFile(cfg.state, "utf8")), () => foregroundOf(block)) : null;
  }, "compatibility");
}

/** session (a thread) → the block it is recorded for: whose chat a server's live change is. */
const sessionBlocks = new Map<string, string>();
const listening = new Set<unknown>();

/**
 * A block's harness server and the session its record names: only a session recorded for a block of the human's
 * efforts (effort state), so a caller never names a thread itself.
 */
async function serverOf(blockId: unknown) {
  if (typeof blockId !== "string" || !/^block:[\w-]{1,64}$/.test(blockId)) throw new Error("a block id");
  const known = await recordedLog(STATE_DIR, blockId);
  const server = (known?.session && harnessFor(known.kind)?.server) || null;
  if (server && known?.session) {
    sessionBlocks.set(known.session, blockId);
    if (!listening.has(server)) {
      listening.add(server);
      server.onChange((session) => {
        const block = sessionBlocks.get(session);
        if (block) rex.liveChanged(block);
      });
    }
  }
  return { server, session: known?.session ?? null };
}

/**
 * A block's slash commands: from its foreground process (which harness, in which folder, with which command line) and
 * what that harness loads, read on each ask. Implementation note: reads this Mac's files, also for a block on another host.
 */
async function commandsOf(blockId: string, board?: unknown) {
  const { harness, cwd, args } = await harnessIn(blockId, board);
  return (await harnessFor(harness)?.commands({ home: homedir(), cwd, args })) ?? [];
}

// Implementation note: watches every transcript ever viewed, until quit; drop old ones if that grows past a handful.
// fs.watch is instant but misses two cases: a file not there yet when the chat opens (watch throws), and a file
// replaced under its path (the watcher follows the old inode). A 2 s stat poll by path (watchFile) catches both,
// and a "rename" drops the watcher so the next read arms a fresh one.
const watchers = new Map<string, FSWatcher | null>();
function watchTranscript(blockId: string, path: string) {
  if (!watchers.has(path)) watchFile(path, { interval: 2000 }, (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size) rex.liveChanged(blockId);
  });
  if (watchers.get(path)) return;
  try {
    const w = watch(path, (event) => {
      if (event === "rename") {
        w.close();
        watchers.set(path, null);
      }
      rex.liveChanged(blockId);
    });
    w.on("error", () => watchers.set(path, null));
    watchers.set(path, w);
  } catch {
    watchers.set(path, null); // file not there yet: the poll says when it is
  }
}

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
  if (live) return { blocks: home.blocks, block: live, host: live.host ?? home.host, archived: false as const };
  const closed = (await handlers.archived(effort)).find((block) => block.id === id);
  if (closed) return { blocks: home.blocks, block: closed, host: home.host, archived: true as const };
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
  const { blocks, block, host, archived } = await effortBlock(effort, blockId);
  if (host !== "local") return nothing("This block runs on another host.");
  const own = block.cwd ? await checkoutDiff(block.cwd, recorded === true, () => {
    try { return jjDiffProject(loadConfig(checkEffort(effort)), blocks, block.cwd); }
    catch { return null; } // Ownership must resolve unambiguously before running jj.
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

/** The checkout commands the CLI these handlers run has: its own commands.json, read on each ask (a newer CLI may add one). */
async function cliCheckoutActions(): Promise<string[]> {
  try {
    return availableActions(Object.keys(JSON.parse(await readFile(join(engineResources, "src/engine/commands.json"), "utf8"))));
  } catch {
    return [];
  }
}

const upkeepTimeout = { timeoutMs: UPKEEP_TIMEOUT_MS + 2000 };
const upkeepRequest = (effort: string, action: UpkeepAction, skip?: string[]): UpkeepRequest => {
  if (!validUpkeepAction(action) || !validUpkeepSkip(skip)) throw Error("Invalid upkeep action or skip list.");
  return { effort: effortArg(effort), action, ...(skip?.length ? { skip } : {}) };
};
async function localUpkeep<T>(params: UpkeepRequest, call: (cfg: ReturnType<typeof loadConfig>) => Promise<T>): Promise<T> {
  await loginPath();
  return withCommandDeadline(Date.now() + UPKEEP_TIMEOUT_MS, () => call(loadConfig(params.effort, { allowPath: false })));
}
const readUpkeep = (params: UpkeepRequest) =>
  rex.viaEngineMutation("upkeep.preview", params, () => localUpkeep(params, cfg => previewUpkeep(cfg, params)), undefined, upkeepTimeout);
async function writeUpkeep(params: UpkeepRequest, expected?: UpkeepSelection[]) {
  const result = await rex.viaEngineMutation("upkeep.apply", { ...params, expected },
    () => localUpkeep(params, cfg => applyUpkeep(cfg, params, expected)), undefined, upkeepTimeout);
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

const standaloneSend = createBlockSender({
  foreground: foregroundOf,
  projectLead: async (effort) => {
    const config = loadConfig(checkEffort(effort));
    return config._path ? { config, state: JSON.parse(await readFile(config.state, "utf8")) } : null;
  },
  leadBinding,
  recordedLog: (block) => recordedLog(STATE_DIR, block),
  rex: (...args) => cli("rex", ...args),
  changed: () => {},
  lockWork: async (effort, block, signal) => {
    const cfg = loadConfig(checkEffort(effort));
    if (cfg._path) return lockDeliveryWork(cfg, block, signal);
  },
});

// IPC and HTTP serve the same request handlers.
export const handlers = {
  setupStatus,
  openSetupTerminal: async (id: string) => {
    const open = openPath;
    if (!open) throw new Error("Setup actions open a Terminal window: use the Effort desktop app on this Mac.");
    const conf = loadBurst({}), profile = conf.profiles?.[conf.default] ?? {}, harness = conf.agents?.[profile.agent || "claude"] ?? {};
    const selected = harness.kind || profile.agent || "claude";
    const kind = ["claude","codex"].includes(selected) && new RegExp(`^${selected}(?:\\s|$)`).test(harness.cmd || "") ? selected : "custom";
    await openSetupTerminal(setupAction(id,kind,effortRoot(),effortHome(),process.env.GH_HOST || "github.com"),file => open(file));
  },
  saveLinearKey: (key: string) => changeLinearKey(key, false),
  removeLinearKey: () => changeLinearKey(undefined, true),
  // From serve's model (milliseconds); the process path (a collect and gh calls per effort) only while serve is down.
  portfolio: rex.portfolio,
  board: (effort: string) => readEffort("board", effort),
  // GitHub now: on window focus and after a merge. Without serve nothing polls: the next board asks gh itself.
  poll: rex.poll,
  transcript: async (blockId: string) => (await chatSlice(STATE_DIR, blockId, null, watchTranscript)).messages,
  transcriptSlice: (blockId: string, q: TranscriptQuery = {}) =>
    chatSlice(STATE_DIR, blockId, q && typeof q === "object" ? q : {}, watchTranscript),
  toolImage: async (blockId: string, tool: string, index: number) => {
    if (typeof blockId !== "string" || !/^block:[0-9A-Za-z-]{1,64}$/.test(blockId)) throw new Error("bad block id");
    if (typeof tool !== "string") throw new Error("bad tool id");
    return chatImage(STATE_DIR, blockId, tool, index);
  },
  leadBinding,
  send: async (effort: string, block: string, text: string, binding?: SendBinding) => {
    const params = { effort: effortArg(effort), block, text, binding };
    try {
      const result = await rex.viaEngineMutation("block.send", params, async () => {
        await standaloneSend(effort, block, text, binding);
        return { status: "delivered", message: "Message sent." };
      }, undefined, { timeoutMs: 120_000 });
      if (result.status !== "delivered") throw Error(result.message);
      rex.changed({ effort, block });
    } catch (error) {
      if (error instanceof EngineError && ["timeout_after_dispatch", "disconnected_after_dispatch"].includes(error.code))
        throw new UnknownDelivery(error);
      throw error;
    }
  },
  key: async (effort: string, blockId: string, key: string) => {
    if (!(TERMINAL_KEYS as readonly string[]).includes(key)) throw new Error(`key: one of ${TERMINAL_KEYS.join(", ")}`);
    await cli("rex", "send-key", "-b", blockId, key);
    rex.changed({ effort, block: blockId }); // its screen changed: the peek reads it again
  },
  answerPrompt: async (effort: string, blockId: string, kind: string, label: string) => {
    if (typeof kind !== "string" || typeof label !== "string") throw new Error("answerPrompt: a prompt kind and a choice");
    // The screen now, not a cached one: the keys go only to the prompt that is on it, never to one that replaced it.
    captures.delete(blockId);
    const choice = terminalPrompt(await screenTail(blockId), kind)?.choices.find((c) => c.label === label);
    if (!choice) throw new Error("answerPrompt: that prompt is no longer on the block's screen");
    for (const key of choice.keys) await cli("rex", "send-key", "-b", blockId, key);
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
    // A Rex block id, never a flag: it goes on rex-effort's command line.
    if (typeof blockId !== "string" || !/^block:[\w-]+$/.test(blockId)) throw new Error("reopen: a block id");
    const out: ReopenResult = JSON.parse((await cli("rex-effort", ...effortArgs(effort, "reopen", blockId, "--json"))).trim().split("\n").at(-1)!);
    rex.changed({ effort });
    return out;
  },
  commands: commandsOf,
  models: async (blockId: string, board?: unknown): Promise<BlockModels | null> => {
    // A Rex block id, never a flag: it goes on rex's command line.
    if (typeof blockId !== "string" || !/^block:[\w-]+$/.test(blockId)) throw new Error("models: a block id");
    const { harness, cwd, args } = await harnessIn(blockId, board);
    const adapter = harnessFor(harness);
    if (!adapter) return null;
    if (!adapter.models) {
      // This kind has no model list of its own, but its picker can still switch to another harness.
      return { harness: harness as BlockModels["harness"], models: [], efforts: [], fast: false, current: { model: null, effort: null, fast: null } };
    }
    const known = await recordedLog(STATE_DIR, blockId);
    return adapter.models({ home: homedir(), cwd, args }, known?.path ?? null, known?.session ?? null);
  },
  profileModels: async (kind: unknown) => {
    const list = harnessFor(kind)?.models;
    return list ? (await list({ home: homedir(), cwd: homedir(), args: "" }, null, null)).models : [];
  },
  switchTargets: async (effort: string, blockId: string): Promise<SwitchTarget[]> => {
    const block = await switchBlock(effort, blockId, handlers.board);
    return switchTargets(block, await handlers.settings(effort), handlers.which, homedir());
  },
  switchCheck: async (effort: string, blockId: string, agent: string, model: string): Promise<SkillCheck> => {
    const targets = await handlers.switchTargets(effort, blockId);
    const fallback = async (): Promise<SkillCheck> =>
      JSON.parse(await cli("rex-effort", ...switchArgs(effort, blockId, agent, model, targets, undefined, true)));
    return rex.viaEngineMutation("switch.check", switchRequest(effort, blockId, agent, model, targets), fallback,
      undefined, advancedWorkflowTimeout("switch.check"));
  },
  switchHarness: async (effort: string, blockId: string, agent: string, model: string, without?: string[]): Promise<string> => {
    const targets = await handlers.switchTargets(effort, blockId);
    const result = await rex.viaEngineMutation("switch.harness", switchRequest(effort, blockId, agent, model, targets, without), async () => {
      const text = await cli("rex-effort", ...switchArgs(effort, blockId, agent, model, targets, without));
      return text.trim().split("\n").at(-1)!;
    }, undefined, advancedWorkflowTimeout("switch.harness"));
    rex.changed({ effort });
    if (typeof result !== "string") for (const warning of result.warnings ?? []) console.error(warning);
    return typeof result === "string" ? result : result.block;
  },
  live: async (blockId: string): Promise<BlockLive> => {
    const { server, session } = await serverOf(blockId);
    return server && session ? server.live(homedir(), session) : { approvals: [], text: null };
  },
  // The block's current session as its harness recorded it (the record names the file, never the caller), followed as
  // the chat is: a write to it is the block's change.
  session: async (blockId: string): Promise<BlockSession | null> => {
    if (typeof blockId !== "string" || !/^block:[\w-]{1,64}$/.test(blockId)) throw new Error("session: a block id");
    const known = await recordedLog(STATE_DIR, blockId);
    const read = known && harnessFor(known.kind)?.session;
    if (!known || !read) return null;
    watchTranscript(blockId, known.path);
    return read(known.path, known.session, homedir());
  },
  approve: async (effort: string, blockId: string, id: number | string, decision: string) => {
    if (typeof id !== "number" && typeof id !== "string") throw new Error("approve: a request id");
    if (typeof decision !== "string") throw new Error("approve: a decision");
    const { server, session } = await serverOf(blockId);
    // Only a question this block's own thread asks now: the id is looked up there, never passed on as it came.
    if (!server || !session || !(await server.approve(homedir(), session, id, decision))) throw new Error("approve: not an open question of this block");
    rex.changed({ effort, block: blockId });
  },
  diff: blockDiff,
  capture: async (blockId: string) => {
    const saved = await recordedScreen(STATE_DIR, blockId); // a closed block's saved scrollback
    return (saved ? await readFile(saved, "utf8") : await screenTail(blockId)).split("\n").slice(-SCREEN_LINES).join("\n");
  },
  settings: async (effort: string, global?: boolean): Promise<SettingRow[]> => {
    if (global) return globalSettings();
    const name = effortArg(effort);
    return rex.viaServe("settings", { effort: name },
      async () => JSON.parse(await cli("rex-effort", ...effortArgs(name, "settings", "--json"))), "compatibility");
  },
  projectConfig: async (effort: string, host = "local") => {
    if (host !== "local") throw Error("Project configuration on remote hosts is not supported yet");
    const name = effortArg(effort);
    return rex.viaServe("project.config", { effort: name },
      async () => JSON.parse(await cli("rex-effort", ...projectConfigArgs(name, host))), "compatibility");
  },
  projectConfigUpdate: async (effort: string, changes: Record<string, string | null>, host?: string) => {
    if (host !== undefined && host !== "local") throw Error("Project configuration on remote hosts is not supported yet");
    const result = await rex.viaEngineMutation("project.config.update", { effort: effortArg(effort), changes },
      async () => JSON.parse(await cli("rex-effort", ...projectConfigArgs(effort, host, changes))));
    rex.changed({});
    return result;
  },
  profiles: async (effort: string): Promise<Profile[]> => {
    const name = effortArg(effort);
    return rex.viaServe("profiles", { effort: name },
      async () => JSON.parse(await cli("rex-effort", ...effortArgs(name, "profiles", "--json"))), "compatibility");
  },
  configPatch: async (effort: string, key: string, fields: Record<string, string>, global: boolean) => {
    const scope = settingsScope(effort, global);
    const direct = () => cli("rex-effort", ...effortArgs(effort, "config", "patch", key, JSON.stringify(fields), ...(global ? ["--global"] : [])));
    if (scopedSettingEditable(key, scope.kind === "global")) await rex.viaEngineMutation("settings.patch", { scope, key, fields }, direct);
    else await direct();
    setupLoad = null; rex.changed({setup:true});
  },
  configSet: async (effort: string, key: string, value: string, global?: boolean) => {
    const scope = settingsScope(effort, global);
    const direct = () => cli("rex-effort", ...effortArgs(effort, "config", "set", key, value, ...(global ? ["--global"] : [])));
    if (scopedSettingEditable(key, scope.kind === "global")) await rex.viaEngineMutation("settings.set", { scope, key, value }, direct);
    else await direct();
    setupLoad = null; rex.changed({setup:true});
  },
  configUnset: async (effort: string, key: string, global?: boolean) => {
    const scope = settingsScope(effort, global);
    const direct = () => cli("rex-effort", ...effortArgs(effort, "config", "unset", key, ...(global ? ["--global"] : [])));
    if (scopedSettingEditable(key, scope.kind === "global")) await rex.viaEngineMutation("settings.unset", { scope, key }, direct);
    else await direct();
    setupLoad = null; rex.changed({setup:true});
  },
  prompt: async (effort: string, name: string): Promise<PromptFile> =>
    rex.viaServe("prompt.read", { effort: effortArg(effort), name },
      async () => JSON.parse(await cli("rex-effort", ...effortArgs(effort, "prompt", "--json", "--", name))), "compatibility"),
  promptSet: async (effort: string, name: string, text: string | null) => {
    // Options before "--", so neither name nor text can become a flag; --set=TEXT keeps a text starting with "-" whole.
    await rex.viaEngineMutation("prompt.write", { effort: effortArg(effort), name, text },
      () => cli("rex-effort", ...effortArgs(effort, "prompt", ...(text === null ? ["--unset"] : [`--set=${text}`]), "--", name)));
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
    JSON.parse(await cli("rex-effort", ...effortArgs(effort, "doctor", "--json"))).problems,
  checkoutActions: async (effort: string) => {
    effortArg(effort);
    return cliCheckoutActions();
  },
  // The host rechecks the exact checkout from its own state. An older host can use the standalone CLI before dispatch.
  checkoutAction: async (effort: string, action: string, path: string, name?: string, expected?: CheckoutIdentity): Promise<string> => {
    const choice = CHECKOUT_ACTIONS.find(item => item.id === action);
    if (!choice) throw new Error(`${String(action)}: not a checkout command this rex-effort has`);
    const result = await rex.viaEngineMutation("checkout.action", { effort: effortArg(effort), action: choice.id, path, name, expected }, async () => {
      const available = await cliCheckoutActions();
      if (!available.includes(action)) throw new Error(`${String(action)}: not a checkout command this rex-effort has`);
      const home = await handlers.board(effort);
      const args = checkoutActionArgs(action, path, home.checkouts ?? [], available, name, expected);
      return (await cli("rex-effort", ...effortArgs(effort, ...args))).trim();
    }, undefined, advancedWorkflowTimeout("checkout.action", choice.id));
    if (typeof result !== "string" && result.exitCode) throw new Error(result.text);
    rex.changed({ effort });
    return typeof result === "string" ? result : result.text;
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
      async () => JSON.parse(await cli("rex-effort", ...effortArgs(name, "note", "--json"))), "compatibility");
  },
  addNote: async (effort: string, text: string): Promise<Note[]> => {
    const args = noteArgs(effort, text);
    return setupWrites.note(effort, text.trim(), async () => JSON.parse(await cli("rex-effort", ...args)));
  },
  newTargets: async (): Promise<SwitchTarget[]> => harnessTargets(await globalSettings(), handlers.which, homedir(), null, null),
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
      const { sessions } = await rex.viaServe("call", { method: "session.list" },
        async () => JSON.parse(await cli("rex", "session", "list", "--json")), "compatibility");
      const matches = sessions.filter(item => item.session_id === name || item.label === name);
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
  rex.stop();
  disposeModel();
}

/** A project's Team lead for a checkout on this host, named by its path. */
export async function addLocalProject(path: string, agent?: string): Promise<NewEffort> {
  if (!(await stat(path).then((s) => s.isDirectory(), () => false))) throw new Error(`${path} is not a directory on this host`);
  return launchProjectLead(folderSelection(path), agent);
}
