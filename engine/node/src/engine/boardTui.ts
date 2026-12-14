import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { emitKeypressEvents, type Key } from "node:readline";
import { promisify, stripVTControlCharacters } from "node:util";
import { resolveBoardCli } from "./boardCli.ts";
import { serveLink } from "../node/engineClient.ts";
import { ensureEngineSocket } from "../node/engineLifecycle.ts";
import { DIRECT_ENGINE_ENV } from "../shared/engineProtocol.ts";
import { api, effortHome, engineOf, loadConfig, loadState, rawBlocks, rex, root, sendText, sendWork, updateState, type Bag } from "./core.ts";
import { autoAct, detachMemo, holdEngine } from "./acting.ts";
import { fill, settings, splitArgs } from "./burst.ts";
import { collect, held, mapSource, patchBlocks, roles } from "./model.ts";
import { availableActions, checkoutActionArgs, laneActions, type CheckoutAction } from "../shared/checkoutActions.ts";
import { schema } from "./args.ts";
import { agentText, mapLanes, mapRows, originText, tipParts, treePrefix, TROUBLE_LABEL } from "../shared/checkoutMap.ts";
import { covers, history, idle, recorderLog, requestRecording } from "./recorder.ts";
import { checks } from "./gitinfo.ts";
import { briefs } from "./tickets.ts";

type Page = "Inbox" | "Status" | "Checkouts" | "Checkout actions" | "Checkout result" | "PR" | "Parent" | "Settings" | "Recorders";
type Row = { kind: string; key: string; text: string; obj: Bag };
const row = (kind: string, key: string, text: string, obj: Bag): Row => ({ kind, key, text, obj });
const label = (p: Bag) => p.repo + "#" + p.n;
const checkoutCommands = availableActions(Object.keys(schema));
const prRow = (p: Bag) =>
  row(
    "pr",
    label(p),
    [label(p), p.tickets.join(","), p.state, p.ci, p.review, p.cell, p.title].filter(Boolean).join("  "),
    p,
  );
const blockRow = (b: Bag, kind = "block") =>
  row(
    kind,
    b.id,
    [
      b.folder,
      b.name,
      b.id.slice(-6),
      b.role,
      b.state,
      (b.tickets || []).join(","),
      b.prs?.[0] && label(b.prs[0]),
      held(b),
      b.shared?.length ? "shared" : "",
      b.question || b.done || b.unfinished || b.now || b.task,
    ]
      .filter(Boolean)
      .join("  "),
    b,
  );
const clean = (text: unknown) =>
  stripVTControlCharacters(String(text ?? "")).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");
const textRows = (lines: string[]) =>
  lines.flatMap((s) => s.split("\n")).map((s, i) => row("text", "line:" + i, s, {}));
export function boardRows(d: Bag, page: "Inbox" | "Status", old = false): Row[] {
  if (page === "Inbox")
    return [
      ...d.merge.map((p: Bag) => ({ ...prRow(p), text: "MERGE  " + prRow(p).text })),
      ...d.asks.map((b: Bag) => row("ask", b.id, "ASK    " + b.name + "   " + b.question, b)),
      ...d.done.map((b: Bag) => row("done", b.id, "DONE   " + b.name + "   " + b.done, b)),
    ];
  const blocks = (d.blocks as Bag[])
    .filter((b) => b.role !== "cockpit")
    .sort(
      (a, b) =>
        Number(b.role === "orchestrator") - Number(a.role === "orchestrator") ||
        String(a.folder).localeCompare(b.folder) ||
        a.name.localeCompare(b.name),
    );
  return [
    ...d.progress.map((p: Bag) =>
      row(
        "parent",
        p.id,
        "Parent  " +
          p.id +
          "  " +
          p.children.filter((c: Bag) => c.stage === "done").length +
          "/" +
          p.children.length +
          " done  " +
          p.title,
        p,
      ),
    ),
    ...blocks.map((b) => blockRow(b)),
    ...d.prs.filter((p: Bag) => old || p.recent).map(prRow),
  ];
}

/**
 * The Checkouts page: the checkout map as rows (shared/checkoutMap.ts). A lane, then one row per agent at its tip (Enter
 * jumps to it, as on Status); a fold of finished lanes opens with Enter.
 */
export function checkoutRows(d: Bag, expanded: ReadonlySet<string> = new Set()): Row[] {
  const lanes = mapLanes([mapSource(d)]);
  const byKey = new Map(lanes.map((l) => [l.key, l]));
  const blocks = new Map((d.blocks as Bag[]).map((b) => [b.id, b]));
  const rows = mapRows(lanes, { expanded });
  return rows.flatMap((r, i) => {
    const prefix = treePrefix(r);
    if (r.kind === "fold")
      return [row("fold", r.key, `${prefix}… ${r.count} finished (Enter ${r.open ? "folds" : "shows"} them)`, { parentKey: r.parentKey, open: r.open })];
    const l = r.lane;
    // Under the lane: the lines that carry on past it, and its own down to its first child.
    const under =
      (r.depth ? r.rails.slice(1).map((on) => (on ? "│  " : "   ")).join("") + (r.last ? "   " : "│  ") : "") +
      ((rows[i + 1]?.depth ?? 0) > r.depth ? "│   " : "    ");
    const text = [l.name, originText(l, byKey), tipParts(l).join(", "), ...l.trouble.map((t) => TROUBLE_LABEL[t].toUpperCase())].join("  ");
    return [
      row("checkout", l.key, prefix + text + (l.finished ? "  (finished)" : ""), l),
      ...l.agents.map((a) => row("block", a.id, under + agentText(a), blocks.get(a.id) ?? { id: a.id, name: a.name })),
    ];
  });
}

function jump(sid: string, b: Bag) {
  if (b.placed) {
    api(sid, "session.focus_block", { block_id: b.id });
    return;
  }
  let win = JSON.parse(rex("session", "inspect", sid, "--json")).windows.find((w: Bag) => w.label === "Block");
  if (!win) {
    win = JSON.parse(rex("window", "new", "Block", "-s", sid, "--focus=false", "--json"));
    api(sid, "session.move_block", { block_id: b.id, anchor_block_id: win.block_ids[0] });
    rex("block", "close", win.block_ids[0]);
  } else {
    const shown: string[] = win.layers.flatMap((l: Bag) => l.blocks.map((v: Bag) => v.block_id));
    if (!shown.includes(b.id)) api(sid, "session.move_block", { block_id: b.id, anchor_block_id: shown[0] });
    for (const id of shown.filter((id) => id !== b.id)) api(sid, "session.detach_block", { block_id: id });
  }
  api(sid, "session.focus_window", { window_id: win.window_id });
}

// Primary, foreground and background for the built-in names accepted in effort configs.
const palettes: Record<string, string[]> = {
  "textual-dark": ["0178d4", "e0e0e0", "121212"],
  "textual-light": ["004578", "212121", "e0e0e0"],
  nord: ["88c0d0", "d8dee9", "2e3440"],
  gruvbox: ["85a598", "ebdbb2", "282828"],
  "catppuccin-mocha": ["f5c2e7", "cdd6f4", "181825"],
  "catppuccin-latte": ["8839ef", "4c4f69", "eff1f5"],
  "catppuccin-frappe": ["ca9ee6", "c6d0f5", "303446"],
  "catppuccin-macchiato": ["c6a0f6", "cad3f5", "24273a"],
  dracula: ["bd93f9", "f8f8f2", "282a36"],
  "tokyo-night": ["bb9af7", "a9b1d6", "1a1b26"],
  monokai: ["ae81ff", "f8f8f2", "272822"],
  flexoki: ["205ea6", "cecdc3", "100f0f"],
  "solarized-light": ["268bd2", "586e75", "fdf6e3"],
  "solarized-dark": ["268bd2", "93a1a1", "002b36"],
  "rose-pine": ["c4a7e7", "e0def4", "191724"],
  "rose-pine-moon": ["c4a7e7", "e0def4", "232136"],
  "rose-pine-dawn": ["907aa9", "575279", "faf4ed"],
  "atom-one-dark": ["61afef", "abb2bf", "282c34"],
  "atom-one-light": ["4078f2", "383a42", "fafafa"],
};
function theme(name: string) {
  if (name === "ansi-dark" || name === "ansi-light") return { normal: "\x1b[0m", primary: "\x1b[34m" };
  const [accent, fg, bg] = palettes[name] || palettes["tokyo-night"];
  const color = (mode: number, hex: string) =>
    "\x1b[" +
    mode +
    ";2;" +
    hex
      .match(/../g)!
      .map((c) => parseInt(c, 16))
      .join(";") +
    "m";
  return { normal: "\x1b[0m" + color(38, fg) + color(48, bg), primary: color(38, accent) };
}

const help: Record<Page, string> = {
  Inbox: "↑↓ choose  Enter open  e reply  d dismiss  m merge page  2 status  3 checkouts  q quit",
  Status:
    "↑↓ choose  Enter open  v preview  a older PRs  k kick off  b burst  c config  S settings  Q recorders  s detach  x retire  3 checkouts",
  Checkouts: "↑↓ choose  Enter checkout actions / jump / show finished  1 inbox  2 status  q quit",
  "Checkout actions": "↑↓ choose  Enter select action  Esc back",
  "Checkout result": "↑↓ scroll  Esc back",
  PR: "Esc back  m merge page  v proof  b design files  R record  j block",
  Parent: "Esc back  ↑↓ choose  Enter PR details",
  Settings: "Esc back  ↑↓ choose  c edit  g edit globally  p problems",
  Recorders: "Esc back  ↑↓ choose  R record  A toggle automatic  o open  j jump  y copy",
};

export function boardCliInvocation(cfg: Bag, args: string[], bundled?: string, path?: string): [string, string[]] {
  const executable = resolveBoardCli(bundled, path);
  const registered = cfg._path && resolve(cfg._path) === resolve(effortHome, "efforts", cfg.name + ".json");
  const effort = executable?.independent !== false && registered ? cfg.name : cfg._path || cfg.session;
  const parameters = ["-e", effort, ...args];
  return executable && !executable.onPath
    ? [process.execPath, [executable.path, ...parameters]]
    : [executable?.path ?? "rex-effort", parameters];
}

export async function tuiCommand(initial: Bag): Promise<void> {
  const input = process.stdin,
    output = process.stdout;
  if (!input.isTTY || !output.isTTY) throw new Error("tui needs an interactive terminal");
  let cfg = initial,
    d: Bag | null = null,
    page: Page = "Inbox",
    selection = 0,
    selectedKey = "",
    status = "Loading…";
  let old = false,
    preview = false,
    onlyProblems = false,
    modal: Bag | null = null;
  const unfolded = new Set<string>();
  const stack: { page: Page; modal: Bag | null; selection: number; key: string }[] = [];
  let settingRows: Bag[] = [],
    entries: Row[] = [],
    checkRows: Bag[] = [],
    briefRows: string[] = [],
    designFiles: string[] = [],
    historyRows: string[][] = [],
    selectedRecorder = "";
  let prompt: { kind: string; value: string; block?: Bag; checkout?: { action: CheckoutAction; path: string } } | null = null;
  let screenId = "",
    screenText = "",
    portfolio = "",
    firstVisible = 0,
    visibleCount = 0;
  let screenTimer: NodeJS.Timeout | undefined,
    portfolioTimer: NodeJS.Timeout | undefined,
    screenBusy = false;
  let retiring = "",
    retireAt = 0,
    quitAt = 0,
    closed = false,
    badge = "",
    lease: (() => void) | null = null;
  let watch: ChildProcess | null = null,
    reconnect: NodeJS.Timeout | undefined,
    debounced: NodeJS.Timeout | undefined;
  let refreshTimer: NodeJS.Timeout | undefined,
    busy: Promise<void> | undefined,
    queued = false,
    fullRefresh = false;
  const memo = detachMemo();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const message = (s: unknown) => {
    status = String(s);
    draw();
  };
  const clip = (s: string) =>
    clean(s)
      .replaceAll("\n", " ")
      .slice(0, Math.max(10, (output.columns || 80) - 1));
  const current = () => entries[selection];
  const block = (): Bag | undefined => {
    const r = current();
    return page === "PR"
      ? modal?.block
      : ["block", "rec", "ask", "done"].includes(r?.kind)
        ? r.obj
        : r?.kind === "pr"
          ? r.obj.block
          : undefined;
  };
  const pr = (): Bag | undefined =>
    page === "PR" ? modal || undefined : current()?.kind === "pr" ? current().obj : current()?.obj?.prs?.[0];
  const orch = () => {
    const o = d?.agent_blocks.find((b: Bag) => b.role === "orchestrator");
    if (!o) throw Error("No orchestrator block in this effort");
    return o;
  };
  async function cli(...args: string[]) {
    const [executable, argv] = boardCliInvocation(cfg, args);
    const result = await promisify(execFile)(executable, argv, { maxBuffer: 8 << 20 });
    return result.stdout.trim();
  }
  const screen = (b: Bag) => (b.id === screenId ? screenText : b.screen || "");
  async function previewTick() {
    const b = block();
    if (!b || screenBusy || closed || !(page === "Inbox" || page === "PR" || (page === "Status" && preview))) return;
    screenBusy = true;
    try {
      const { stdout } = await promisify(execFile)(
        "rex",
        ["block", "call", "-b", b.id, "format", JSON.stringify({ scrollback: false, format: "vt" })],
        { timeout: 5000, maxBuffer: 1 << 20 },
      );
      screenId = b.id;
      screenText = JSON.parse(stdout).content || "";
      draw();
    } catch {
      /* The selection may have closed. Its last collected screen is still visible. */
    } finally {
      screenBusy = false;
    }
  }
  async function portfolioTick() {
    try {
      portfolio = (await cli("portfolio"))
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .join("  │  ");
      draw();
    } catch {
      /* Sessions may be reconnecting. */
    }
  }
  function draw() {
    if (closed) return;
    let details: string[] = [];
    if (d) {
      if (page === "Inbox" || page === "Status") {
        entries = boardRows(d, page, old);
        if (page === "Status" && preview) entries = entries.filter((r) => r.kind !== "pr");
      }
      if (page === "Checkouts") entries = checkoutRows(d, unfolded);
      if (page === "Checkout actions" && modal) {
        const checkout = d.checkouts.find((c: Bag) => c.path === modal!.path);
        entries = checkout ? laneActions(checkout, checkoutCommands).map((action) =>
          row("checkout-action", action.id, action.label + "  " + action.description, { action })) : [];
        details = [modal.path];
      }
      if (page === "Checkout result" && modal) entries = textRows([modal.text]);
      if (page === "Parent")
        entries = (modal?.children || []).map((c: Bag) =>
          row(
            c.pr ? "pr" : "child",
            c.id,
            [c.id, c.stage, c.pr && label(c.pr), c.pr?.ci, c.pr?.cell, c.pr?.block?.name, c.title]
              .filter(Boolean)
              .join("  "),
            c.pr || c,
          ),
        );
      if (page === "Settings")
        entries = settingRows
          .filter((r) => !onlyProblems || r.problem)
          .map((r) =>
            row("setting", r.key, [r.area, r.key, r.source, JSON.stringify(r.value), r.problem].join("  "), r),
          );
      if (page === "Recorders") {
        const rc = d.recorder;
        entries = [
          ...d.recorders.map((b: Bag) => blockRow(b, "rec")),
          ...d.prs
            .filter(
              (p: Bag) => p.state === "OPEN" && covers(rc, p) && /^(none|stale|asked|retake|BLOCKED)/.test(p.cell),
            )
            .map(prRow),
          ...historyRows.map(([n, t, s, r, url], i) =>
            row("history", "history" + i, ["#" + n, t, s, r, url].join("  "), { url }),
          ),
        ];
        details = [
          rc.request,
          "Automatic recording " +
            (rc.auto ? "on" : "off") +
            " · " +
            rc.setup +
            " · " +
            idle(d.recorders).length +
            " idle",
        ];
      }
      if (page === "PR" && modal) {
        const p = modal;
        const changed = (p.rec && d.compare[p.repo + ":" + p.rec.sha + ".." + p.head]) || [];
        entries = textRows([
          label(p) + "  " + p.title,
          p.url,
          p.branch + " @ " + p.head.slice(0, 10) + "  " + (p.worktree || ""),
          [p.state, p.ci, p.review, p.cell, ...(p.linear || []).map((l: Bag) => l.name)].filter(Boolean).join("  "),
          ...(p.rec ? [p.rec.url] : []),
          ...changed.map((f: string) => "Changed since proof  " + f),
          ...checkRows.map((c) => c.bucket + "  " + c.name),
          ...briefRows,
          ...designFiles,
          ...(p.block ? [p.block.name, screen(p.block)] : []),
        ]);
      }
    }
    if (selectedKey) {
      const i = entries.findIndex((r) => r.kind + ":" + r.key === selectedKey);
      if (i >= 0) selection = i;
    }
    selection = Math.max(0, Math.min(entries.length - 1, selection));
    const r = current();
    selectedKey = r ? r.kind + ":" + r.key : "";
    if (r?.kind === "rec") selectedRecorder = r.key;
    if (page === "Inbox" && r?.kind === "pr") details = [r.obj.url, r.obj.title, r.obj.cell];
    else if ((page === "Inbox" || (page === "Status" && preview)) && block())
      details = [block()!.name, ...String(screen(block()!)).split("\n").slice(-7)];
    else if (r?.kind === "setting") details = [JSON.stringify(r.obj.value), r.obj.problem].filter(Boolean);
    const height = Math.max(3, (output.rows || 24) - 7 - Math.min(8, details.length));
    const from = Math.max(0, Math.min(selection - Math.floor(height / 2), entries.length - height));
    const head = [
      cfg.name,
      page,
      service && !service.up() ? "engine disconnected" : d?.engine && "engine " + d.engine,
      d &&
        d.asks.length +
          " asks  " +
          d.merge.length +
          " ready  " +
          d.agent_blocks.filter((b: Bag) => b.state === "working").length +
          " working",
    ]
      .filter(Boolean)
      .join("  ·  ");
    firstVisible = from;
    visibleCount = Math.min(height, entries.length - from);
    const colors = theme(cfg.theme);
    const lines = [colors.primary + "\x1b[1m" + clip(head) + colors.normal, clip(help[page]), clip(portfolio), ""];

    for (const [i, item] of entries.slice(from, from + height).entries()) {
      const here = from + i === selection;
      lines.push((here ? "\x1b[7m" : "") + clip((here ? "› " : "  ") + item.text) + (here ? colors.normal : ""));
    }
    if (!entries.length) lines.push(page === "Inbox" && d ? "Nothing needs you" : "—");
    lines.push("", ...details.slice(0, 8).map(clip), clip(prompt ? prompt.kind + " › " + prompt.value : status));
    output.write(colors.normal + "\x1b[H" + lines.map((l) => "\x1b[2K" + l).join("\r\n") + "\x1b[J");
  }
  function select(i: number) {
    selection = i;
    selectedKey = "";
    draw();
  }
  function switchPage(next: Page, obj: Bag | null = null) {
    if (next !== "Status" && next !== "Inbox" && next !== "Checkouts") stack.push({ page, modal, selection, key: selectedKey });
    else stack.length = 0;
    page = next;
    modal = obj;
    if (next === "Settings") settingRows = settings(cfg);
    select(0);
  }
  // serve discovers efforts/*.json by filename, even when the configured name differs.
  // Direct mode, plain sessions and files outside that registry retain the legacy lease handoff.
  const registered = !!initial._path && initial._path.endsWith(".json") &&
    dirname(resolve(initial._path)) === resolve(effortHome, "efforts");
  const startup = new AbortController();
  const managed = registered && process.env[DIRECT_ENGINE_ENV] !== "1";
  const service = managed ? serveLink({
    engine: "typescript",
    async start() {
      try {
        const path = await ensureEngineSocket({ mode: "start-if-needed", target: "local", signal: startup.signal });
        startup.signal.throwIfAborted();
        if (!path) throw Error("Local engine unavailable");
        return createConnection(path);
      } catch (error) {
        if (!closed) message(error instanceof Error ? error.message : error);
        throw error;
      }
    },
    onEvent() {},
    onState(up) {
      if (closed) return;
      if (up) void refresh();
      else draw();
    },
    retryMs: 1000,
  }) : undefined;
  async function owner() {
    if (managed) return false;
    lease = await holdEngine(cfg, "board", lease);
    return !!lease;
  }
  function refresh(full = true) {
    if (closed) return;
    queued = true;
    fullRefresh ||= full;
    busy ??= Promise.resolve()
      .then(async () => {
        while (queued && !closed) {
          queued = false;
          const all = fullRefresh || !d;
          fullRefresh = false;
          try {
            const acts = await owner();
            if (closed) break;
            if (all || !d) {
              cfg = loadConfig(cfg._path || cfg.session);
              if (page === "Settings") settingRows = settings(cfg);
              d = await collect(cfg, { writeSignals: acts, engine: acts ? "board" : engineOf(cfg) });
            } else {
              const bl = roles(cfg, rawBlocks(d.sid, cfg));
              d = patchBlocks(cfg, d, bl, loadState(cfg), acts);
            }
            if (closed) break;
            if (acts && (await owner())) await autoAct(cfg, d, memo, all);
            d.engine = lease ? "board" : engineOf(cfg);
            const win = d.blocks.find((b: Bag) => b.placed && b.wlabel?.startsWith("Board"));
            const n = d.asks.length + d.merge.length + d.done.length,
              blocked = d.agent_blocks.filter((b: Bag) => b.state === "blocked").length;
            const next =
              "Board ⟳" +
              d.agent_blocks.filter((b: Bag) => b.state === "working").length +
              (blocked ? " ✋" + blocked : "") +
              (n ? " ✉" + n : "");
            if (win && next !== badge) {
              api(d.sid, "session.set_window_label", { window_id: win.window, label: next });
              badge = next;
            }
            if (page === "Recorders" && d.recorder)
              historyRows = history(d.recorder, d.recorders, (id) => rex("capture", "-b", id, "--unwrap"), d.prs, recorderLog(cfg));
            if (page === "PR" && modal) modal = d.prs.find((p: Bag) => label(p) === label(modal!)) || modal;
            if (!watch) listen();
            status = d.prs_stale || "Updated " + new Date().toLocaleTimeString();
          } catch (e) {
            status = e instanceof Error ? e.message : String(e);
          }
          draw();
        }
      })
      .finally(() => {
        busy = undefined;
      });
    return busy;
  }
  function listen() {
    if (!d || watch || reconnect || closed) return;
    const child = (watch = spawn("rex", ["do", "-s", d.sid, join(root, "rex_effort/watch.lua")], {
      stdio: ["ignore", "pipe", "ignore"],
    }));
    child.stdout.on("data", () => {
      if (!debounced)
        debounced = setTimeout(() => {
          debounced = undefined;
          void refresh(false);
        }, 650);
    });
    child.on("error", () => {});
    child.once("close", () => {
      watch = null;
      if (!closed)
        reconnect = setTimeout(() => {
          reconnect = undefined;
          listen();
        }, 3000);
    });
  }
  async function showPr(p: Bag) {
    checkRows = [];
    designFiles = [];
    briefRows = [];
    const local = briefs(cfg.tickets_dir);
    for (const tid of p.tickets) {
      const b = local[tid];
      if (!b) continue;
      briefRows.push(b.text);
      for (const [name] of b.text.matchAll(/[\w.-]+\.(?:html|png|pdf|fig)\b/g))
        for (const dir of [dirname(b.path), dirname(dirname(b.path))]) {
          const path = join(dir, name);
          if (existsSync(path) && !designFiles.includes(path)) designFiles.push(path);
        }
    }
    switchPage("PR", p);
    const result = await checks(p);
    if (page === "PR" && modal && label(modal) === label(p)) {
      checkRows = result;
      draw();
    }
  }
  async function submit() {
    const box = prompt;
    prompt = null;
    if (!box || !box.value.trim()) return;
    const value = box.value.trim();
    if (box.checkout) {
      const { action, path } = box.checkout;
      if (action.confirm && !/^y(?:es)?$/i.test(value)) return;
      let result: string;
      try {
        const args = checkoutActionArgs(action.id, path, d?.checkouts ?? [], checkoutCommands, action.needsName ? value : undefined);
        result = await cli(...args);
      } catch (error) {
        const failure = error as Error & { stderr?: string };
        result = failure.stderr?.trim() || failure.message;
      }
      await refresh();
      switchPage("Checkout result", { text: result });
      return;
    }
    if (box.kind === "Reply" && box.block) {
      const b = box.block;
      sendWork(cfg, b.id, value, b.app);
      updateState(cfg, (st) => {
        st.answered[b.id] = b.signal?.at || b.question;
      });
    }
    if (box.kind === "Kick off") {
      const o = orch();
      sendText(o.id, fill(cfg.kickoff, { ticket: value.toUpperCase() }), o.app);
    }
    if (box.kind === "Burst") {
      const args = splitArgs(value);
      if (!args.some((s) => s === "--repo" || s === "--dir" || /^--(repo|dir)=/.test(s)))
        args.unshift("--repo", orch().cwd);
      message(await cli("burst", ...args));
    }
    if (box.kind === "Config") {
      const glob = value.startsWith("--global "),
        raw = glob ? value.slice(9).trimStart() : value;
      const m = /^(\S+)(?:\s+([\s\S]+))?$/.exec(raw)!;
      const key = glob ? m[1].replace(/^burst\./, "") : m[1];
      message(await cli("config", m[2] ? "set" : "unset", key, ...(m[2] ? [m[2]] : []), ...(glob ? ["--global"] : [])));
    }
    await refresh();
  }
  function copyRef() {
    const r = current(),
      id = ["block", "rec", "ask", "done"].includes(r?.kind) ? r.obj.id : page === "PR" ? modal?.url : r?.obj.url;
    if (!id) return;
    spawnSync("pbcopy", { input: id });
    output.write("\x1b]52;c;" + Buffer.from(id).toString("base64") + "\x07");
    message("Copied " + id);
  }
  async function keypress(text: string, key: Key) {
    if (closed) return;
    if (key.ctrl && key.name === "c") {
      finish();
      return;
    }
    if (prompt) {
      if (key.name === "escape") prompt = null;
      else if (key.name === "return") await submit();
      else if (key.name === "backspace") prompt.value = Array.from(prompt.value).slice(0, -1).join("");
      else if (key.ctrl && key.name === "u") prompt.value = "";
      else if (!key.ctrl && !key.meta && text && !text.startsWith("\x1b")) prompt.value += text;
      draw();
      return;
    }
    if (text === "q") {
      if (Date.now() - quitAt < 3000) finish();
      else {
        quitAt = Date.now();
        message("Press q again to close the Board");
      }
      return;
    }
    if (
      key.name === "up" ||
      key.name === "down" ||
      key.name === "pageup" ||
      key.name === "pagedown" ||
      key.name === "tab" ||
      key.name === "home" ||
      key.name === "end"
    ) {
      const step = key.name.startsWith("page") ? Math.max(4, (output.rows || 24) - 8) : 1;
      select(
        key.name === "home"
          ? 0
          : key.name === "end"
            ? entries.length - 1
            : selection + (["up", "pageup"].includes(key.name) || key.shift ? -step : step),
      );
      return;
    }
    if (key.name === "escape") {
      const last = stack.pop();
      page = last?.page || "Inbox";
      modal = last?.modal || null;
      selection = last?.selection || 0;
      selectedKey = last?.key || "";
      draw();
      return;
    }
    if (text === "r") {
      await refresh();
      return;
    }
        if (!d) return;
    const r = current(),
      b = block(),
      p = pr();
    if (text === "1" || text === "2" || text === "3") {
      switchPage(text === "1" ? "Inbox" : text === "2" ? "Status" : "Checkouts");
      return;
    }
    if (key.name === "return") {
      if (page === "Checkouts" && r?.kind === "checkout") {
        switchPage("Checkout actions", { path: r.obj.checkout.path });
      } else if (page === "Checkout actions" && r?.kind === "checkout-action" && modal) {
        const action = r.obj.action as CheckoutAction;
        prompt = {
          kind: action.needsName ? "New checkout name" : action.label + " " + modal.path + "? [y/N]",
          value: "",
          checkout: { action, path: modal.path },
        };
        draw();
      } else if (r?.kind === "fold") {
        if (r.obj.open) unfolded.delete(r.obj.parentKey);
        else unfolded.add(r.obj.parentKey);
        draw();
      } else if (r?.kind === "parent") switchPage("Parent", r.obj);
      else if (r?.kind === "pr") await showPr(r.obj);
      else if (b) jump(d.sid, b);
      return;
    }
    if (text === "j" && b) jump(d.sid, b);
    if (text === "m" && p) rex("open", p.url);
    if (text === "y") copyRef();
    if (text === "v") {
      if (page === "PR") {
        if (p?.rec) rex("open", p.rec.url);
      } else {
        preview = !preview;
        const target = b?.id;
        switchPage("Status");
        if (target) select(entries.findIndex((x) => x.key === target));
      }
    }
    if (text === "a") {
      old = !old;
      draw();
    }
    if (text === "e" && r?.kind === "ask") prompt = { kind: "Reply", value: "", block: r.obj };
    if (text === "k") prompt = { kind: "Kick off", value: "" };
    if (text === "b") {
      if (page === "PR") {
        for (const path of designFiles) rex("open", path);
      } else prompt = { kind: "Burst", value: "" };
    }
    if (text === "c" || (page === "Settings" && text === "g")) {
      const name = page === "Settings" ? r?.key : "";
      if (text === "g" && !name?.startsWith("burst.")) throw Error("This setting belongs to the effort");
      prompt = { kind: "Config", value: (text === "g" ? "--global " : "") + (name ? name + " " : "") };
    }
    if (text === "S") switchPage("Settings");
    if (page === "Settings" && text === "p") {
      onlyProblems = !onlyProblems;
      select(0);
    }
    if (text === "d" && ["ask", "done"].includes(r?.kind)) {
      const value = r.obj.signal?.at || (r.kind === "ask" ? r.obj.question : r.obj.done);
      updateState(cfg, (st) => {
        st[r.kind === "ask" ? "answered" : "done_seen"][r.obj.id] = value;
      });
      await refresh(false);
    }
    if (text === "x" && b) {
      if (b.state === "working" || ["cockpit", "orchestrator"].includes(b.role))
        throw Error("Cannot retire " + b.name + " (" + b.role + ", " + b.state + ")");
      if (retiring === b.id && Date.now() - retireAt < 5000) {
        retiring = "";
        message(await cli("retire", b.id, "--yes"));
        await refresh();
      } else {
        retiring = b.id;
        retireAt = Date.now();
        message("Press x again to archive and close " + b.name);
      }
    }
    if (text === "s") {
      message(await cli("detach"));
      await refresh(false);
    }
    if (text === "Q") {
      if (!d.recorder) throw Error("No recorder configured for this effort");
      historyRows = history(d.recorder, d.recorders, (id) => rex("capture", "-b", id, "--unwrap"), d.prs, recorderLog(cfg));
      switchPage("Recorders");
    }
    if (page === "Recorders" && text === "A") {
      await cli("config", "set", "recorder.auto", String(!d.recorder.auto));
      await refresh();
    }
    if (page === "Recorders" && text === "o") {
      const url = r?.obj.url;
      if (url && /^https?:\/\//.test(url)) rex("open", url);
    }
    if (text === "R" && p) {
      if (!d.recorder) throw Error("No recorder configured for this effort");
      const named = d.recorders.find((b: Bag) => b.id === selectedRecorder);
      message(
        requestRecording(cfg, d, p, {
          recorder: named && idle([named]).length ? named.id : undefined,
          direct: d.recorder.setup === "self",
        }),
      );
      await refresh();
    }
    draw();
  }
  let keys = Promise.resolve();
  const keyHandler = (s: string, k: Key) => {
    keys = keys.then(() => keypress(s, k)).catch((e) => message(e instanceof Error ? e.message : e));
  };
  const stop = () => finish();
  const stopChildren = () => {
    watch?.kill();
  };
  const unlock = () => {
    lease?.();
    lease = null;
  };
  const keyboard = new PassThrough();
  const decoder = new StringDecoder("utf8");
  let carry = "",
    partial: NodeJS.Timeout | undefined;
  function handleMouse(button: number, y: number) {
    if (button === 64 || button === 65) {
      select(selection + (button === 64 ? -3 : 3));
      return;
    }
    const i = y - 5; // header, shortcuts, portfolio and separator precede the table
    if (i < 0 || i >= visibleCount || prompt) return;
    select(firstVisible + i);
    if ((button & 3) === 2) copyRef();
  }
  function terminalData(chunk: Buffer | string) {
    clearTimeout(partial);
    carry += typeof chunk === "string" ? chunk : decoder.write(chunk);
    const mouse = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
    let last = 0;
    for (const m of carry.matchAll(mouse)) {
      if (m.index > last) keyboard.write(carry.slice(last, m.index));
      if (m[4] === "M") handleMouse(Number(m[1]), Number(m[3]));
      last = m.index + m[0].length;
    }
    carry = carry.slice(last);
    const prefix = carry.match(/\x1b(?:\[(?:<[\d;]*)?)?$/)?.[0] || "";
    if (carry.length > prefix.length) keyboard.write(carry.slice(0, carry.length - prefix.length));
    carry = prefix;
    if (carry)
      partial = setTimeout(() => {
        keyboard.write(carry);
        carry = "";
      }, 35);
  }
  const before = input.isRaw;
  try {
    emitKeypressEvents(keyboard);
    keyboard.on("keypress", keyHandler);
    input.setRawMode(true);
    input.on("data", terminalData);
    input.resume();
    input.once("end", stop);
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    output.on("resize", draw);
    output.write("\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h");
    draw();
    screenTimer = setInterval(() => void previewTick(), 2000);
    portfolioTimer = setInterval(() => void portfolioTick(), 120000);
    service?.start();
    void portfolioTick();
    void refresh();
    refreshTimer = setInterval(() => void refresh(), Math.max(1, cfg.interval) * 1000);
    await done;
  } finally {
    closed = true;
    startup.abort();
    service?.stop();
    clearInterval(screenTimer);
    clearInterval(portfolioTimer);
    clearTimeout(partial);
    clearInterval(refreshTimer);
    clearTimeout(reconnect);
    clearTimeout(debounced);
    stopChildren();
    keyboard.off("keypress", keyHandler);
    keyboard.destroy();
    input.off("data", terminalData);
    input.off("end", stop);
    input.setRawMode(!!before);
    input.pause();
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    output.off("resize", draw);
    output.write("\x1b[0m\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l");
    await busy;
    unlock();
  }
}
