import { burstResultLine } from "../shared/burstResult.ts";
import { worded } from "./audience.ts";
import { resolveBoardCli } from "./boardCli.ts";
import { collapseInRex } from "./collapseInRex.ts";
import { advancedWorkflowTimeout, type SwitchOperation } from "../shared/advancedWorkflow.ts";
import { currentCheckoutCaller } from "./forks.ts";
import { requestLocalOperation } from "./operationClient.ts";
import { projectGitState, initializeProjectGit } from "./projectGit.ts";
import type { ProjectSelection } from "../shared/projectOpen.ts";
import { ProjectLeadError } from "./projectLeadError.ts";
import { ownsProjectLead } from "./project.ts";
import { linearCredential } from "../node/linearCredential.ts";
import { bootstrapSettings, invalidateResolution, projectConfig, projectIdentity, withProjectResolution } from "./projectConfig.ts";
import { projectContextText } from "./projectContext.ts";
import { recordSentFor } from "../adapters/sentLedger.ts";
import { bootstrapLine, bootstrapNewWorktree, bootstrapNotes, canonicalCheckoutPath, claim, claimCheckout, conflicts, withGitWorktreeAdd, type BootstrapResult } from "./checkoutRuntime.ts";
import { createHash, randomUUID } from "node:crypto";
import { burstNameProblem, burstSlug, effortKey, NEW_EFFORT_NAME, NEW_EFFORT_RULE, type BurstCreateResult } from "../shared/effort.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { blockChain } from "../shared/blockChain.ts";
import { describeArea, handOver, parseOwns, policyFor, type CheckoutRole } from "./ownership.ts";
import { syncGuard } from "./sharedCheckouts.ts";
import { setTimeout as delay } from "node:timers/promises";
import {
  bindSession, effortSession, requireEffort,
  acquireLock,
  api,
  configFiles,
  defaults,
  effortHome,
  engineExecutable,
  findBlock,
  initConfig,
  loadConfig,
  loadState,
  putTranscript,
  rawBlocks,
  readJson,
  record,
  rex,
  root,
  run,
  scope,
  sendText,
  sendWork,
  effortSessionId,
  sessions,
  stateDir,
  successor,
  updateState,
  writeJson,
  withLock,
  type Bag,
} from "./core.ts";
import {
  bundle,
  burstChecks,
  command,
  expand,
  fill,
  firstMessage,
  harness,
  ignored,
  kind,
  loadBurst,
  modelChoice,
  modelOf,
  nextName,
  promptFile,
  resolveProfile,
  shellJoin,
  splitArgs,
} from "./burst.ts";
import { recorded, requireAvailable, selectSkills } from "./skills.ts";
import { branch, jjOnly, repoOf, ticketIds, topLevel } from "./gitinfo.ts";
import { folder, held, noRemote, PR_CHECKS, roles } from "./model.ts";
import { freezeFinishContract, rememberWorkLaunch } from "./workOutcomeEvidence.ts";
import { recorderConf } from "./recorder.ts";
import { effortNameTaken } from "./archiveLeftovers.ts";
import { kickoffLine, kickoffSource, kickoffText, writeKickoff } from "./kickoff.ts";
import { brief } from "./tickets.ts";
import { burstFlagClash, effortStart, forkRefusal, makeEffortCheckout, newCheckoutTaken, ownCheckoutText, planCheckout, policyOf, policyText, removeEffortCheckout, type OwnCheckout } from "./checkoutPolicy.ts";
import { checkExistingCodex, serverStart, interruptThread, threadHold, type FirstTurn } from "./codex.ts";
import { burstCheck, burstLocation, otherBlocks, replacementTarget, resolveBurstRun, type BurstCheckOptions } from "./burstCheck.ts";
import { screenTail, settle, switchCheck, switchHarness } from "./switch.ts";
import { ownBrief, replacementBrief } from "./blockControl.ts";
import { checkoutStart } from "./checkoutStart.ts";
import { executable, harnessExitedNotice, running, runtimeCommand, supervise, supervisorCommand } from "./supervisor.ts";

const directory = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory();
const json = (o: unknown) => console.log(JSON.stringify(o));
function openBoard(cfg: Bag) {
  const sid = effortSessionId(cfg),
    view = JSON.parse(rex("session", "inspect", sid, "--json"));
  if (view.windows.some((w: Bag) => w.label?.startsWith("Board"))) throw Error("a Board window already exists");
  const managed = process.env.REX_EFFORT_DIRECT_ENGINE !== "1" && cfg._path && resolve(cfg._path) === resolve(effortHome, "efforts", cfg.name + ".json");
  const publicCLI = managed && resolveBoardCli();
  const cmd = publicCLI ? runtimeCommand(publicCLI, "-e", cfg.name, "tui")
    : ["/usr/bin/env", "REX_EFFORT_DIRECT_ENGINE=1", ...runtimeCommand(engineExecutable, "tui", "--effort", cfg._path || cfg.session)];
  if (existsSync(join(effortHome, ".env.onepass"))) cmd.unshift("dev-env", "--");
  const made = JSON.parse(
    rex("window", "new", "Board", "-s", sid, "-c", effortHome, "--focus=false", "--json", "--", ...cmd),
  );
  api(sid, "session.move_window", { window_id: made.window_id, before_window_id: view.windows[0].window_id });
  return "Board window " + made.window_id;
}
export function standing() {
  const burst = loadBurst({}),
    st = burst.standing,
    name = st.session,
    path = join(effortHome, "efforts", name + ".json");
  if (!sessions().some((s) => s.label === name)) {
    const sid = rex("session", "new", name, "--window", "Home", "-c", expand(st.dir)).trim();
    if (!existsSync(path)) initConfig(name, name, sid.startsWith("session:") ? { session_id: sid } : {});
    else bindSession(loadConfig(path), sid);
    openBoard(loadConfig(path));
    collapseInRex(burst, sid);
  } else if (!existsSync(path)) initConfig(name, name);
  return loadConfig(path);
}
type ProvisioningAttempt = { requestId: string; signal?: AbortSignal; onDispatch(): void; dispatched(): boolean };
const effortSlug = (name: string) => name.replace(/[^A-Za-z0-9_.-]+/g, "-");
export function holdEffortName(name: string, signal?: AbortSignal) {
  // By effortKey, so "QA-S3-A" and "qa-s3-a" can't be made at once (EFT-343).
  return acquireLock(join(effortHome, "effort-creation", effortSlug(effortKey(name)) + ".lock"), false, signal);
}
const identityFields = (requestId: string | undefined, session: string, block: string | null) =>
  requestId ? { _provisioning: { requestId, session, block } } : {};
const leadJournalPath = (key: string) => join(effortHome, "project-leads", createHash("sha256").update(key).digest("hex") + ".json");

function validateProvisioningAgent(config: Bag, agent: string | undefined) {
  if (agent && !Object.hasOwn(config.agents ?? {}, agent)) throw Error("Choose a configured Effort harness.");
}

/** Complete only the exact Rex creation saved in this project’s journal. A label by itself
 * cannot establish ownership of a session someone else might have created concurrently. */
function persistLead(receipt: Bag) {
  const { label, project, generation, agent, session, block, thread } = receipt;
  const slug = label.replace(/[^A-Za-z0-9_.-]+/g, "-");
  const path = join(effortHome, "efforts", slug + ".json");
  if (!existsSync(path)) initConfig(label, slug, {
    orchestrator: "Orchestrator", project: { host: project.host, root: project.root }, project_lead: project.key,
    project_lead_generation: generation, agent_cmd: agent, session_id: session, ...identityFields(receipt.requestId, session, block),
  });
  const cfg = loadConfig(path);
  if (cfg.project_lead !== project.key || cfg.project_lead_generation !== generation)
    throw new ProjectLeadError("lead_identity", "This effort name is already owned. Inspect its session in Rex and retry.");
  updateState(cfg, st => {
    if (st.closed || st.archived[block]) return;
    if (st.project_lead && (st.project_lead.session !== session || st.project_lead.block !== block))
      throw new ProjectLeadError("lead_identity", "The saved lead has changed. Inspect its session in Rex and retry.");
    st.project_lead ??= { session, block, starting: true };
    if (thread && !st.transcripts[block]) putTranscript(st, block, thread, "codex");
  });
  return cfg;
}

function reopenedLead(project: string, requestId: string) {
  if (typeof requestId !== "string") return undefined;
  return configFiles().map(file => loadConfig(file)).find(cfg => cfg.project_lead === project &&
    loadState(cfg).project_lead?.reopened_request === requestId);
}

async function reconcileCreation(path: string, project: string, live: Bag[]) {
  if (!existsSync(path)) return;
  const pending = readJson(path);
  if (pending.project?.key !== project) throw new ProjectLeadError("lead_identity", "The saved project launch needs inspection in Rex.");
  if (pending.session && pending.block) persistLead(pending);
  else if (!pending.reopening || !reopenedLead(project, pending.requestId)) {
    if (pending.dispatched || live.some(s => s.label === pending.label))
      throw new ProjectLeadError("lead_identity", "Rex has a session with the reserved Team Lead name, but its creation was interrupted before the block ID was recorded. Inspect the session in Rex before retrying.", { session: pending.label });
    if (pending.thread?.session_id) await interruptThread(pending.thread.session_id, true);
  }
  rmSync(path, { force: true });
}

export async function newEffort(name: string, a: Bag) {
  if (!NEW_EFFORT_NAME.test(name) || name !== name.trim())
    throw Error("'" + name + "': " + NEW_EFFORT_RULE);
  const signal = (a.provisioning as ProvisioningAttempt | undefined)?.signal;
  const release = await holdEffortName(name, signal);
  try {
    signal?.throwIfAborted();
    return await newEffortLocked(name, a);
  } finally { release!(); }
}

async function newEffortLocked(name: string, a: Bag) {
  const repo = resolve(expand(a.repo || process.cwd()));
  if (sessions().some((s) => s.label === name)) throw Error("a Rex session named " + name + " exists");
  const slug = name.replace(/[^A-Za-z0-9_.-]+/g, "-"), key = effortKey(name);
  // Before anything is made: an effort whose name differs only in case, spaces or punctuation shares this one's config
  // file (on a Mac disk), state folder and branch (EFT-343).
  const owner = configFiles().find((f) => effortKey(basename(f, ".json")) === key || effortKey(String(readJson(f).session ?? "")) === key);
  if (owner) throw Error(effortNameTaken(name, owner));
  if (!directory(repo)) throw Error(repo + " is not a directory");
  const checkout = realpathSync(repo),
    project = a.project || projectIdentity({ checkout }),
    c = loadBurst({ project });
  if (a.expectedProject !== undefined && project?.key !== a.expectedProject) throw Error("Project ownership changed. Inspect the folder again.");
  if (a.provisioning) validateProvisioningAgent(c, a.selectedAgent);
  if (a.from !== undefined && a.kickoff === undefined) throw Error("--from goes with --kickoff");
  // The project's checkout stays untouched: under the automatic Checkout policy the orchestrator gets a worktree of its own.
  // It gets the project's bootstrap, as every new checkout does.
  const own = a.projectLead ? null : await makeEffortCheckout(c, checkout, slug, a, expand(c.worktrees), (s) => console.error("warning: " + s), bootstrapSettings);
  if (own?.bootstrap) console.error(bootstrapLine(own.bootstrap));
  // A --repo inside the repository (a package of a monorepo) starts the orchestrator in that folder of its worktree.
  const path = own ? effortStart(own) : checkout;
  try {
    return await startEffort(name, slug, a, c, project, path, own);
  } catch (e) {
    // Only while no session was made in it.
    if (own && !a.provisioning?.dispatched() && !sessions().some((s) => s.label === name)) removeEffortCheckout(own);
    throw e;
  }
}
async function startEffort(name: string, slug: string, a: Bag, c: Bag, project: Bag | null, path: string, own: OwnCheckout | null) {
  const context = project ? fill(c.texts.project_context, { context: projectContextText(projectConfig({ project }), c.texts.project_fields) }) : "",
    first0 = fill(c.texts.new_orchestrator, { session: name, checkout: path, skills: join(root, "skills") }) +
      "\n\n" + (a.projectLead ? fill(c.texts.project_lead, { project: a.project.name, checkout: path }) : c.texts.orchestrator + "\n\n" + policyText(c)) +
      (own ? "\n\n" + [ownCheckoutText(c, own), ...bootstrapNotes(c.texts, own.bootstrap)].join("\n") : "") + (context ? "\n\n" + context : ""),
    p: Bag = { agent: a.agent || "claude", model: a.model, effort: a.level };
  let first = first0;
  // A kickoff is in the child's state before its orchestrator starts, and its first message names it.
  let kickoff: string | null = null,
    madeState = "";
  if (a.from !== undefined && a.kickoff === undefined) throw Error("--from goes with --kickoff");
  if (a.kickoff !== undefined) {
    const text = kickoffText(a.kickoff), source = kickoffSource(a.from), state = join(stateDir, slug, "state.json");
    if (!existsSync(dirname(state))) madeState = dirname(state);
    kickoff = writeKickoff(state, text, source);
    first += "\n\n" + kickoffLine(c.texts, kickoff, source, name);
  }
  const leadKind = a.projectLead && kind(c, p);
  if (leadKind === "claude" && harness(c, p, "claude").plugin) p.plugin = root;
  const provisioning = a.provisioning as ProvisioningAttempt | undefined;
  const receipt = a.journal && {
    label: name, project, generation: a.generation, agent: a.agent, thread: null as Bag | null,
    requestId: provisioning?.requestId, dispatched: false,
  };
  if (receipt) writeJson(a.journal, receipt);
  // The orchestrator's chat shows its first message as Effort's kickoff, not the person's (EFT-68).
  if (!madeState && !existsSync(join(stateDir, slug))) madeState = join(stateDir, slug);
  recordSentFor(join(stateDir, slug, "state.json"), null, first, { kind: "effort", purpose: "kickoff" });
  const unwrite = () => madeState && rmSync(madeState, { recursive: true, force: true });
  let thread: Bag | null, cmd: string[];
  try {
    [thread, cmd] = await serverStart(c, p, "claude", path, first, command(c, p, first), leadKind === "codex",
      receipt ? session => { receipt.thread = session; writeJson(a.journal, receipt); } : undefined);
  } catch (error) {
    unwrite();
    throw error;
  }
  if (provisioning) {
    provisioning.onDispatch();
    if (receipt) {
      receipt.dispatched = true;
      writeJson(a.journal, receipt);
    }
  }
  let created: Bag;
  try {
    created = JSON.parse(
      rex(
        "api",
        "call",
        "session.create",
        JSON.stringify({
          label: name,
          initial_windows: [
            {
              window_label: "Orchestrator",
              layout: {
                block: {
                  flavor: "com.superlogical.terminal.shell",
                  label: "Orchestrator",
                  options: { command: supervisorCommand(cmd, leadKind === "claude" ? slug : undefined, thread && threadHold(harness(c, p, "claude"), thread.session_id)), cwd: path, login: true, interactive: true },
                },
              },
            },
          ],
        }),
      ),
    );
  } catch (error) {
    if (thread && !provisioning) await interruptThread(thread.session_id);
    unwrite();
    throw error;
  }
  const orchestrator = created.initial_windows?.[0]?.block_ids?.[0] ?? null;
  if (provisioning && (!created.session_id || !orchestrator))
    throw Error("Rex did not return exact session and orchestrator IDs. Inspect it before retrying.");
  let made: Bag;
  if (receipt) {
    if (!orchestrator || !created.session_id) throw new ProjectLeadError("lead_identity", "Rex did not return the new Team Lead's session and block IDs.");
    const result = { ...receipt, session: created.session_id, block: orchestrator };
    writeJson(a.journal, result);
    made = persistLead(result);
    rmSync(a.journal, { force: true });
  } else {
    try {
      const path = initConfig(name, slug, { orchestrator: "Orchestrator", project: project && { host: project.host, root: project.root },
        ...(a.agent && { agent_cmd: a.agent }), ...(own && { own_checkout: own }),
        ...(created.session_id && { session_id: created.session_id }), ...identityFields(provisioning?.requestId, created.session_id, orchestrator) });
      made = loadConfig(path);
    } catch (error) {
      // No config names the session just made: an orchestrator left in it would run with no effort of its own, or read
      // another's (EFT-343). A provisioned launch keeps it for its own recovery, which finds it by the request.
      if (!provisioning) {
        if (created.session_id)
          try { rex("session", "kill", created.session_id); } catch { /* the config error is the one to report */ }
        if (thread) await interruptThread(thread.session_id);
        unwrite();
      }
      throw error;
    }
    if (thread && orchestrator) updateState(made, st => putTranscript(st, orchestrator, thread, "codex"));
  }
  const config = made._path;
  collapseInRex(c, created.session_id);
  if (made.board_window) {
    const board = openBoard(made);
    if (!a.json && !a.quiet) console.log(board);
  }
  let here = made;
  if (process.env.REX_BLOCK)
    try {
      const current = loadConfig();
      if (current._path) here = current;
    } catch {
      /* outside an effort */
    }
  record(here, "new", { effort: made.name, session: name, path: config, repo: own?.parent_checkout ?? path, ...(own && { checkout: path }), ...(kickoff && { kickoff }) });
  const result = { name: basename(config, ".json"), session: name, path: config, host: "local", ...(a.projectLead || provisioning ? { orchestrator } : {}) };
  if (a.json) json(result);
  else if (!a.quiet) console.log(config);
  return result;
}
function checkLeadHarness(c: Bag, agent: string, cwd: string) {
  const h = harness(c, { agent });
  const [cmd] = splitArgs(h.cmd);
  const provider = h.kind || agent;
  if (!cmd || !executable(cmd, cwd)) {
    const installAgent = (cmd === "codex" || cmd === "claude") && provider === cmd ? cmd : undefined;
    throw new ProjectLeadError("harness_missing", `Install ${cmd || agent} or configure an available harness in Settings → Agents, then add the project again.`, { agent, installAgent });
  }
  // Only built-in CLIs have a known sign-in check. Custom commands may authenticate differently.
  if (cmd !== "claude" || provider !== "claude") return;
  const status = spawnSync(cmd, ["auth", "status", "--json"], { cwd, timeout: 5000, maxBuffer: 65536, encoding: "utf8" });
  let result: { loggedIn?: boolean };
  try { result = JSON.parse(status.stdout); }
  catch { return; } // Older versions may not provide structured auth status.
  if (result?.loggedIn === false)
    throw new ProjectLeadError("harness_sign_in", `${agent} is installed. Run claude auth login, then add the project again.`, { agent });
}

async function leadExited(block: Bag) {
  if (block.state === "exited") return true;
  // A supervisor can report false while its first child is starting. Its final notice distinguishes an exit.
  return block.screen.trimEnd().replace(/\s+/g, " ").endsWith(harnessExitedNotice) && (await running(block.id)) !== true;
}

function failedLead(name: string, agent: string) {
  return new ProjectLeadError("harness_exited", `${agent} exited while starting the team lead. Open the Orchestrator in Rex session "${name}" to see its error and restart the harness.`, { session: name, agent });
}

async function checkNewLead(candidate: Bag) {
  const saved = loadState(candidate).project_lead;
  if (!saved?.session || !saved.block) throw new ProjectLeadError("lead_identity", "Rex did not return the new team lead's session and block IDs.", { session: candidate.session });
  const { session, block } = saved;
  // A newly bound supervisor may report false until its first child starts. Only return a verified launch.
  for (let i = 0; i < 12; i++) {
    await delay(200);
    const current = rawBlocks(session, candidate).find(b => b.id === block);
    if (!current) continue;
    if (await leadExited(current)) {
      updateState(candidate, st => {
        delete st.project_lead.starting;
        st.project_lead.failed_start = true;
      });
      throw failedLead(candidate.session, candidate.agent_cmd);
    }
    const active = await running(block);
    if (active || (active === null && current.app)) {
      updateState(candidate, st => { delete st.project_lead.starting; });
      return;
    }
  }
  throw new ProjectLeadError("lead_starting", `The team lead in Rex session "${candidate.session}" is still starting. Reopen the project to check the same block.`, { session: candidate.session });
}

function followLeadLabel(candidate: Bag, session: Bag, live: Bag[], configs: Bag[]) {
  const label = session.label;
  if (label === candidate.session) return;
  if (!label || live.some(s => s.label === label && s.session_id !== session.session_id) ||
      configs.some(c => c._path !== candidate._path && c.session === label))
    throw new ProjectLeadError("lead_identity", "The renamed team lead needs a unique Rex session label. Rename its session and retry.", { session: session.session_id });
  withLock(candidate._path + ".lock", () => {
    const raw = readJson(candidate._path);
    if (raw.session !== candidate.session || raw.project_lead !== candidate.project_lead)
      throw new ProjectLeadError("lead_identity", "The team lead configuration changed. Reopen the project to check its current session.", { session: session.session_id });
    writeJson(candidate._path, { ...raw, session: label, session_id: session.session_id });
  });
  candidate.session = label;
  candidate.session_id = session.session_id;
}

/** Rex may publish program status after session.create returns. Its IDs are available immediately. */
async function currentLead(candidate: Bag, live: Bag[], configs: Bag[], wantedAgent: string) {
  const state = loadState(candidate);
  if (state.closed) return null;
  const saved = state.project_lead;
  const matches = live.filter(s => saved ? s.session_id === saved.session : s.label === candidate.session);
  if (!matches.length) return null;
  if (matches.length > 1) throw new ProjectLeadError("lead_identity", "More than one Rex session matches the team lead " + candidate.session, { session: candidate.session });
  const session = matches[0]!;
  const sid = session.session_id;
  const blocks = rawBlocks(sid, candidate);
  let block: Bag | undefined;
  if (saved) block = blocks.find(b => b.id === saved.block);
  else {
    // Old configs have a label. The effort's transcript map can establish a live block's identity.
    const possible = blocks.filter(b => b.label === candidate.orchestrator && !state.spawned[b.id] && !state.archived[b.id]);
    const active = [];
    for (const b of possible) if (!(await leadExited(b))) active.push(b);
    const recorded = active.filter(b => state.transcripts[b.id]);
    if (recorded.length === 1) block = recorded[0];
    else if (active.length) throw new ProjectLeadError("lead_identity", "Could not verify the identity of the existing team lead in " +
      candidate.session + ". Open its Rex session to inspect the orchestrator.", { session: candidate.session });
  }
  if (!block || state.archived[block.id]) return null;
  if (saved) followLeadLabel(candidate, session, live, configs);
  if (saved?.starting) await checkNewLead(candidate);
  if (await leadExited(block)) {
    // A lead that never started is replaced once the project's harness differs from the one that failed (a choice in
    // the app, or changed settings). With the same harness the failure stands until its block is restarted in Rex.
    if (saved?.failed_start && wantedAgent === candidate.agent_cmd) throw failedLead(candidate.session, candidate.agent_cmd);
    return null;
  }
  const id = block.id;
  if (state.transcripts[id]?.kind === "codex") {
    const c = loadBurst(candidate);
    const configured = candidate.agent_cmd;
    const agent = configured && kind(c, { agent: configured }) === "codex" ? configured : "codex";
    try {
      await checkExistingCodex(harness(c, { agent }), candidate.project.root, agent);
    } catch (error) {
      // This exact, live block owns the saved rollout. Repair its account in place and keep history readable.
      if (error instanceof ProjectLeadError) error.projectLead.savedLead = { effort: candidate.name, block: id };
      throw error;
    }
  }
  if (!saved || saved.failed_start) updateState(candidate, st => { st.project_lead = { session: sid, block: id }; });
  return { name: candidate.name, session: candidate.session, path: candidate._path, host: "local", orchestrator: id };
}

/** Not closed, lead not archived, and no Rex session left under its saved ID or label. */
export function lostLead(c: Bag, live: Bag[]) {
  const st = loadState(c), saved = st.project_lead;
  if (st.closed || (saved?.block && st.archived[saved.block])) return false;
  return !effortSession(c, live) && !(saved?.session && live.some(s => s.session_id === saved.session));
}

function selectedOwner(cfg: Bag, host: unknown, checkout?: string) {
  if (host !== "local") throw Error("Project leads on remote hosts are not supported yet");
  if (checkout !== undefined) {
    if (!isAbsolute(checkout) || checkout.includes("\0") || !directory(checkout))
      throw new ProjectLeadError("folder_unavailable", "Choose an existing project directory.");
  } else if (!cfg._path) {
    // A plain Rex session (or a stale name) owns no project: an expected answer, worded as "not found" for the
    // gateway (packages/gateway/src/notFound.ts) rather than an engine fault (EFT-276).
    if (cfg.name) throw Error(`no configured effort named ${cfg.name}`);
    throw Error("Project leads require a configured effort");
  }
  const project = projectIdentity(checkout === undefined ? cfg : { checkout });
  if (!project) throw Error("This effort has no known project checkout");
  if (project.host !== host) throw Error("Project host does not match the requested host");
  return project;
}

function ownedLeads(configs: Bag[], key: string) {
  return configs.filter(c => ownsProjectLead(c, key) && projectIdentity(c)?.key === key);
}

function defaultAgent(conf: Bag) {
  return conf.profiles[conf.default]?.agent || "claude";
}

/** The harness a project's next Team Lead starts with. It belongs to the project: the harness its current lead
 * generation started with, else the project's default profile (global and project settings), else claude. Never the
 * harness of whichever effort asked to open the project (EFT-298), and never one that failed to start. */
function projectLeadAgent(latest: Bag[], conf: Bag) {
  const started = latest.find(c => c.agent_cmd && !loadState(c).project_lead?.failed_start);
  return started?.agent_cmd || defaultAgent(conf);
}

function latestLeads(configs: Bag[], key: string) {
  const leads = ownedLeads(configs, key);
  const generation = Math.max(0, ...leads.map(c => c.project_lead_generation ?? 0));
  return { generation, latest: leads.filter(c => (c.project_lead_generation ?? 0) === generation) };
}

/** Identity and saved history can be read while Rex, the provider and optional services are offline. */
export function inspectProject(cfg: Bag, host: unknown, checkout?: string): ProjectSelection {
  const project = selectedOwner(cfg, host, checkout);
  const lead = ownedLeads(configFiles().map(file => loadConfig(file)), project.key)
    .sort((a, b) => (b.project_lead_generation ?? 0) - (a.project_lead_generation ?? 0))[0];
  const block = lead && loadState(lead).project_lead?.block;
  return { ...project, selected: checkout ? realpathSync(checkout) : project.root,
    known: block ? { host: project.host, effort: lead!.name, block } : null };
}

export function inspectProjectProvider(cfg: Bag, host: unknown, checkout?: string) {
  const project = inspectProject(cfg, host, checkout);
  const lead = project.known && loadConfig(project.known.effort);
  if (lead?.agent_cmd) return { agent: lead.agent_cmd, existing: true };
  const { latest } = latestLeads(configFiles().map(file => loadConfig(file)), project.key);
  return { agent: projectLeadAgent(latest, loadBurst({ project })), existing: !!lead };
}

export async function projectSetupGit(cfg: Bag, host: unknown, checkout?: string, expectedProject?: string) {
  const project = selectedOwner(cfg, host, checkout);
  if (expectedProject === undefined) return projectGitState(project.root);
  const lock = leadJournalPath(project.key).replace(/\.json$/, ".git.lock");
  const release = await acquireLock(lock);
  try {
    const current = cfg._path ? loadConfig(cfg._path) : cfg;
    const owner = selectedOwner(current, host, checkout);
    if (owner.key !== expectedProject || owner.key !== project.key) throw Error("Confirm the project before initializing Git.");
    initializeProjectGit(owner.root);
    return projectGitState(owner.root);
  } finally { release!(); }
}

/** All callers for one canonical project serialize, including separate windows and CLI processes. */
export async function openProjectLead(cfg: Bag, host: unknown, checkout?: string, requestedAgent?: string, expectedKey?: string, provisioning?: ProvisioningAttempt) {
  const project = selectedOwner(cfg, host, checkout);
  if (expectedKey !== undefined && expectedKey !== project.key)
    throw new ProjectLeadError("folder_unavailable", "Folder ownership changed. Choose the folder again to confirm its working root.");
  const journal = leadJournalPath(project.key);
  const release = await acquireLock(journal.replace(/\.json$/, ".lock"), false, provisioning?.signal);
  try {
    provisioning?.signal?.throwIfAborted();
    invalidateResolution();
    if (selectedOwner(cfg, host, checkout).key !== project.key)
      throw new ProjectLeadError("folder_unavailable", "Folder ownership changed. Choose the folder again.");
    const live = sessions();
    await reconcileCreation(journal, project.key, live);
    const configs = configFiles().map(file => loadConfig(file));
    const { generation, latest } = latestLeads(configs, project.key);
    const conf = loadBurst({ project });
    // Resolved before any lead is checked, so a lead that failed to start is judged against what would start now.
    const agent = requestedAgent || projectLeadAgent(latest, conf);
    for (const candidate of latest) {
      const current = await currentLead(candidate, live, configs, agent);
      if (current) return expectedKey ? { ...current, terminalOnly: kind(loadBurst(candidate), { agent: candidate.agent_cmd }) === "opencode", disposition: "reused" as const } : current;
    }
    // Rex quitting or restarting drops the lead's session. A lead with a recorded conversation reopens in its own
    // effort and resumes it, so its board, bursts and reports stay attached. Without one, a closed effort or an
    // archived lead, it gets a replacement below.
    const lost = latest.find(c => lostLead(c, live));
    const block = lost && loadState(lost).project_lead?.block;
    const conversation = block && loadState(lost).transcripts[block];
    if (lost && conversation?.session_id && (!requestedAgent || requestedAgent === lost.agent_cmd)) {
      // The same checks as a live lead's before its harness resumes: installed, signed in.
      const resumed = lost.agent_cmd || (conversation.kind === "codex" ? "codex" : defaultAgent(conf));
      checkLeadHarness(conf, resumed, project.root);
      if (conversation.kind === "codex") await checkExistingCodex(harness(conf, { agent: resumed }), project.root, resumed);
      const attempt = provisioning && {
        requestId: provisioning.requestId,
        onDispatch() {
          provisioning.onDispatch();
          writeJson(journal, { project, label: lost.session, requestId: provisioning.requestId, dispatched: true, reopening: true });
        },
      };
      const r = await (await import("./reopen.ts")).reopen(lost, block, provisioning?.signal, attempt);
      // Reopen records the request together with the replacement Rex IDs before readiness is checked.
      await checkNewLead(loadConfig(lost._path));
      if (provisioning) rmSync(journal, { force: true });
      const reopened = { name: lost.name, session: lost.session, path: lost._path, host: "local", orchestrator: r.block };
      return expectedKey ? { ...reopened, terminalOnly: kind(conf, { agent: resumed }) === "opencode", disposition: "reused" as const } : reopened;
    }
    const label = project.name.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 40) || "Project";
    const base = label + " lead-" + createHash("sha256").update(project.key).digest("hex").slice(0, 8);
    const occupied = new Set([...configs.flatMap(c => [basename(c._path, ".json"), c.session]), ...live.map(s => s.label)].map(n => effortKey(String(n ?? ""))));
    let name = base;
    for (let n = 2; ; n++) {
      const slug = name.replaceAll(" ", "-");
      if (!occupied.has(effortKey(name)) && !existsSync(join(stateDir, slug))) break;
      name = base + "-" + n;
    }
    checkLeadHarness(conf, agent, project.root);
    const made = await newEffort(name, { repo: project.root, project, projectLead: true, generation: generation + 1,
      agent, selectedAgent: requestedAgent, quiet: true, journal, provisioning });
    await checkNewLead(loadConfig(made.path));
    return expectedKey ? { ...made, terminalOnly: kind(conf, { agent }) === "opencode", disposition: "created" as const } : made;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT" && err.syscall === "spawnSync rex")
      throw new ProjectLeadError("rex_missing", "Install and open Rex, then add the project again. Check Settings → Setup for its connection.");
    throw error;
  } finally {
    release!();
  }
}
/** Finish a project journal only when it contains exact Rex IDs from the same request. */
export async function resumeProvisionedLead(project: string, requestId: string) {
  const journal = leadJournalPath(project);
  const release = await acquireLock(journal.replace(/\.json$/, ".lock"), true);
  if (!release) return;
  try {
    const reopened = reopenedLead(project, requestId);
    if (existsSync(journal)) {
      const pending = readJson(journal);
      if (pending.requestId !== requestId || pending.project?.key !== project) return;
      if (pending.reopening) {
        if (!reopened) return;
      } else {
        if (!pending.session || !pending.block) return;
        persistLead(pending);
      }
      rmSync(journal, { force: true });
    }
    const cfg = reopened ?? configFiles().map(path => loadConfig(path)).find(config =>
      config.project_lead === project && config._provisioning?.requestId === requestId);
    if (!cfg) return;
    const lead = loadState(cfg).project_lead;
    if (lead?.starting && (lead.reopened_request === requestId ||
      (lead.session === cfg._provisioning?.session && lead.block === cfg._provisioning?.block))) await checkNewLead(cfg);
  } finally { release(); }
}

// The conventions file's `{pr}` line is the PR rules; a checkout with no GitHub origin has none, so the line goes.
export function conventions(template: string, pr: string, values: Bag) {
  return fill(pr ? template : template.replace(/^.*\{pr\}.*(\n|$)/gm, ""), { pr, ...values }).trimEnd();
}
function footer(
  cfg: Bag, c: Bag, p: Bag, name: string, report: string, sharing: string[], others: Bag[],
  boot: BootstrapResult | null = null, follows?: Bag, role: CheckoutRole = "helper", owns: string[] = [], checkout = "",
) {
  // A checkout with no GitHub origin cannot open a PR: a mode that needs one finishes on the commits and report there.
  const local = burstChecks(c, p).some((k) => PR_CHECKS.includes(k)) && noRemote(checkout);
  const finish = fill(local ? c.texts.finish_no_remote : c.finish[p.until], { report, done: cfg.done_marker }),
    texts = c.texts;
  const out = [
    "",
    "---",
    "## rex-effort conventions (added by burst)",
    conventions(promptFile(c, c.conventions), local ? "" : texts.pr_conventions ?? "", {
      name, session: cfg.session, ask: cfg.ask_marker, finish,
    }),
  ];
  if (projectIdentity(cfg)) out.push(fill(texts.project_context, { context: projectContextText(projectConfig(cfg), texts.project_fields) }), "");
  if (follows) out.push(fill(texts.follows, follows));
  if (sharing.length)
    out.push(fill(role === "writer" ? texts.area : texts.shared, { blocks: sharing.join(", "), owns: describeArea(owns) }));
  if (others.length) out.push(texts.held, ...others.map((b) => "  - " + b.name + ": " + held(b)));
  if (texts.runtime) out.push(texts.runtime);
  out.push(...bootstrapNotes(texts, boot));
  return out.join("\n") + "\n";
}

/** Launch options after argv or the client request has been decoded. */
export interface BurstCreateOptions extends BurstCheckOptions {
  prompt?: string;
  brief?: string;
  parent?: string;
  holds?: string;
  owns?: string[];
  from_last_commit?: boolean;
  ask_writer?: boolean;
  takeover?: string[];
  deferredFrom?: { block: string; checkout: string };
  follows?: { after: string; checkout: string; branch: string; report: string };
}

interface QueueLaunch {
  signal?: AbortSignal;
  beforeCreate(resources: { session: string; checkout: string }): void;
  created(block: string): void;
  removed(): void;
  complete(st: Bag, block: string): void;
}

class UnconfirmedBurst extends Error {
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super("Rex could not confirm the burst. Check the Board and checkout before retrying. " + detail, { cause });
  }
}

export interface BurstCreateContext {
  requestId: string;
  signal?: AbortSignal;
  cwd: string;
  callerBlock?: string;
  actor?: string;
  readStdin?: () => string;
  briefText?: string;
  report?: (kind: "progress" | "diagnostic", text: string) => void;
  onResult?: (result: BurstCreateResult) => void;
  queueLaunch?: QueueLaunch;
  scheduleQueue?: (cfg: Bag) => Promise<string[]>;
  onResource?: (resource: { session?: string; checkout?: string; thread?: string }) => void;
  onBlockChange?: (
    event: "creating" | "created" | "removed", block?: string, resources?: { session: string; checkout: string },
  ) => void;
}

async function spawnBlock(cfg: Bag, c: Bag, p: Bag, a: Bag, context: BurstCreateContext, claimedCheckout?: string) {
  // Names, shared checkouts and holds all come from the same Rex snapshot.
  // Serialize the check and the creation so concurrent CLI callers see the first burst.
  // An explicit --repo always makes a new worktree. A fork already owns its destination locks.
  const lock: LaunchLocks = { release: null, checkout: null, pins: null, claimedCheckout };
  try {
    if (!a.repo && !claimedCheckout && policyOf(c).pinned.length)
      lock.pins = await acquireLock(join(effortHome, "pinned.lock"), false, context.signal);
    lock.release = await acquireLock(cfg.state + ".burst.lock", false, context.signal);
    return await startBlock(cfg, c, p, a, lock, context);
  } finally {
    lock.checkout?.();
    lock.release?.();
    lock.pins?.();
  }
}
type LaunchLocks = { release: (() => void) | null; checkout: (() => void) | null; pins: (() => void) | null; claimedCheckout?: string };

function configuredPin(c: Bag, destination: string): boolean {
  const pins = policyOf(c).pinned;
  if (!pins.length) return false;
  const canonical = canonicalCheckoutPath(destination);
  return pins.some((pin) => {
    try {
      // The legacy selector resolves a pin inside a worktree to the checkout root.
      const nested = relative(canonical, canonicalCheckoutPath(pin));
      return !isAbsolute(nested) && nested !== ".." && !nested.startsWith(".." + sep);
    }
    catch { return false; }
  });
}

async function startBlock(
  cfg: Bag, c: Bag, p: Bag, a: Bag, lock: LaunchLocks, context: BurstCreateContext,
) {
  context.signal?.throwIfAborted();
  let { name } = a;
  let snapshot: Bag[] | undefined, session: string | undefined;
  const sidOf = () => session ??= effortSessionId(cfg);
  const readBlocks = () => snapshot ??= roles(cfg, rawBlocks(sidOf(), cfg));
  let { source: src, useDir } = burstLocation(p, a, readBlocks, context.cwd);
  if (!src) throw Error("Choose a Repo or Directory for this burst.");
  if (!a.dir && !a.repo && p.dir && !directory(src)) {
    context.onResource?.({ checkout: canonicalCheckoutPath(src) });
    mkdirSync(src, { recursive: true });
  }
  const briefText = a.brief && a.brief !== "-" ? context.briefText ?? readFileSync(resolve(context.cwd, expand(a.brief)), "utf8") : a.ticketText;
  if (!a.brief && !briefText && !a.task) throw Error("give a prompt and/or --brief FILE");
  const text =
    [
      ...(briefText != null ? [briefText.trimEnd()] : []),
      ...(a.task ? [briefText != null ? a.task : "# Task\n\n" + a.task] : []),
      // A fork's brief says where it came from and what it was started without.
      ...(a.forkNote ? [a.forkNote] : []),
    ].join("\n\n") + "\n";
  const fallback = cfg.agent_cmd || "claude";
  command(c, p, undefined, fallback);
  // Before anything is made: every skill must be one this harness can use.
  firstMessage(c, p, "", "", src, "", "", fallback, {}, requireAvailable(selectSkills(c, p, src, fallback)));
  const sid = sidOf(),
    st = loadState(cfg),
    // --replace: the block it replaces is gone by the time its successor starts.
    blocks = readBlocks().filter((b) => b.id !== a.replaces?.id),
    names = blocks.map((b) => b.name);
  // Two replaces of one block at once: the second finds it gone, and closes and starts nothing.
  if (a.replaces && !readBlocks().some((b) => b.id === a.replaces.id))
    throw Error((st.spawned[a.replaces.id]?.name || a.replaces.id) + " is already gone: another burst --replace got there first");
  // Where it works, judged by the Checkout policy before anything is made or named.
  const layout = planCheckout({
    c, p, a, src, useDir, blocks, elsewhere: otherBlocks(cfg, sid), spawned: st.spawned, state: st,
    name: name || nextName(structuredClone(st), names),
    worktrees: expand(c.worktrees), fetch: true, warn: (s) => context.report?.("diagnostic", "warning: " + s),
  });
  if (layout.refused) throw Error(layout.refused);
  const asked = src;
  ({ src, useDir } = layout);
  name = name || updateState(cfg, (s) => nextName(s, names));
  const nameProblem = burstNameProblem(name);
  if (nameProblem) throw Error("'" + name + "': " + nameProblem);
  if (names.includes(name)) throw Error("a block named " + name + " already exists");
  const spec = successor(st, a.parent || context.callerBlock || "");
  const parent = a.parent ? findBlock(blocks, spec) : blocks.find((b) => b.id === spec);
  for (const b of blocks) b.holds = st.holds[b.id] || [];
  const refuseHeld = (live: Bag[], holds: Bag) => {
    const taken = conflicts(live, holds, "", a.holds || []);
    if (taken.length) throw Error("--holds: already held: " + taken.join(", ") + ". Holds are exclusive; wait or pick another.");
  };
  refuseHeld(blocks, st.holds);
  const slug = burstSlug(name);
  let path: string,
    main: string | null = null,
    newBranch: string | undefined,
    baseCommit = "",
    madeFrom = src,
    pinnedFrom = "",
    sharing: string[] = [],
    // burst --fork: the fork was made, and bootstrapped, before this burst.
    boot: BootstrapResult | null = a.forkBoot ?? null,
    pristine = "",
    here: Bag[] = [],
    key = "",
    // A replacement takes over its predecessor's part: the writer's (and its area), or a helper's.
    role: CheckoutRole | undefined = a.as || (p.shared || a.replaces?.shared ? "helper" : undefined),
    owns: string[] = [];
  if (useDir) {
    if (!directory(src)) throw Error(src + " is not a directory");
    path = realpathSync(src);
    const top = topLevel(path);
    key = top || path;
    if (lock.claimedCheckout !== key) lock.checkout = await claimCheckout(key);
    context.signal?.throwIfAborted();
    // Writers split a shared checkout by file area; a second writer of the same area was refused by planCheckout.
    owns = role === "helper" ? parseOwns(a.owns, key) : layout.owns;
    here = blocks.filter((b) => top && ["agent", "orchestrator"].includes(b.role) && topLevel(b.cwd) === top);
    sharing = here.map((b) => b.name);
    for (const b of here) b.chain = blockChain(st, b.id);
    role ??= "writer";
    context.onResource?.({ session: sid, checkout: path });
    if (layout.pinned) {
      // Its own branch from the base, never the branch the last block left in the pinned checkout.
      [newBranch, baseCommit] = [layout.branch!, layout.base_commit!];
      pinnedFrom = branch(path) || run("git", "-C", path, "rev-parse", "HEAD").trim();
      run("git", "-C", path, "switch", "-q", "-c", newBranch, baseCommit);
    }
  } else {
    [main] = repoOf(src);
    if (!main) throw Error(src + " is not a git checkout");
    path = canonicalCheckoutPath(join(expand(c.worktrees), basename(main) + "-" + slug));
    if (jjOnly(main)) main = src; // A colocated secondary has a Git checkout of its own.
    if (configuredPin(c, path)) {
      // A legacy burst could select the directory as a pin as soon as Git creates it. Never wait for this lock
      // while holding the effort lock: a legacy caller can already hold it while waiting for this effort.
      lock.pins ??= await acquireLock(join(effortHome, "pinned.lock"), true, context.signal);
      if (!lock.pins) throw Error("Another launch is preparing a pinned checkout. Retry once it finishes.");
    } else {
      lock.pins?.();
      lock.pins = null;
    }
    lock.checkout = await claimCheckout(path);
    context.signal?.throwIfAborted();
    newBranch = a.branch || slug;
    // The check the plan made, again under the checkout's claim: another burst may have made it since.
    const taken = newCheckoutTaken(c, { name, checkout: path, branch: newBranch!, main, spawned: loadState(cfg).spawned });
    if (taken) throw Error(taken);
    owns = parseOwns(a.owns, path); // before anything is made
    if (newBranch!.startsWith("-")) throw Error("a branch name can't start with '-': " + newBranch);
    madeFrom = a.from_orchestrator && !a.repo ? src : main;
    baseCommit = run(
      "git",
      "-C",
      madeFrom,
      "rev-parse",
      "--verify",
      "--end-of-options",
      (layout.base || "HEAD") + "^{commit}",
    ).trim();
    const worktreeRepo = main, startCommit = baseCommit;
    await withGitWorktreeAdd(worktreeRepo, { branch: newBranch!, commit: startCommit, path }, () => {
      context.onResource?.({ session: sid, checkout: path });
      run("git", "-C", worktreeRepo, "worktree", "add", "-q", "-b", newBranch!, path, startCommit);
    }, context.signal);
    path = realpathSync(path);
    if (role === "helper") role = "writer"; // a new worktree has no one else to help
    key = path;
    // The project's bootstrap: ignored files copied from the checkout it was made from, then its setup command.
    // It touches only the new worktree, so other bursts go ahead while a long setup runs.
    lock.release!();
    lock.release = null;
    ({ boot, pristine } = await bootstrapNewWorktree(main, topLevel(src) || main, path, newBranch!, baseCommit, bootstrapSettings(main), context.signal));
    if (boot) context.report?.("diagnostic", bootstrapLine(boot));
  }
  const state = dirname(cfg.state),
    briefPath = join(state, "briefs", name + (a.replaces?.movedFrom ? `.move-${Date.now()}-${process.pid}` : "") + ".md"),
    report = join(state, "reports", name + ".md");
  let thread: Bag | null = null,
    turn: FirstTurn | null = null,
    createAttempted = false,
    bid = "";
  try {
    // While the lock was free for the setup, another block may have taken this name or one of the holds.
    if (main) {
      lock.release = await acquireLock(cfg.state + ".burst.lock", false, context.signal);
      context.signal?.throwIfAborted();
      const now = rawBlocks(sid, cfg);
      if (now.some((b) => b.name === name)) throw Error("a block named " + name + " already exists");
      refuseHeld(now, loadState(cfg).holds);
    }
    for (const f of [briefPath, report]) mkdirSync(dirname(f), { recursive: true });
    writeFileSync(
      briefPath,
      text.trimEnd() +
        "\n" +
        footer(
          cfg,
          c,
          p,
          name,
          report,
          sharing,
          blocks.filter((b) => held(b)),
          boot,
          a.follows,
          role,
          owns,
          path,
        ),
    );
    const h = harness(c, p, fallback),
      chosen = requireAvailable(selectSkills(c, p, path, fallback)),
      found = chosen.map((s) => [s.name, s.path] as const),
      rc = recorderConf({ ...cfg, recorder: { match: "^recorder", ...cfg.recorder } }, c.texts)!;
    const marks = {
      request: fill(rc.request, { n: "<pr>", worktree: "<worktree>", tickets: "<tickets>", repo: "<repo>" }),
      done: rc.done,
      blocked: rc.blocked,
    };
    const first = firstMessage(c, p, name, cfg.session, path, briefPath, report, fallback, marks, chosen);
    let cmd = command(
      c,
      p,
      first,
      fallback,
      found.length && h.skills ? bundle(found, join(state, "skills", name)) : undefined,
    );
    const checks = burstChecks(c, p);
    const checkoutBranch = newBranch || branch(path) || null;
    // Capture the checkout before the new agent can change it.
    const outcome = freezeFinishContract(checks, c.check_commands, path, checkoutBranch);
    // What was already changed there, so its own changes can be told from the person's and other blocks'.
    const start = checkoutStart(path);
    context.signal?.throwIfAborted();
    // Validation has passed. Retire the old block before the daemon starts its successor's turn.
    a.replaces?.stop?.();
    const launchedAt = new Date().toISOString();
    // Before the harness can record it: the burst's chat shows its brief as Effort's kickoff (EFT-68).
    recordSentFor(cfg.state, null, first, { kind: "effort", purpose: "kickoff" });
    // A Codex thread's first turn waits until its block is recorded and in the checkout guard, so the guard knows
    // the block of its very first edit (EFT-99).
    [thread, cmd, turn] = await serverStart(c, p, fallback, path, first, cmd, false, undefined, true);
    if (thread) context.onResource?.({ thread: thread.session_id });
    context.signal?.throwIfAborted();
    context.queueLaunch?.beforeCreate({ session: sid, checkout: path });
    const supervisor = supervisorCommand(cmd, undefined, thread && threadHold(h, thread.session_id));
    context.onBlockChange?.("creating", undefined, { session: sid, checkout: path });
    createAttempted = true;
    const made = JSON.parse(
      rex("window", "new", name, "-s", sid, "-c", path, "--focus=false", "--json", "--", ...supervisor),
    );
    const block = made?.block_ids?.[0];
    if (typeof block !== "string" || !block) throw Error("Rex did not return the created block ID.");
    bid = block;
    context.queueLaunch?.created(bid);
    context.onBlockChange?.("created", bid, { session: sid, checkout: path });
    const settled = await settle(sid, bid, h.dialogs || {});
    if (!settled.started) {
      const said = screenTail(settled.screen);
      throw Error(
        name +
          " exited right after starting" +
          (said ? "; its screen said:\n" + said + "\nRun it by hand to see more:" : "; run it by hand to see why:") +
          "\n  cd " +
          shellJoin([path]) +
          " && " +
          shellJoin(cmd),
      );
    }
    const fold = folder(cfg, { name, cwd: path, app: "agent", proc: "", wlabel: null });
    api(sid, "session.set_block_label", { block_id: bid, label: fold + "/" + name });
    api(sid, "session.detach_block", { block_id: bid });
    const settledAt = new Date().toISOString();
    const saved = {
      name,
      request_id: context.requestId,
      outcome_id: bid,
      finish_contract: outcome.finish,
      label: fold + "/" + name + " " + bid,
      dir: path,
      brief: briefPath,
      report,
      task: a.task || text.match(/^#+\s*(.+)/m)?.[1]?.trim() || "",
      shared: role === "helper",
      checkout_role: role,
      ...(owns.length ? { owns } : {}),
      profile: p.profile,
      kind: kind(c, p, fallback),
      agent: p.agent || fallback,
      ...modelChoice(c, p, a.model, fallback),
      skills: recorded(chosen),
      // What the launch was given on top of its profile, so `queue defer` can queue the same burst again.
      ...(a.skill?.length ? { skills_extra: a.skill } : {}),
      ...(a.without_skill?.length ? { skills_without: a.without_skill } : {}),
      ...(a.level ? { level: a.level } : {}),
      until: p.until,
      checks,
      parent: parent && parent.role !== "orchestrator" ? parent.id : null,
      branch: checkoutBranch,
      // What a new worktree was made from, so its checkout can say where it came from and where it goes back.
      // The base is the ref the policy chose (origin/main), or the branch of the checkout it was made from; a pinned
      // checkout's parent is the checkout the burst asked for.
      ...(baseCommit
        ? {
            base: (layout.base && layout.base !== "HEAD" ? layout.base : branch(madeFrom)) || "HEAD",
            base_commit: baseCommit,
            parent_checkout: topLevel(layout.pinned ? asked : layout.base && layout.base !== "HEAD" ? main! : madeFrom),
          }
        : {}),
      ...(layout.pinned ? { pinned: true } : {}),
      ...(a.approved ? { approved: true } : {}),
      ...(a.replaces ? { replaces: a.replaces.id, ...a.replaces.origin } : {}),
      ...(a.replaces?.movedFrom ? { moved_from: a.replaces.movedFrom } : {}),
      ...(a.forkInfo ?? {}),
      // A read-only profile: what the checkout held when it started, so done can tell what it changed.
      ...(start ? { start } : {}),
      ...(p.readonly ? { readonly: start ? { dirty: start.dirty } : { dirty: [] } } : {}),
      ...(boot ? { bootstrap: { copied: boot.copied, setup: boot.setup, passed: boot.passed } } : {}),
      ...(a.follows ? { after: a.follows.after } : {}),
      at: settledAt,
    };
    const live = a.holds?.length ? rawBlocks(sid, cfg) : [];
    const policy = updateState(cfg, (s) => {
      s.spawned[bid] = saved;
      if (a.replaces?.movedFrom) {
        s.predecessors[bid] = a.replaces.id;
        for (const sp of Object.values<Bag>(s.spawned)) if (sp.parent === a.replaces.id) sp.parent = bid;
      }
      if (a.deferredFrom?.block) s.predecessors[bid] = a.deferredFrom.block;
      rememberWorkLaunch(s, bid, launchedAt, outcome);
      // A block may have claimed one of them since the check above (`hold` does not take the burst lock).
      if (a.holds?.length) claim(s.holds, live, bid, a.holds);
      if (thread) putTranscript(s, bid, thread, "codex");
      context.queueLaunch?.complete(s, bid);
      for (const id of a.takeover ?? [])
        if (s.spawned[id]) Object.assign(s.spawned[id], { handed_to: name, shared: true, checkout_role: "helper", owns: [] });
      if (!useDir && !owns.length) return null;
      // The checkout policy: every block working there now and its part, this one included.
      const pol = handOver(policyFor(s.checkout_policy?.[key], here, s.spawned), a.takeover);
      pol[bid] = { name, role: role!, owns };
      (s.checkout_policy ??= {})[key] = pol;
      return pol;
    });
    if (policy) await syncGuard(cfg, key, {
      texts: c.texts, installOnly: true,
      onFailure: error => context.report?.("diagnostic", "warning: " + key + ": the checkout guard could not be written, so Git does not enforce the checkout policy there: " + error.message),
    });
    if (settled.waiting) {
      // Its harness stopped at a startup question Effort would not answer blind: it is the person's (EFT-312). As an
      // ask it reaches Needs you, and nudges leave the block alone (they would type into the question) until it works.
      const text = fill(c.texts.startup_question, { name, why: settled.waiting });
      record(cfg, "ask", { by: bid, block: bid, name, text });
      context.report?.("diagnostic", "warning: " + text);
    }
    const firstTurn = turn;
    turn = null;
    let readiness: "settled" | "waiting" = settled.waiting ? "waiting" : "settled";
    if (firstTurn) {
      try {
        await firstTurn.start();
      } catch (e) {
        // The block is up and recorded: it waits at Codex's prompt, where its brief can still be sent.
        readiness = "waiting";
        context.report?.("diagnostic", "warning: " + name + ": Codex did not start its first turn (" + (e as Error).message + "); send it the brief with rex-effort send " + name);
      }
    }
    return { label: saved.label, bid, saved, readiness };
  } catch (e) {
    turn?.drop();
    // Rex may have created the block before its reply was lost. Without its exact ID, leave the checkout and thread in place.
    if (createAttempted && !bid) throw new UnconfirmedBurst(e);
    if (bid) {
      try {
        rex("block", "close", "-s", sid, bid);
      } catch (error) {
        throw new UnconfirmedBurst(error);
      }
      context.onBlockChange?.("removed", bid, { session: sid, checkout: path });
      context.queueLaunch?.removed();
    }
    if (thread) await interruptThread(thread.session_id);
    if (pinnedFrom) {
      // Put an untouched pinned checkout back where it was.
      try {
        if (run("git", "-C", path, "rev-parse", "HEAD").trim() === baseCommit && !run("git", "-C", path, "status", "--porcelain").trim()) {
          run("git", "-C", path, "checkout", "-q", pinnedFrom);
          run("git", "-C", path, "update-ref", "-d", "refs/heads/" + newBranch, baseCommit);
        }
      } catch {
        /* Git retains a branch that changed during cleanup. */
      }
    }
    if (main && newBranch) {
      // A failed agent may already have edited or committed. Only discard our untouched checkout
      // and delete its ref if it still points at the original commit.
      try {
        if (
          !jjOnly(path) &&
          run("git", "-C", path, "rev-parse", "HEAD").trim() === baseCommit &&
          run("git", "-C", path, "status", "--porcelain", "--ignored") === pristine
        ) {
          // Only the bootstrap's own copies and setup output are there: nothing of the agent's is lost.
          run("git", "-C", main, "worktree", "remove", ...(pristine ? ["--force"] : []), path);
          run("git", "-C", main, "update-ref", "-d", "refs/heads/" + newBranch, baseCommit);
        }
      } catch {
        /* Git retains a worktree or branch that changed during cleanup. */
      }
    }
    throw e;
  }
}
async function ticketText(cfg: Bag, id: string) {
  const assets = join(dirname(cfg.state), "briefs");
  let result = await brief(id, cfg.tickets_dir, assets);
  if (!result && !(await linearCredential.read()) && existsSync(join(effortHome, ".env.onepass"))) {
    try {
      const data = execFileSync(
        "dev-env",
        ["--", ...runtimeCommand(fileURLToPath(import.meta.url), "ticket-brief", id, cfg.tickets_dir || "", assets)],
        { cwd: effortHome, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
      result = JSON.parse(data.trimEnd().split("\n").at(-1)!);
    } catch {
      /* same missing-source message as a direct lookup */
    }
  }
  if (!result)
    throw Error(worded({
      cli: "no ticket source has " + id + ": give --brief FILE, or set tickets_dir or LINEAR_API_KEY",
      app: "No ticket source has " + id + ". Write the task out instead, or add a Linear key in Settings, Setup.",
    }));
  return result.text;
}
export async function launchCommand(cmd: string, a: Bag, cfg: Bag, explicitEffort = false, queueLaunch?: QueueLaunch) {
  if (cmd === "supervise") return supervise(a.command);
  const name = a.name;
  if (cmd === "new") return newEffort(name!, a);
  if (cmd === "project-lead") {
    if (a.git_state || a.initialize_git) {
      if (a.initialize_git && !a.project_key) throw Error("Confirm the project before initializing Git.");
      return json(await projectSetupGit(cfg, a.host, a.repo, a.initialize_git ? a.project_key : undefined));
    }
    if (a.inspect) return json(inspectProject(cfg, a.host, a.repo));
    if (a.provider) return json(inspectProjectProvider(cfg, a.host, a.repo));
    return json(await openProjectLead(cfg, a.host, a.repo, a.agent, a.project_key));
  }
  if (cmd === "open") {
    console.log(openBoard(cfg));
    return;
  }
  if (cmd === "switch") {
    requireEffort(cfg);
    if (!a.agent) throw Error("--agent is required");
    const request: SwitchOperation = { effort: cfg.name, target: name!, agent: a.agent, model: a.model, level: a.level,
      without: a.without_skill, interrupt: !!a.interrupt, caller: currentCheckoutCaller() };
    if (a.check) {
      const hosted = await requestLocalOperation(cfg, "switch.check", request, undefined, advancedWorkflowTimeout("switch.check"));
      return json(hosted?.result ?? switchCheck(cfg, effortSessionId(cfg), name!, a.agent, a.model, a.level, a.without_skill));
    }
    const hosted = await requestLocalOperation(cfg, "switch.harness", request, undefined, advancedWorkflowTimeout("switch.harness"));
    const result = hosted?.result ?? await switchHarness(cfg, effortSessionId(cfg), name!, a.agent, a.model, a.level, !!a.interrupt, a.without_skill);
    for (const warning of result.warnings ?? []) console.error(warning);
    console.log(result.block);
    return;
  }
  if (cmd === "burst" && a.check) return burstCheck(cfg, a);
  if (cmd === "burst" && !explicitEffort && !cfg._path) {
    cfg = standing();
    scope(cfg);
  }
  const c = loadBurst(cfg);
  const context: BurstCreateContext = {
    requestId: a.request_id ?? randomUUID(),
    queueLaunch,
    signal: queueLaunch?.signal,
    cwd: process.cwd(),
    callerBlock: process.env.REX_BLOCK,
    actor: process.env.REX_EFFORT_BY,
    readStdin: () => readFileSync(0, "utf8"),
    report: (kind, text) => kind === "progress" ? console.log(text) : console.error(text),
    onResult: result => console.log(burstResultLine(result)),
  };
  return createBurstResolved(cfg, c, a, context, cmd === "recorder-add");
}

/** Execute a burst on behalf of a caller that has already chosen its effort and request identity. */
export function createBurst(cfg: Bag, a: BurstCreateOptions, context: BurstCreateContext): Promise<BurstCreateResult> {
  return withProjectResolution(async () => (await createBurstResolved(cfg, loadBurst(cfg), a, context, false)).result);
}

async function createBurstResolved(cfg: Bag, c: Bag, a: BurstCreateOptions, context: BurstCreateContext, isRecorder: boolean) {
  // --replace: read the block it replaces; it stops just before its successor starts where it worked, from its profile.
  if (!isRecorder) {
    const clash = burstFlagClash(a);
    if (clash) throw Error(clash);
  }
  // Before anything is queued, forked or made: the name is the block's label and names its branch.
  const nameProblem = a.name ? burstNameProblem(a.name) : null;
  if (nameProblem) throw Error("'" + a.name + "': " + nameProblem);
  const replacing = !isRecorder && a.replace ? await replaced(cfg, c, a, context) : null;
  const { p, modelOverride, levelOverride, skillsExtra, skillsWithout } = resolveBurstRun(c, a, replacing, isRecorder ? "recorder" : undefined);
  let task = a.prompt || "",
    blockName = a.name,
    text: string | undefined;
  if (isRecorder) {
    const names = new Set(rawBlocks(effortSessionId(cfg), cfg).map((b) => b.name));
    blockName ||= "recorder";
    if (!a.name) for (let i = 2; names.has(blockName); i++) blockName = "recorder-" + i;
    task = "Wait for recording requests.";
  } else {
    const fallback = cfg.agent_cmd || "claude",
      warning = modelOf(c, p, fallback)[1];
    if (warning) context.report?.("diagnostic", "warning: " + warning);
    for (const k of ignored(c, p, fallback))
      context.report?.("diagnostic", "warning: harness " + (p.agent || fallback) + " has no " + k + " flag: '" + p[k] + "' is ignored");
    if (a.brief === "-") {
      text = context.briefText ?? context.readStdin?.() ?? "";
      if (!text.trim() && !task) throw Error("--brief -: nothing on stdin");
    }
    // A replacement's brief comes first; a --brief FILE is added after it, as a prompt is.
    else if (a.brief && (replacing || context.briefText !== undefined))
      text = context.briefText ?? readFileSync(resolve(context.cwd, expand(a.brief)), "utf8");
    const id = !a.brief && !replacing && (task || blockName);
    if (id && new RegExp("^(?:" + cfg.ticket + ")$").test(id) && ticketIds(cfg.ticket, id).length) {
      text = await ticketText(cfg, id);
      blockName ||= id;
      task = "";
    }
  }
  let forked: Bag | null = null;
  const forks = a.fork && !isRecorder ? await import("./forks.ts") : null;
  if (a.after && !isRecorder) {
    const { queueBurst, startStandaloneQueueWhenReady } = await import("./queue.ts");
    // A brief read from stdin is kept beside the effort's briefs until the burst starts.
    const entry = queueBurst(cfg, a, text !== undefined && a.brief !== "-" ? blockName ?? null : null,
      undefined, a.brief === "-" || context.briefText !== undefined ? text : undefined, undefined, context);
    record(cfg, "queue", {
      by: context.callerBlock || context.actor || null, request_id: context.requestId,
      name: entry.name, queued_at: entry.at, after: entry.after, text: "after " + entry.after_name,
    });
    const starting = context.scheduleQueue ? await context.scheduleQueue(cfg) : await startStandaloneQueueWhenReady(cfg, undefined, context.signal);
    const result: BurstCreateResult = {
      phase: starting.includes(entry.name) ? "starting" : "queued",
      requestId: context.requestId, effort: cfg.name, name: entry.name,
      queueId: entry.request_id ?? context.requestId, after: entry.after, afterName: entry.after_name,
    };
    context.onResult?.(result);
    return { result };
  }
  if (forks && (a.base ?? "HEAD") !== "HEAD") throw Error("--base does not go with --fork: a fork starts from its parent checkout's last commit");
  if (!forks && (a.from_last_commit || a.ask_writer)) throw Error("--from-last-commit and --ask-writer go with --fork");
  if (replacing) text = [replacing.brief, text].filter(Boolean).join("\n\n");
  const forkClaim: { release?: () => void; pins?: () => void } = {};
  let started;
  try {
    if (forks) {
      // burst --fork: the fork, named after the block, then the burst in it. Its work merges back locally, no PR.
      const live = roles(cfg, rawBlocks(effortSessionId(cfg), cfg)),
        names = live.map((b) => b.name);
      blockName ||= updateState(cfg, (s) => nextName(s, names));
      if (names.includes(blockName)) throw Error("a block named " + blockName + " already exists");
      // The fork is this burst's checkout: the Checkout policy's cap is judged before it is made.
      const refused = forkRefusal(c, live, loadState(cfg).spawned, blockName, join(expand(c.worktrees), blockName));
      if (refused) throw Error(refused);
      forked = await forks.makeFork(cfg, {
        name: blockName,
        from: typeof a.fork === "string" ? a.fork : undefined,
        branch: a.branch,
        fromLastCommit: a.from_last_commit,
        askWriter: a.ask_writer,
        caller: { cwd: context.cwd, block: context.callerBlock, actor: context.actor },
        signal: context.signal,
        claimDestination: async (path) => {
          context.signal?.throwIfAborted();
          if (configuredPin(c, path))
            forkClaim.pins = (await acquireLock(join(effortHome, "pinned.lock"), false, context.signal))!;
          forkClaim.release = await claimCheckout(path);
        },
      });
      if (!a.until) p.until = "report";
      for (const line of forks.forkLines(forked)) context.report?.("progress", line);
    }
    started = await spawnBlock(cfg, c, p, {
      ...a,
      model: modelOverride,
      level: levelOverride,
      skill: skillsExtra,
      without_skill: skillsWithout,
      ...(forked
        ? {
            dir: forked.path,
            repo: undefined,
            forkNote: forks!.forkBrief(c, forked),
            forkInfo: { base: forked.base, base_commit: forked.base_commit, parent_checkout: forked.parent, fork: forked.name },
            forkBoot: forked.bootstrap ?? null,
          }
        : {}),
      holds: (a.holds ?? (!a.move_to ? replacing?.holds.join(",") : "") ?? "").split(",").filter(Boolean),
      name: blockName || replacing?.name,
      task,
      ticketText: text,
      ...(replacing && { dir: replacing.checkout, brief: undefined, replaces: replacing.replaces }),
    }, context, forked?.path);
  } catch (e) {
    if (forked && !(e instanceof UnconfirmedBurst)) forks!.undoFork(cfg, forked);
    if (replacing?.stopped())
      // By id: a successor keeps the name, so a block replaced before has several archived blocks of that name.
      (e as Error).message += `\n${replacing.name} was already retired: rex-effort reopen ${replacing.replaces.id} brings it back.`;
    throw e;
  } finally {
    forkClaim.release?.();
    forkClaim.pins?.();
  }
  const { label, bid, saved, readiness } = started;
  if (replacing?.notifyMove) await replacing.notifyMove(bid);
  if (forked)
    updateState(cfg, (s) => {
      if (s.forks?.[forked!.name]) s.forks[forked!.name].block = bid;
    });
  const { profile: profileName, kind: h, branch: ref, dir, brief: briefPath, report } = saved;
  const result: BurstCreateResult = {
    phase: "started", requestId: context.requestId, effort: cfg.name, name: saved.name,
    block: bid, label, harness: readiness,
  };
  context.onResult?.(result);
  record(cfg, "burst", {
    by: context.callerBlock || context.actor || null, request_id: context.requestId,
    block: bid,
    name: saved.name,
    profile: profileName,
    harness: h || p.agent || cfg.agent_cmd || "claude",
    branch: ref,
    dir,
    brief: briefPath,
    report,
    task: saved.task,
    ...(saved.bootstrap ? { bootstrap: saved.bootstrap } : {}),
  });
  return { result, bid, saved };
}
/** The block --replace names, read before anything changes: its brief, report path, branch, holds, what is left, and how to stop it. */
async function replaced(cfg: Bag, c: Bag, a: BurstCreateOptions, context: BurstCreateContext) {
  if (!cfg._path) throw Error("--replace needs an effort");
  const { collect } = await import("./model.ts");
  const { retireBlock } = await import("./upkeep.ts");
  const d = await collect(cfg);
  const st = loadState(cfg);
  const { old, sp, checkout, from, target, to, profile, run: replacementRun } = replacementTarget(d.blocks, st, a.replace!, a.move_to, { block: context.callerBlock || "", cwd: context.cwd });
  const read = (path?: string) => {
    try {
      return path ? readFileSync(path, "utf8") : "";
    } catch {
      return "";
    }
  };
  const brief = replacementBrief(c.texts, {
    old: old.name,
    brief: ownBrief(read(sp.brief)),
    report: sp.report || "",
    branch: branch(checkout) || sp.branch || null,
    checkout,
    left: (old.left || []).map(([, text]: [string, string]) => text),
    prs: (old.prs || []).map((p: Bag) => p.url),
  }) + (a.move_to ? "\n\n" + fill(c.texts.move_checkout_brief, { from, to }) : "");
  let stopped = false;
  const origin = Object.fromEntries(["base", "base_commit", "parent_checkout"].filter((k) => sp[k] != null).map((k) => [k, sp[k]]));
  return {
    name: old.name,
    profile,
    checkout: target,
    brief,
    run: replacementRun,
    notifyMove: a.move_to ? async (bid: string) => {
      const { sendGuard } = await import("./blockControl.ts");
      const text = fill(c.texts.move_checkout_notice, { name: old.name, from, to });
      record(cfg, "move-checkout", { block: bid, previous: old.id, name: old.name, from, to, text });
      for (const b of d.agent_blocks) {
        if (b.id === old.id || !b.cwd || ![from, to].includes(topLevel(b.cwd) || b.cwd)) continue;
        try {
          await sendGuard(b, cfg.typing_marker, {});
          sendWork(cfg, b.id, text, b.app, { kind: "effort", purpose: "notice" });
          record(cfg, "send", { block: b.id, name: b.name, text }, true);
        } catch (error) {
          context.report?.("diagnostic", "Could not notify " + b.name + ": " + (error as Error).message);
        }
      }
    } : undefined,
    // What the old block held (a database, a port) its successor holds on in the same checkout.
    holds: (st.holds[old.id] || []) as string[],
    stopped: () => stopped,
    replaces: {
      id: old.id,
      shared: !!sp.shared,
      owns: a.move_to ? undefined : sp.owns as string[] | undefined,
      origin: a.move_to ? {} : origin,
      movedFrom: a.move_to ? from : undefined,
      stop: () => {
        const screen = retireBlock(cfg, old, d.sid);
        stopped = true; // not when the close failed: another replace of it got there first
        record(cfg, "retire", { block: old.id, name: old.name, screen, replaced: true });
        context.report?.("diagnostic", "retired " + old.name + " → " + (screen || "no screen saved"));
      },
    },
  };
}
if (import.meta.main && process.argv[2] === "ticket-brief") {
  console.log(JSON.stringify(await brief(process.argv[3]!, process.argv[4], process.argv[5])));
}
