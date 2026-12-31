/**
 * The one table of the settings Effort reads: which keys exist, what type and range each value takes, which keys the
 * engine owns, and which are global only. Every writer (the CLI's `config`, the desktop and browser Settings, the
 * Agents editor, project setup) refuses a value this table refuses, and `settings` and `doctor` report a stored
 * value it refuses. A rule about a value's content (a name, a prompt file, a folder) builds on the type checked here.
 */

/** "" when the value is valid, otherwise what is expected. */
type Check = (value: unknown) => string;
type Common = {
  /** The engine writes this key; `config` refuses it with this reason. */
  managed?: string;
  /** Kept only in ~/.rex-effort/burst.json. */
  globalOnly?: boolean;
  /** An old name still read on load: what it is now called. */
  renamed?: string;
};
type Leaf = Common & { kind: "leaf"; check: Check };
/** Any depth of objects whose leaves pass `check` (wording, harness dialogs). */
type Tree = Common & { kind: "tree"; check: Check };
type Branch = Common & { kind: "branch"; fields: Record<string, Node>; each?: Node; nullable?: boolean };
type Node = Leaf | Tree | Branch;

const leaf = (check: Check, extra: Common = {}): Leaf => ({ kind: "leaf", check, ...extra });
const tree = (check: Check, extra: Common = {}): Tree => ({ kind: "tree", check, ...extra });
const branch = (fields: Record<string, Node>, each?: Node, extra: Common & { nullable?: boolean } = {}): Branch =>
  ({ kind: "branch", fields, ...(each && { each }), ...extra });

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text: Check = v => typeof v === "string" ? "" : "expected text";
const flag: Check = v => typeof v === "boolean" ? "" : "expected true or false";
const texts: Check = v => Array.isArray(v) && v.every(s => typeof s === "string") ? "" : "expected a list of text";
const scalar: Check = v => ["string", "boolean", "number"].includes(typeof v) ? "" : "expected text, a number or true/false";
const nullable = (check: Check): Check => v => v === null ? "" : check(v);
const either = (a: Check, b: Check, expected: string): Check => v => !a(v) || !b(v) ? "" : expected;
const whole = (min: number, max: number): Check => v => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max
  ? "" : `expected a whole number from ${min} to ${max}`;
const oneOf = (values: readonly string[], noun: string): Check => v => values.includes(v as string)
  ? "" : `no ${noun} '${typeof v === "string" ? v : JSON.stringify(v)}'; ${noun}s: ${values.join(", ")}`;
const pattern: Check = v => {
  if (typeof v !== "string") return "expected a regular expression";
  try { new RegExp(v); return ""; } catch (e) { return "not a valid regular expression: " + (e as Error).message; }
};
/** A list of objects with exactly these fields, all required unless named in `optional`. */
const records = (fields: Record<string, Check>, optional: string[] = []): Check => v => {
  if (!Array.isArray(v)) return `expected a list of {${Object.keys(fields).join(", ")}}`;
  for (const [i, item] of v.entries()) {
    if (!object(item)) return `item ${i + 1}: expected {${Object.keys(fields).join(", ")}}`;
    for (const k of Object.keys(item)) if (!Object.hasOwn(fields, k)) return `item ${i + 1}: no field ${k}`;
    for (const [k, check] of Object.entries(fields)) {
      if (!Object.hasOwn(item, k)) { if (optional.includes(k)) continue; return `item ${i + 1}: ${k} is missing`; }
      const problem = check(item[k]);
      if (problem) return `item ${i + 1}: ${k}: ${problem}`;
    }
  }
  return "";
};

export const HARNESS_KINDS = ["claude", "codex", "opencode"] as const;
export const CHECKOUT_MODES = ["automatic", "ask", "manual"] as const;
export const CHECKOUT_CAP_RULE = "expected a whole number 0 or more, 0 for no cap";
export const validCheckoutCap = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const BLOCK_ROLES = ["agent", "service", "recorder", "shell", "orchestrator"];
/** The typed fields of a burst profile. Any other field is a harness flag of your own (`"chrome": true`). */
export const PROFILE_FIELDS: Record<string, Check> = {
  agent: text, model: text, effort: text, until: text, place: oneOf(["worktree", "dir"], "place"), dir: text,
  shared: flag, skills: texts, prompt: text, proof: flag, plugin: text, tools: text, readonly: flag,
};
const checkoutPaths: Check = either(text, texts, "expected a list of checkout paths");

const burst = branch({
  agents: branch({}, branch({
    cmd: leaf(text),
    kind: leaf(oneOf(HARNESS_KINDS, "kind")),
    dialogs: tree(text),
    thread: tree(scalar),
  }, leaf(text))),
  profiles: branch({}, branch(Object.fromEntries(Object.entries(PROFILE_FIELDS).map(([k, check]) => [k, leaf(check)])),
    leaf(either(text, flag, "expected text or true/false")))),
  default: leaf(text),
  finish: branch({}, leaf(text)),
  checks: branch({}, leaf(texts)),
  check_commands: branch({}, leaf(text)),
  nudges: tree(text),
  texts: tree(text),
  conventions: leaf(text),
  worktrees: leaf(text),
  fork_checkpoint_seconds: leaf(whole(0, 3600)),
  checkout_policy: branch({
    mode: leaf(oneOf(CHECKOUT_MODES, "mode")),
    max_checkouts: leaf(v => validCheckoutCap(v) ? "" : CHECKOUT_CAP_RULE),
    protected: leaf(checkoutPaths),
    pinned: leaf(checkoutPaths),
  }),
  standing: branch({ session: leaf(text), dir: leaf(text) }),
  collapse_in_rex: leaf(flag),
  skill_paths: leaf(texts),
  model_favorites: leaf(texts),
  dictation_model: leaf(text),
  bridgeNames: leaf(texts, { globalOnly: true }),
  hosts: branch({}, leaf(text), { globalOnly: true }),
});

const engineOwned = (what: string): Common => ({ managed: what });
const effort = branch({
  session: leaf(text, engineOwned("the Rex session is the effort's identity: start a new effort with rex-effort new")),
  session_id: leaf(v => typeof v === "string" && v.startsWith("session:") ? "" : "expected a Rex session id",
    engineOwned("the engine records the Rex session's id and follows it through renames")),
  name: leaf(text, engineOwned("the effort's name is its file name")),
  state: leaf(text, engineOwned("the state file is the engine's")),
  archive: leaf(text, engineOwned("the archive folder is the engine's")),
  project: leaf(nullable(v => object(v) ? "" : "expected {host, root}"), engineOwned("the project is set when the effort is made or assigned to one; change project settings with project-config")),
  project_lead: leaf(nullable(text), engineOwned("the engine records a dedicated lead")),
  project_lead_generation: leaf(nullable(whole(0, Number.MAX_SAFE_INTEGER)), engineOwned("the engine records a dedicated lead")),
  own_checkout: leaf(nullable(v => object(v) ? "" : "expected an object"), engineOwned("the engine records the orchestrator's checkout")),
  _project_assignment: leaf(v => object(v) ? "" : "expected an object", engineOwned("the engine records which request assigned the project")),
  _provisioning: leaf(v => object(v) ? "" : "expected an object", engineOwned("the engine records how the effort was made")),
  orchestrators: leaf(texts, { renamed: "orchestrator" }),
  pr_cache_seconds: leaf(whole(0, 86400), { renamed: "pr_poll_seconds" }),
  ticket: leaf(pattern),
  since_days: leaf(whole(1, 3650)),
  repos: leaf(texts),
  orchestrator: leaf(nullable(text)),
  ask_marker: leaf(text),
  kickoff: leaf(text),
  interval: leaf(whole(1, 86400)),
  folders: leaf(records({ name: text, match: pattern })),
  tickets: leaf(texts),
  tickets_dir: leaf(nullable(text)),
  recorder: branch({
    match: leaf(pattern), repos: leaf(texts), auto: leaf(flag), setup: leaf(oneOf(["self", "orchestrator"], "setup")),
    request: leaf(text), done: leaf(text), blocked: leaf(text), proof_marker: leaf(text),
  }, undefined, { nullable: true }),
  theme: leaf(text),
  auto_detach: leaf(flag),
  agent_cmd: leaf(nullable(text)),
  burst,
  done_marker: leaf(text),
  notify_orchestrator: leaf(flag),
  nudge_max: leaf(whole(0, 1000)),
  proof_marker: leaf(text),
  roles: leaf(records({ match: pattern, role: oneOf(BLOCK_ROLES, "role") })),
  role_folders: branch({}, leaf(text)),
  merge_ready: leaf(texts),
  typing_marker: leaf(pattern),
  screen_chrome: leaf(texts),
  nudge_after: leaf(whole(1, 604800)),
  pr_poll_seconds: leaf(whole(0, 86400)),
  board_window: leaf(flag),
  dictation_vocabulary: leaf(texts),
  port_range: leaf(v => Array.isArray(v) && v.length === 2 && v.every(p => Number.isSafeInteger(p) && p >= 1 && p <= 65535) && v[0] <= v[1]
    ? "" : "expected [first, last]: two ports from 1 to 65535, first no higher than last"),
});

/** Which file a key is written in: an effort's file (keys as `config` takes them) or ~/.rex-effort/burst.json. */
export type SettingsFile = "effort" | "global";
const root = (file: SettingsFile) => file === "effort" ? effort : burst;

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min(row[j]! + 1, row[j - 1]! + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = row[j]!;
      row[j] = next;
    }
  }
  return row[b.length]!;
}

/** "; did you mean X, Y or Z?" for a key that is close to a sibling's name (or, at an effort's top, a burst key). */
function suggestion(name: string, prefix: string, siblings: Record<string, Node>, file: SettingsFile, top: boolean) {
  const shared = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  const candidates = Object.entries(siblings).filter(([, n]) => !n.managed && !n.renamed).map(([k]) => [k, prefix + k]);
  if (top && file === "effort") candidates.push(...Object.keys(burst.fields).map(k => [k, "burst." + k]));
  const close = candidates
    .map(([k, full]) => ({ full: full!, d: distance(name.toLowerCase(), k!.toLowerCase()), p: shared(name.toLowerCase(), k!.toLowerCase()) }))
    .filter(c => c.d <= Math.max(1, Math.floor(name.length / 3)) || c.p >= Math.min(4, name.length))
    .sort((a, b) => a.d - b.d || b.p - a.p)
    .slice(0, 3)
    .map(c => c.full);
  return close.length ? `; did you mean ${close.length > 1 ? close.slice(0, -1).join(", ") + " or " + close.at(-1) : close[0]}?` : "";
}

type Found = { node: Node; problem?: undefined } | { node?: undefined; problem: string };
/** The rule for one key, or why there is none. */
function lookup(file: SettingsFile, keys: string[]): Found {
  let node: Node = root(file);
  for (const [i, k] of keys.entries()) {
    // A key under a global-only setting is global only too (burst.hosts.studio, not only burst.hosts).
    if (node.globalOnly && file === "effort") return { problem: `${keys.slice(0, i).join(".")}: a global setting: set it with --global` };
    if (node.kind === "tree") return { node };
    if (node.kind === "leaf") return { problem: `${keys.slice(0, i).join(".")} is not an object` };
    const next: Node | undefined = Object.hasOwn(node.fields, k) ? node.fields[k] : node.each;
    if (!next) {
      const prefix = keys.slice(0, i).join(".");
      return { problem: `no setting named ${keys.join(".")}${suggestion(k, prefix ? prefix + "." : "", node.fields, file, i === 0)}` };
    }
    node = next;
  }
  return { node };
}

function check(node: Node, value: unknown, path: string, file: SettingsFile, out: Record<string, string>) {
  if (node.globalOnly && file === "effort") {
    out[path] = "a global setting: set it with --global";
    return;
  }
  if (node.kind === "leaf") {
    const problem = node.check(value);
    if (problem) out[path] = problem;
  } else if (node.kind === "tree") {
    if (object(value)) for (const [k, v] of Object.entries(value)) check(node, v, path + "." + k, file, out);
    else {
      const problem = node.check(value);
      if (problem) out[path] = problem;
    }
  } else if (value === null && node.nullable) return;
  else if (!object(value)) out[path] = "expected an object";
  else for (const [k, v] of Object.entries(value)) {
    const child = Object.hasOwn(node.fields, k) ? node.fields[k] : node.each;
    const at = path ? path + "." + k : k;
    if (!child) out[at] = "not a setting" + suggestion(k, path ? path + "." : "", node.fields, file, !path);
    else check(child, v, at, file, out);
  }
}

/**
 * What is wrong with writing `value` at `key` (dotted, as `config` takes it), or "" when it may be written: an
 * unknown key (with the names it is close to), a key the engine owns, an old name, a global-only key in an effort,
 * or a value of the wrong type or range.
 */
export function settingProblem(file: SettingsFile, key: string, value: unknown): string {
  const keys = key.split(".");
  const found = lookup(file, keys);
  if (!found.node) return found.problem;
  if (found.node.managed) return `${key} is managed by Effort: ${found.node.managed}`;
  if (found.node.globalOnly && file === "effort") return `${key}: a global setting: set it with --global`;
  if (found.node.renamed) return `${key} is now called ${found.node.renamed}`;
  const out: Record<string, string> = {};
  check(found.node, value, key, file, out);
  const [at, problem] = Object.entries(out)[0] ?? [];
  return problem ? `${at}: ${problem} (got ${JSON.stringify(value)})` : "";
}

/** Why `key` may not be removed with `config unset`, or "". An unknown key may be: that is how a stray one goes. */
export function unsetProblem(file: SettingsFile, key: string): string {
  const found = lookup(file, key.split("."));
  return found.node?.managed ? `${key} is managed by Effort: ${found.node.managed}` : "";
}

/**
 * Every problem in a stored settings file (an effort's, or the global burst.json), by dotted key. The engine's own
 * keys are not judged: only the engine writes them. Keys starting with `_` other than those are a loader's, skipped.
 */
export function storedProblems(file: SettingsFile, data: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!object(data)) return { "": "expected a settings object" };
  const top = root(file) as Branch;
  for (const [k, v] of Object.entries(data)) {
    const node = Object.hasOwn(top.fields, k) ? top.fields[k] : undefined;
    if (node?.managed || node?.renamed || (k.startsWith("_") && !node)) continue;
    if (!node) out[k] = "not a setting" + suggestion(k, "", top.fields, file, true);
    else check(node, v, k, file, out);
  }
  return out;
}

/** A value for `key` from text as a command line or a Settings field gives it: JSON when that is valid for the
 * key, else the text itself when the key takes text ("007" stays text for a model, `true` for a kickoff). With
 * `literal` (a Settings field's own text), text the key takes is kept as typed, quotes and all. */
export function decodeSetting(file: SettingsFile, key: string, input: string, literal = false): { value: unknown; problem: string } {
  if (literal && !settingProblem(file, key, input)) return { value: input, problem: "" };
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { return { value: input, problem: settingProblem(file, key, input) }; }
  const problem = settingProblem(file, key, parsed);
  if (!problem || typeof parsed === "string") return { value: parsed, problem };
  return settingProblem(file, key, input) ? { value: parsed, problem } : { value: input, problem: "" };
}
