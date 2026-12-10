import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { createProjectFolder } from "./projectFolder";
import { ownsActiveLead, recordedLead } from "./leadBinding";
import { sameBinding, type LeadBinding, type TerminalLead, type ProjectSelection } from "../shared/projectOpen";
import { recoveryAgentArgs } from "../shared/leadRecovery";
import { registerTerminalBridge } from "./terminalBridge";
import { openInRex } from "./openInRex";
import { openSetupTerminal, setupAction } from "./setupTerminal";
import { loadConfig } from "../engine/core";
import { jjDiffProject } from "../engine/projectConfig";
import { loadBurst } from "../engine/burst";
import { effortHome } from "./effortPaths";
import { pathToFileURL } from "node:url";
import { collectSetup } from "./setup";
import { trustedCredentialFrame } from "./setupBoundary";
import { desktopSetupMethods, publicHandlers } from "../shared/setup";
import { manageLinearKey, retryLinearCredentialAccess } from "../node/linearCredential";
import { type FSWatcher, watch, watchFile } from "node:fs";
import { access, readFile, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { burstArgs, burstCheckArgs, projectConfigArgs, effortArg, effortArgs, newEffortArgs, noteArgs, sendArgs, upkeepArgs } from "./args";
import { TERMINAL_KEYS } from "../shared/effort";
import type {
  ArchivedBlock,
  BlockDiff,
  BlockLive,
  BlockModels,
  BlockSession,
  Bridge,
  BurstRequest,
  SkillCheck,
  EffortHome,
  Handoff,
  NewEffort,
  Note,
  TranscriptQuery,
  Profile,
  PromptFile,
  SettingRow,
  SwitchTarget,
} from "../shared/effort";
import * as rex from "./rexConnection";
import { cli, which } from "./cli";
import { capFiles, checkoutDiff, nothing, parsePatch } from "./diff";
import { blockHarness } from "./commands";
import { harnessFor } from "./harness";
import { harnessTargets, switchArgs, switchBlock, switchTargets } from "./switchHarness";
import { favoritesFrom, toggleFavorite } from "../shared/favorites";
import { PENDING, serveBridge } from "./http";
import { checkEffort, STATE_DIR } from "./effortPaths";
import { fileRoots, findTexts, readText } from "./files";
import { recordedLog, recordedScreen, chatImage, chatSlice } from "./transcriptHistory";
import { readUpload, saveUpload } from "./uploads";
import { DEFAULT_DICTATION_MODEL, OLLAMA_DICTATION_PREFIX } from "../shared/dictation";
import { ollamaModels } from "./ollamaDictation";
import { boardTerms, dispose as disposeModel, dictationState, glossary, transcribe } from "./dictate";

async function launchProjectLead(...args: string[]): Promise<NewEffort> {
  const output = await cli("rex-effort", ...args);
  const result: NewEffort = JSON.parse(output.trim().split("\n").at(-1)!);
  rex.changed({ portfolio: true });
  return result;
}

function readEffort<T>(command: string, name: string): Promise<T> {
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
  setupLoad = refreshCredentialEngine().then(() => collectSetup(rex.up(), credentialRefreshPending)).then(snapshot => ({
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
const globalSettings = async (): Promise<SettingRow[]> => JSON.parse(await cli("rex-effort", "settings", "--global", "--json"));
const dictationSelection = () => {
  const saved: unknown = loadBurst({}).dictation_model;
  return typeof saved === "string" && saved.startsWith(OLLAMA_DICTATION_PREFIX) ? saved : DEFAULT_DICTATION_MODEL;
};
let favoriteWrites: Promise<unknown> = Promise.resolve();

/** How much of a block's screen and scrollback the terminal view shows. */
const SCREEN_LINES = 400;

const sending = new Map<string, Promise<void>>(); // block id → its last send, which the next one waits for
/** The block's foreground process, as Rex reports it. */
async function foregroundOf(blockId: string) {
  const proc = await rex.viaServe<any>("block", { block: blockId, method: "process" }, async () =>
    JSON.parse(await cli("rex", "block", "call", "-b", blockId, "process", "{}")),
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

async function leadBinding(effort: string, block: string, project: string): Promise<LeadBinding | null> {
  const cfg = loadConfig(checkEffort(effort));
  if (!cfg._path || typeof project !== "string") return null;
  const state = JSON.parse(await readFile(cfg.state, "utf8"));
  const saved = recordedLead(effort, block, project, cfg, state);
  if (!saved) return null;
  const { binding, path } = saved;
  const current = blockHarness(undefined, await foregroundOf(block));
  if (current !== binding.kind || !(await stat(path).catch(() => null))?.isFile()) return null;
  const server = harnessFor(current)?.server;
  if (server && !await server.ready(homedir(), binding.session)) return null;
  return binding;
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
  return rex.viaServe<string>("screen", { block: blockId, bytes: 65536 }, () => {
    const hit = captures.get(blockId);
    if (hit && Date.now() - hit.at < 2000) return hit.text;
    const text = cli("rex", "capture", "-b", blockId, "--trim", "--unwrap");
    captures.set(blockId, { at: Date.now(), text });
    text.catch(() => captures.delete(blockId));
    return text;
  });
}

/** Runs an upkeep command that prints a JSON list of lines; dry leaves out --yes. */
async function lines(effort: string, cmd: "sweep" | "retire" | "archive", dry: boolean, extra: string[] = []): Promise<string[]> {
  const out: string[] = JSON.parse(await cli("rex-effort", ...upkeepArgs(effort, cmd, dry, extra)));
  if (!dry) rex.changed({ effort });
  return out;
}

/**
 * Whisper's glossary for a dictation into `blockId` of `effort` (dictate.ts): the board's names, the effort's
 * dictation_vocabulary, then the files the block changed. Built for each segment (about 50 ms, beside the model's
 * queue): no cache. Each part is left out when it fails or takes over 3 s.
 */
async function effortGlossary(effort: string, blockId: string | null): Promise<string> {
  const soon = <T,>(p: Promise<T>, none: T) => Promise.race([p.catch(() => none), new Promise<T>((r) => setTimeout(() => r(none), 3000))]);
  const [home, rows, diff] = await Promise.all([
    soon(handlers.board(effort), null),
    soon(handlers.settings(effort), [] as SettingRow[]),
    blockId ? soon(blockDiff(effort, blockId), null) : null,
  ]);
  const vocab = rows.find((r) => r.key === "dictation_vocabulary")?.value;
  const [general, others, own] = home ? boardTerms(home, blockId) : [[effort], [], []];
  return glossary([general!, others!, Array.isArray(vocab) ? vocab.map(String) : [], own!, (diff?.files ?? []).slice(0, 40).map((f) => f.path)]);
}

// IPC and HTTP serve the same request handlers.
const handlers = {
  setupStatus,
  openSetupTerminal: async (id: string) => {
    const conf = loadBurst({}), profile = conf.profiles?.[conf.default] ?? {}, harness = conf.agents?.[profile.agent || "claude"] ?? {};
    const selected = harness.kind || profile.agent || "claude";
    const kind = ["claude","codex"].includes(selected) && new RegExp(`^${selected}(?:\\s|$)`).test(harness.cmd || "") ? selected : "custom";
    await openSetupTerminal(setupAction(id,kind,dirname(app.getAppPath()),effortHome(),process.env.GH_HOST || "github.com"),file => shell.openPath(file));
  },
  saveLinearKey: (key: string) => changeLinearKey(key, false),
  removeLinearKey: () => changeLinearKey(undefined, true),
  // From serve's model (milliseconds); the process path (a collect and gh calls per effort) only while serve is down.
  portfolio: rex.portfolio,
  board: (effort: string) => readEffort<EffortHome>("board", effort),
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
  send: (effort: string, blockId: string, text: string, binding?: LeadBinding | TerminalLead) => {
    if (typeof blockId !== "string" || !/^block:[\w-]{1,64}$/.test(blockId)) return Promise.reject(new Error("send: a block id"));
    if (typeof text !== "string") return Promise.reject(new Error("send: text"));
    // One at a time per block: two sends at once (a picker's /model and a message) interleave their typing.
    const done = (sending.get(blockId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (binding !== undefined) {
        const changed = () => Error("The Team Lead conversation changed. Reconnect before sending.");
        if (!binding || binding.effort !== effort || binding.block !== blockId) throw changed();
        if (binding.kind === "opencode") {
          const cfg = loadConfig(checkEffort(effort));
          if (!cfg._path || !ownsActiveLead(blockId, binding.project, cfg, JSON.parse(await readFile(cfg.state, "utf8"))) ||
              blockHarness(undefined, await foregroundOf(blockId)) !== "opencode") throw changed();
        } else if (!sameBinding(binding, await leadBinding(effort, blockId, binding.project))) throw changed();

        if (binding.kind === "codex" && !text.startsWith("/")) {
          const sent = await harnessFor(binding.kind)!.server!.send(homedir(), binding.session, text);
          if (!sent) throw Error("The Codex thread is unavailable. Reconnect before sending.");
        } else {
          await cli("rex", ...sendArgs(blockId, text));
          const pause = harnessFor(binding.kind)?.submitPause;
          if (pause) await new Promise(r => setTimeout(r, pause));
          await cli("rex", "send-key", "-b", blockId, "enter");
        }
        rex.changed({ effort, block: blockId });
        return;
      }
      // Which harness is asked beside the typing, so a Claude send waits on nothing more than before.
      const harness = foregroundOf(blockId).then((fg) => blockHarness(undefined, fg), () => null);
      // A slash command stays typed: it is the TUI's (Codex's /model), not a message for the model.
      const known = text.startsWith("/") ? null : await recordedLog(STATE_DIR, blockId);
      const server = known?.session && harnessFor(known.kind)?.server?.send;
      if (server && harnessFor(await harness) === harnessFor(known.kind) && (await server(homedir(), known.session!, text))) {
        rex.changed({ effort, block: blockId }); // a turn over the harness's own server: nothing typed into the terminal
        return;
      }
      await cli("rex", ...sendArgs(blockId, text)); // straight to Rex, as `rex-effort send` does: the text, then Enter
      const pause = harnessFor(await harness)?.submitPause;
      if (pause) await new Promise((r) => setTimeout(r, pause));
      await cli("rex", "send-key", "-b", blockId, "enter");
      rex.changed({ effort, block: blockId }); // the block is working now: don't serve its board as it was
    });
    sending.set(blockId, done);
    return done;
  },
  key: async (effort: string, blockId: string, key: string) => {
    if (!(TERMINAL_KEYS as readonly string[]).includes(key)) throw new Error(`key: one of ${TERMINAL_KEYS.join(", ")}`);
    await cli("rex", "send-key", "-b", blockId, key);
    rex.changed({ effort, block: blockId }); // its screen changed: the peek reads it again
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
    return JSON.parse(await cli("rex-effort", ...switchArgs(effort, blockId, agent, model, targets, undefined, true)));
  },
  switchHarness: async (effort: string, blockId: string, agent: string, model: string, without?: string[]) => {
    const targets = await handlers.switchTargets(effort, blockId);
    const out = await cli("rex-effort", ...switchArgs(effort, blockId, agent, model, targets, without));
    rex.changed({ effort });
    return out.trim().split("\n").at(-1)!;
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
  settings: async (effort: string, global?: boolean): Promise<SettingRow[]> =>
    global ? globalSettings() : JSON.parse(await cli("rex-effort", ...effortArgs(effort, "settings", "--json"))),
  projectConfig: async (effort: string, host?: string) =>
    JSON.parse(await cli("rex-effort", ...projectConfigArgs(effort, host))),
  projectConfigUpdate: async (effort: string, changes: Record<string, string | null>, host?: string) => {
    const result = JSON.parse(await cli("rex-effort", ...projectConfigArgs(effort, host, changes)));
    rex.changed({});
    return result;
  },
  profiles: async (effort: string): Promise<Profile[]> =>
    JSON.parse(await cli("rex-effort", ...effortArgs(effort, "profiles", "--json"))),
  configPatch: async (effort: string, key: string, fields: Record<string, string>, global: boolean) => {
    await cli("rex-effort", ...effortArgs(effort, "config", "patch", key, JSON.stringify(fields), ...(global ? ["--global"] : [])));
    setupLoad = null; rex.changed({setup:true});
  },
  configSet: async (effort: string, key: string, value: string, global?: boolean) => {
    await cli("rex-effort", ...effortArgs(effort, "config", "set", key, value, ...(global ? ["--global"] : [])));
    setupLoad = null; rex.changed({setup:true});
  },
  configUnset: async (effort: string, key: string, global?: boolean) => {
    await cli("rex-effort", ...effortArgs(effort, "config", "unset", key, ...(global ? ["--global"] : [])));
    setupLoad = null; rex.changed({setup:true});
  },
  prompt: async (effort: string, name: string): Promise<PromptFile> =>
    JSON.parse(await cli("rex-effort", ...effortArgs(effort, "prompt", "--json", "--", name))),
  promptSet: async (effort: string, name: string, text: string | null) => {
    // Options before "--", so neither name nor text can become a flag; --set=TEXT keeps a text starting with "-" whole.
    await cli("rex-effort", ...effortArgs(effort, "prompt", ...(text === null ? ["--unset"] : [`--set=${text}`]), "--", name));
  },
  which,
  burstCheck: async (effort: string, req: Omit<BurstRequest, "task">): Promise<SkillCheck> =>
    JSON.parse(await cli("rex-effort", ...burstCheckArgs(effort, req))),
  burst: async (effort: string, req: BurstRequest): Promise<string> => {
    const out = (await cli("rex-effort", ...burstArgs(effort, req))).trim().split("\n").pop() ?? "";
    rex.changed({ effort });
    return out;
  },
  sweep: (effort: string, dry: boolean, skip: unknown = []) => {
    if (!Array.isArray(skip) || !skip.every((s) => typeof s === "string")) throw new Error("skip: a list of names");
    return lines(effort, "sweep", dry, skip.map((s) => `--skip=${s}`)); // = form: a name can never read as a flag
  },
  retire: (effort: string, dry: boolean) => lines(effort, "retire", dry),
  doctor: async (effort: string): Promise<string[]> =>
    JSON.parse(await cli("rex-effort", ...effortArgs(effort, "doctor", "--json"))).problems,
  closeBlock: async (effort: string, blockId: string): Promise<string[]> => {
    const out: string[] = JSON.parse(await cli("rex-effort", ...effortArgs(effort, "retire", "--json", "--", blockId)));
    rex.changed({ effort, block: blockId }); // its own views switch to the saved screen and transcript
    return out;
  },
  archived: (effort: string) => readEffort<ArchivedBlock[]>("archived", effort),
  closeEffort: async (effort: string, dry: boolean) => {
    const out = await lines(effort, "archive", dry);
    if (!dry) rex.changed({ portfolio: true }); // the effort is not live any more: the list again
    return out;
  },
  handoff: (effort: string) => readEffort<Handoff>("handoff", effort),
  notes: async (effort: string): Promise<Note[]> => JSON.parse(await cli("rex-effort", ...effortArgs(effort, "note", "--json"))),
  addNote: async (effort: string, text: string): Promise<Note[]> => JSON.parse(await cli("rex-effort", ...noteArgs(effort, text))),
  newTargets: async (): Promise<SwitchTarget[]> => harnessTargets(await globalSettings(), handlers.which, homedir(), null, null),
  newEffort: async (req: unknown): Promise<NewEffort> => {
    const args = newEffortArgs(req, (req as { agent?: unknown } | null)?.agent === undefined ? [] : await handlers.newTargets());
    const dir = (req as { dir: string }).dir;
    if (!(await stat(dir).then((s) => s.isDirectory(), () => false))) throw new Error(`${dir} is not a directory`);
    const out: NewEffort = JSON.parse(await cli("rex-effort", ...args));
    rex.changed({ portfolio: true }); // serve's model takes the new config within a second; its {summary} patch follows
    return out;
  },
  inspectProject: async (effort: string): Promise<ProjectSelection> =>
    JSON.parse(await cli("rex-effort", ...effortArgs(effort, "project-lead", "--inspect", "--json"))),
  projectProvider: async (effort: string): Promise<{ agent: string; existing: boolean }> =>
    JSON.parse(await cli("rex-effort", ...effortArgs(effort, "project-lead", "--provider", "--json"))),
  openProjectLead: async (effort: string, host: string, agent?: string, expectedProject?: string): Promise<NewEffort> => {
    if (host !== "local") throw new Error("Project leads on remote hosts are not supported yet");
    return launchProjectLead(...effortArgs(effort, "project-lead", "--host", host, ...recoveryAgentArgs(agent), ...(expectedProject ? ["--project-key=" + expectedProject] : []), "--json"));
  },
  favorites: async (): Promise<string[]> => favoritesFrom(await globalSettings()),
  // One write at a time, each on the list as the last one left it: two quick stars both land.
  favorite: (kind: unknown, model: unknown, on: unknown): Promise<string[]> => {
    const next = favoriteWrites.then(async () => {
      const list = toggleFavorite(favoritesFrom(await globalSettings()), kind, model, on);
      await cli("rex-effort", "config", "set", "model_favorites", JSON.stringify(list), "--global");
      return list;
    });
    favoriteWrites = next.catch(() => {});
    return next;
  },
  // Speech to text on this Mac (dictate.ts): the page sends 16 kHz PCM, never a path, model or prompt.
  dictate: (effort: string, blockId: string | null, pcm: string) => {
    if (blockId !== null && (typeof blockId !== "string" || !/^block:[0-9A-Za-z-]{1,64}$/.test(blockId))) throw new Error("bad block id");
    checkEffort(effort);
    return transcribe(pcm, () => effortGlossary(effort, blockId), undefined, dictationSelection());
  },
  dictation: (start?: boolean) => dictationState(start === true, undefined, dictationSelection()),
  dictationModels: async (select?: string) => {
    if (select === undefined) return { selected: dictationSelection(), ollama: await ollamaModels() };
    const ollama = await ollamaModels();
    if (select !== DEFAULT_DICTATION_MODEL && !ollama.names.some((name) => select === OLLAMA_DICTATION_PREFIX + name))
      throw Error("That local dictation model is unavailable. Refresh the model list and try again.");
    await cli("rex-effort", "config", "set", "dictation_model", JSON.stringify(select), "--global");
    rex.changed({ dictation: true });
    return { selected: select, ollama };
  },
  init: async (session: string) => {
    await cli("rex-effort", ...effortArgs(session, "init"));
    rex.changed({});
  },
} satisfies Required<Omit<Bridge, "onChange" | "onPatch">>;

export function registerBridge() {
  registerTerminalBridge(handlers.board);
  rex.subscribe((event) => {
    if ("setup" in event) setupLoad = null;
    if (credentialRefreshPending && rex.up()) void refreshCredentialEngine();
    for (const win of BrowserWindow.getAllWindows()) {
      if ("patch" in event) win.webContents.send("rexEffort:patch", event.patch);
      else win.webContents.send("rexEffort:change", event);
    }
  });
  rex.start();
  app.on("will-quit", () => {
    rex.stop();
    disposeModel();
  });
  const expected = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(join(__dirname, "../renderer/index.html")).href;
  const selectedFolders = new WeakMap<Electron.WebContents, string>();
  ipcMain.handle("desktop:openRexApp", async (event) => {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
      throw Error("Opening Rex requires the trusted desktop main frame");
    await cli("/usr/bin/open", "-a", "Rex");
  });
  // A renderer may reopen only folders its own native chooser granted. A later selection does not
  // change the folder an earlier request or its Retry refers to.
  type Grant = { path: string; parent: boolean };
  const grants = new WeakMap<Electron.WebContents, Map<string, Grant>>();
  const grant = (sender: Electron.WebContents, path: string, parent = false) => {
    const folders = grants.get(sender) ?? new Map<string, Grant>();
    const ticket = randomUUID();
    folders.set(ticket, { path, parent }); grants.set(sender, folders);
    return { ticket, path };
  };
  const trusted = (event: Electron.IpcMainInvokeEvent) => {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
      throw Error("Project folders require the trusted desktop main frame.");
  };
  ipcMain.handle("desktop:projectGit", async (event, effort: string, project: string, initialize: boolean) => {
    trusted(event);
    const args = effortArgs(effort, "project-lead", "--json");
    if (initialize === true) {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) throw Error("The project has no window.");
      const owner: ProjectSelection = JSON.parse(await cli("rex-effort", ...args, "--inspect"));
      if (owner.key !== project) throw Error("The project working folder changed.");
      const answer = await dialog.showMessageBox(win, { type: "question", buttons: ["Cancel", "Create base commit"],
        defaultId: 0, cancelId: 0, message: "Set up Git for parallel work?",
        detail: owner.root + "\n\nEffort will initialize Git if needed and create an empty first commit. Your files stay outside that commit." });
      if (answer.response === 1) return JSON.parse(await cli("rex-effort", ...args, "--initialize-git", "--project-key=" + project));
    }
    return JSON.parse(await cli("rex-effort", ...args, "--git-state"));
  });
  ipcMain.handle("desktop:chooseProjectFolder", async (event, mode: boolean | "parent") => {
    const empty = mode === true;
    trusted(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw Error("The project picker has no app window.");
    const picked = await dialog.showOpenDialog(win, {
      title: mode === "parent" ? "Choose a parent folder" : empty ? "Choose an empty folder" : "Open existing folder",
      buttonLabel: mode === "parent" ? "Use parent folder" : empty ? "Use empty folder" : "Open folder",
      properties: empty ? ["openDirectory", "createDirectory"] : ["openDirectory"],
    });
    const path = picked.filePaths[0];
    if (picked.canceled || !path) return null;
    if (empty && (await readdir(path)).length)
      throw Error("This folder contains files. Choose Open existing folder or select an empty folder.");
    if (empty) await access(path, constants.W_OK);
    return grant(event.sender, await realpath(path), mode === "parent");
  });
  ipcMain.handle("desktop:createProjectFolder", async (event, ticket: string, name: string) => {
    trusted(event);
    const parent = grants.get(event.sender)?.get(ticket);
    if (!parent?.parent) throw Error("Choose the parent folder again.");
    return grant(event.sender, await createProjectFolder(parent.path, name));
  });
  ipcMain.handle("desktop:projectFolder", async (event, ticket: string, action: string, project?: string, agent?: string) => {
    trusted(event);
    const folder = grants.get(event.sender)?.get(ticket);
    if (!folder || folder.parent) throw Error("Choose the project folder again.");
    const args = ["project-lead", "--repo=" + folder.path, "--json"];
    if (action === "inspect" || action === "provider")
      return JSON.parse(await cli("rex-effort", ...args, "--" + action));
    if (action !== "open" || typeof project !== "string" || !project) throw Error("Confirm the project working root.");
    return launchProjectLead(...args, "--project-key=" + project, ...recoveryAgentArgs(agent));
  });
  ipcMain.handle("desktop:addProject", async (event, retry?: boolean, agent?: string) => {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
      throw Error("Adding a project requires the trusted desktop main frame");
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw Error("The project picker has no app window");
    let folder = selectedFolders.get(event.sender);
    if (retry !== true) {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title: "Add project", buttonLabel: "Add project", properties: ["openDirectory"],
      });
      if (canceled || !filePaths[0]) return null;
      folder = filePaths[0];
      selectedFolders.set(event.sender, folder);
    }
    if (!folder) throw Error("Choose the project folder again.");
    return launchProjectLead("project-lead", `--repo=${folder}`, ...recoveryAgentArgs(agent), "--json");
  });
  for (const [name, handler] of Object.entries(handlers) as [string, (...a: unknown[]) => Promise<unknown>][])
    ipcMain.handle(`rexEffort:${name}`, (e, ...args) => {
      if (desktopSetupMethods.has(name)) {
        if (!trustedCredentialFrame(e.senderFrame, e.sender.mainFrame, e.senderFrame?.url ?? "", expected)) throw Error("Setup actions require the trusted desktop main frame");
      }
      return handler(...args);
    });
  const port = Number(process.env.REX_EFFORT_HTTP_PORT) || 5199;
  // Over HTTP, portfolio and board never wait for a CLI run: a phone's browser drops a request held ~30 s (iOS
  // Safari when the page loses focus). serve down: 202 now; its coming up is a change event ({}), and the page asks again.
  const http = {
    ...publicHandlers(handlers),
    setupStatus: async (explicit = false) => ({...await setupStatus(explicit), canManageLinearKey: false, canOpenSetupTerminal: false}),
    portfolio: async () => (rex.up() ? handlers.portfolio() : PENDING),
    board: async (effort: string) => (rex.up() ? handlers.board(effort) : PENDING),
  };
  // The built renderer (`pnpm build`), for a browser pointed at this port; dev keeps the Vite server and its proxy.
  serveBridge(
    http,
    rex.subscribe,
    undefined,
    join(__dirname, "../renderer"),
  )
    .on("error", (e) => console.error(`bridge over HTTP: ${e.message}`)) // port taken: the app still runs, IPC only
    .listen(port, "127.0.0.1");
}
