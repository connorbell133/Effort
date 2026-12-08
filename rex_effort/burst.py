"""Burst: who (a profile: harness, model, prompt, skills, finish mode) x where (a place) x what (a task).

Settings live in ~/.rex-effort (REX_EFFORT_HOME): burst.json (only what you changed; it starts empty),
prompts/, skills/, efforts/. An effort's config overrides burst.json under "burst".
  agents    harness name -> {"cmd", option fragments "model", "effort", "plugin", "skills", "tools" with a
            {placeholder} (any other key is your own flag: added when the profile sets that key, {key} replaced;
            set a fragment to "" to switch it off), "prompt": how the first message is passed (default "{prompt}"),
            "dialogs": {screen text: key} answered once while the harness starts,
            "kind": which agent CLI it is, one of KINDS (its spawn record and block JSON say so; none: guessed later),
            "models": a regex of its kind's model names, "default_model": what it runs instead of a profile model of
            another kind (one that matches another kind's "models" and not its own; none: the CLI's own default),
            "thread" + "resume" (Codex): thread/start settings and the line that resumes it ({thread}); the burst
            starts its thread in the harness's app-server daemon with these, the model and effort, and runs the
            resume line, so the block is a client of the daemon (codexserver; the daemon down: "cmd" as before)}
            A harness with a "skills" fragment loads the profile's skills natively (a folder of links made per
            burst); any other harness gets them as a list of name, description and path in its first message.
  finish    finish mode name -> the brief's finish paragraph ({report}, {done}); profiles pick one with "until"
  checks    finish mode name -> what the Board verifies before it believes the block is finished: report (file
            written), pr (it owns a PR), green (the PR's checks pass), proof (current proof comment). A mode
            without checks is finished when the block says DONE.
  check_commands  your own checks: name -> shell command, met when it exits 0. Run in the block's directory with
            REX_EFFORT_BLOCK, REX_EFFORT_DIR, REX_EFFORT_REPORT, REX_EFFORT_PR (number or empty). Name one in a
            finish mode's checks, or in an effort's merge_ready (there it runs in the PR's worktree).
  texts     every sentence rex-effort itself writes to an agent: the nudge wrapper, what is left for each check,
            the first message's sentences, the shared-checkout and holds lines
  worktrees where --repo makes <repo>-<name>; standing: the session (and its start folder) bursts land in outside
            an effort's session
  nudges    check name -> what the Board tells an idle burst whose check is unmet ({report}, {done}, {name}, {n})
  conventions  the file (a bare name is in prompts/) appended to every brief: {name}, {session}, {ask}, {finish}
  skill_paths  folders searched for a skill named without a path, after ~/.rex-effort/skills
  profiles  name -> {"agent", "model", "effort", "tools", "until", "place": "worktree"|"dir", "shared",
            "dir": the folder it runs in when the burst names none (made if missing),
            "prompt": markdown file (a bare name is in ~/.rex-effort/prompts, else the starter's) that opens the
            first message; {request}, {done}, {blocked} are the effort's recorder markers,
            "skills": [name | path | ./path in the checkout], each a folder with a SKILL.md,
            "plugin": a Claude Code plugin folder, for harnesses with a "plugin" fragment only,
            "proof": true adds the proof check and makes proof a merge gate}
"""
import copy
import json
import os
import re
import shlex
import shutil
import tempfile

HOME = os.path.expanduser(os.environ.get("REX_EFFORT_HOME") or "~/.rex-effort")
GLOBAL = os.path.join(HOME, "burst.json")
STARTER_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "starter")
PROMPTS = os.path.join(STARTER_DIR, "prompts")
OPTIONS = ("model", "effort", "plugin", "skills", "tools")  # in command-line order
KINDS = ("claude", "codex", "opencode")  # a harness's "kind": the agent CLI it runs
NOT_FLAGS = ("cmd", "prompt", "dialogs", "kind", "models", "default_model", "thread", "resume")
# The built-in defaults are data, not code: starter/burst.json, beside the starter prompts. They sit underneath the
# user's burst.json and are never copied into it.
with open(os.path.join(STARTER_DIR, "burst.json")) as _f:
    STARTER = json.load(_f)


def fill(text, **values):
    """text with each {key} replaced; other braces are left alone, so a user's text can hold any."""
    for k, v in values.items():
        text = text.replace("{" + k + "}", str(v))
    return text


def merge(a, b):
    """b over a, dicts merged key by key."""
    out = copy.deepcopy(a)
    for k, v in b.items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else copy.deepcopy(v)
    return out


def load(cfg, path=None):
    """Built-in starter, then the global file, then the effort's "burst" overrides. The global file holds only what
    the user changed (it starts empty, and prompts fall back to the starter's files), so a better built-in default
    is never hidden by a stale copy. "_home" is the settings folder that prompts and skills are looked up in."""
    path = path or GLOBAL
    home = os.path.dirname(path)
    if not os.path.exists(path):  # atomically: portfolio loads it from several threads, which must never read it empty
        os.makedirs(home, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=home, suffix=".tmp")
        with os.fdopen(fd, "w") as f:
            f.write("{}\n")
        try:
            os.link(tmp, path)  # never replaces one another process made meanwhile
        except FileExistsError:
            pass
        os.remove(tmp)
    with open(path) as f:
        return {**merge(merge(STARTER, json.load(f)), cfg.get("burst") or {}), "_home": home}


def resolve(conf, profile=None, skills=None, **flags):
    """One burst's settings: the named (or default) profile with the flags that were given on top; skills add to
    the profile's."""
    name = profile or conf.get("default")
    if name and name not in conf["profiles"]:
        raise SystemExit(f"no profile {name!r}; profiles: {', '.join(conf['profiles'])}")
    p = {"until": "report", "place": "worktree", **(conf["profiles"][name] if name else {}), "profile": name or ""}
    p.update({k: v for k, v in flags.items() if v not in (None, False)})
    p["skills"] = list(p.get("skills") or []) + list(skills or [])
    if p["until"] not in conf["finish"]:
        raise SystemExit(f"no finish mode {p['until']!r}; finish modes: {', '.join(conf['finish'])}")
    return p


def plugin_dir(conf, p):
    """The profile's Claude Code plugin folder, or None. A bare name is in <home>/plugins."""
    if not p.get("plugin"):
        return None
    path = os.path.expanduser(p["plugin"])
    path = path if os.path.isdir(path) else os.path.join(conf["_home"], "plugins", p["plugin"])
    if not os.path.isdir(path):
        raise SystemExit(f"plugin {p['plugin']!r}: no folder {path}")
    return os.path.realpath(path)


def skills(conf, p, checkout=None):
    """The profile's skills as [(name, folder)]. A bare name is looked up in <home>/skills, then skill_paths;
    ./path is in the checkout."""
    out = []
    for s in p.get("skills") or []:
        if s.startswith("."):
            tried = [os.path.join(checkout or os.getcwd(), s)]
        elif s.startswith(("~", "/")):
            tried = [os.path.expanduser(s)]
        else:
            tried = [os.path.join(os.path.expanduser(d), s) for d in (os.path.join(conf["_home"], "skills"), *conf.get("skill_paths", []))]
        path = next((t for t in tried if os.path.isfile(os.path.join(t, "SKILL.md"))), None)
        if not path:
            raise SystemExit(f"skill {s!r}: no SKILL.md in {', '.join(tried)}")
        path = os.path.realpath(path)
        out.append((os.path.basename(path), path))
    return out


def bundle(found, dest):
    """A throwaway Claude Code plugin at dest that links the skills, for a harness that loads skills natively."""
    shutil.rmtree(dest, ignore_errors=True)
    os.makedirs(os.path.join(dest, ".claude-plugin"))
    os.makedirs(os.path.join(dest, "skills"))
    with open(os.path.join(dest, ".claude-plugin", "plugin.json"), "w") as f:
        json.dump({"name": "burst", "description": "skills for one rex-effort burst", "version": "0.1.0"}, f)
    for name, path in found:
        os.symlink(path, os.path.join(dest, "skills", name))
    return dest


def command(conf, p, first=None, fallback="claude", skills_dir=None):
    """The harness's argv for a profile, ending with the first message when given. An agent that is not a harness
    name is a raw command."""
    h = harness(conf, p, fallback)
    values = {**p, "plugin": plugin_dir(conf, p), "skills": skills_dir, "model": model(conf, p, fallback)[0]}
    argv = shlex.split(h["cmd"])
    for k in flags(h):
        if values.get(k) and h.get(k):  # a flag set to "" is switched off
            argv += [t.replace("{" + k + "}", str(values[k])) for t in shlex.split(h[k])]
    if first is not None:
        argv += [first if t == "{prompt}" else t for t in shlex.split(h.get("prompt", "{prompt}"))]
    return argv


def flags(h):
    """A harness's flag fragments in command-line order: the built-in OPTIONS, then its own (any other key but cmd,
    prompt, dialogs and kind). Each is added when the profile sets the key of the same name, {key} replaced by its value."""
    return [*OPTIONS, *(k for k in h if k not in OPTIONS and k not in NOT_FLAGS)]


def harness(conf, p, fallback="claude"):
    agent = p.get("agent") or fallback
    return conf["agents"].get(agent) or {"cmd": agent}


def kind(conf, p, fallback="claude"):
    """The profile's harness kind (claude, codex, opencode), or None: a raw command or a harness without one."""
    k = harness(conf, p, fallback).get("kind")
    return k if k in KINDS else None


def model(conf, p, fallback="claude"):
    """(the model to pass, what to say about it). The profile's model, unless it is another kind's (it matches another
    kind's "models" and not its harness's own): then the harness's "default_model", or none (the CLI's own default),
    and a sentence saying so. A Claude model in a burst with --agent codex fails every turn. A name no kind claims
    (a proxy's, a gateway's) is passed as it is."""
    h, m = harness(conf, p, fallback), p.get("model")
    other = {o["models"] for o in conf["agents"].values() if o.get("models") and o.get("kind") != h.get("kind")}
    if not m or (h.get("models") and re.match(h["models"], m)) or not any(re.match(r, m) for r in other):
        return m, ""
    agent = p.get("agent") or fallback
    return h.get("default_model"), (f"model {m} is not one harness {agent} runs: it runs "
                                     + (h["default_model"] if h.get("default_model") else "its own default model"))


def ignored(conf, p, fallback="claude"):
    """The profile's model, effort and tools that its harness has no flag for: set, but never passed (opencode's TUI
    takes neither --model nor an effort)."""
    h = harness(conf, p, fallback)
    return [k for k in ("model", "effort", "tools") if p.get(k) and not h.get(k)]


def prompt(conf, p, name, session, checkout, brief, report, fallback="claude", values=None):
    """The agent's first message: the profile's prompt, its skills (named when the harness loaded them, listed with
    their paths when it can't), where it is, and the brief to read. Plain text, so any harness can take it."""
    parts = []
    if p.get("prompt"):
        parts.append(fill(prompt_file(conf, p["prompt"]), **(values or {})))
    found, t = skills(conf, p, checkout), conf["texts"]
    if found and harness(conf, p, fallback).get("skills"):
        parts.append(fill(t["skills_loaded"], skills=", ".join(n for n, _ in found)))
    elif found:
        parts.append(fill(t["skills_listed"], skills="\n".join(f"- {n}: {_about(d)} ({d}/SKILL.md)" for n, d in found)))
    if parts:
        parts.append(fill(t["where"], name=name, session=session, checkout=checkout, report=report))
    return "\n\n".join(parts + [fill(t["read"], brief=brief)])


def _about(folder):
    with open(os.path.join(folder, "SKILL.md")) as f:
        m = re.search(r"^description:\s*(.+)$", f.read(), re.M)
    return m.group(1).strip()[:200] if m else "no description"


def _prompt_paths(conf, name):
    """Where a prompt is looked up, in order: a path, or a bare name in the user's prompts folder, then the starter's."""
    path = os.path.expanduser(name)
    return [path] if os.path.isabs(path) else ([os.path.join(conf["_home"], "prompts", name)] if conf else []) + [os.path.join(PROMPTS, name)]


def prompt_file(conf, name):
    """A prompt's text: a path, or a bare name in the user's prompts folder, else the starter's file of that name."""
    tried = _prompt_paths(conf, name)
    for path in tried:
        if os.path.isfile(path):
            with open(path) as f:
                return f.read().strip()
    raise SystemExit(f"prompt {name!r}: no file at {' or '.join(tried)}")


def _editable_prompt(conf, name):
    """`rex-effort prompt` reads and writes only a bare file name (in the prompts folders) or a path a profile already
    names, so the Mac app's bridge can't be used to read or write any other file."""
    bare = name and "/" not in name and not name.startswith((".", "-", "~"))  # ~user expands to a home folder
    if not bare and name not in {p.get("prompt") for p in conf.get("profiles", {}).values()}:
        raise SystemExit(f"prompt {name!r}: not a file name (ui.md) or the prompt of a profile; refused")


def prompt_info(conf, name):
    """`rex-effort prompt NAME --json` (PromptFile in the Mac app): the file a burst reads, its text, and whether it is
    the user's ("global") or the starter's ("built-in"). A missing file has text "" and the path it would be written to."""
    _editable_prompt(conf, name)
    tried = _prompt_paths(conf, name)
    path = next((t for t in tried if os.path.isfile(t)), None)
    builtin = os.path.join(PROMPTS, name) if os.path.isfile(os.path.join(PROMPTS, name)) and not os.path.isabs(os.path.expanduser(name)) else None
    return {"name": name, "path": path or tried[0], "text": prompt_file(conf, name) if path else "",
            "source": "built-in" if path and path == builtin else "global", "builtin": builtin is not None}


def write_prompt(conf, name, text=None):
    """Writes the user's copy of a prompt (a bare name goes in <home>/prompts, a path is written as it is); text None
    removes the user's copy of a bare name the starter also has, so the starter's is read again."""
    _editable_prompt(conf, name)
    path = _prompt_paths(conf, name)[0]
    if text is None:
        if not prompt_info(conf, name)["builtin"]:
            raise SystemExit(f"prompt {name!r}: no built-in to go back to; edit it instead")
        if os.path.isfile(path):
            os.remove(path)
        return f"{path}: removed, the built-in {name} is read again"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text.rstrip("\n") + "\n")
    return f"{path}: written"


def conventions(conf=None):
    """The conventions text appended to every brief."""
    return prompt_file(conf, (conf or STARTER)["conventions"])


CHECKS = ("report", "pr", "green", "proof")  # built in; any other check name is a check_commands entry


def flat(d, pre=""):
    """(dotted key, value) for every leaf of a nested dict; an empty dict is a leaf."""
    for k, v in d.items():
        if k.startswith("_"):
            continue
        if isinstance(v, dict) and v:
            yield from flat(v, f"{pre}{k}.")
        else:
            yield pre + k, v


def problems(conf):
    """{dotted key: what is wrong} for references that would stop a burst or never pass. A ./skill is not checked:
    it depends on the checkout."""
    out = {}
    if conf.get("default") and conf["default"] not in conf["profiles"]:
        out["default"] = "no such profile"
    for n, h in conf["agents"].items():
        if h.get("kind") and h["kind"] not in KINDS:
            out[f"agents.{n}.kind"] = f"no kind {h['kind']!r}; kinds: {', '.join(KINDS)}"
    for n in conf["profiles"]:
        try:
            p = resolve(conf, n)
        except SystemExit as e:
            out[f"profiles.{n}.until"] = str(e)
            continue
        for key, check in (("prompt", lambda: p.get("prompt") and prompt_file(conf, p["prompt"])), ("plugin", lambda: plugin_dir(conf, p)),
                           ("skills", lambda: skills(conf, {"skills": [s for s in p["skills"] if not s.startswith(".")]}))):
            try:
                check()
            except SystemExit as e:
                out[f"profiles.{n}.{key}"] = str(e)
        if model(conf, p)[1]:
            out[f"profiles.{n}.model"] = model(conf, p)[1]
        for k in ignored(conf, p):
            out[f"profiles.{n}.{k}"] = f"ignored: harness {p.get('agent') or 'claude'} has no {k} flag, so it runs on its own {k}"
        if p.get("proof") and not (p["skills"] or p.get("plugin")):
            out[f"profiles.{n}.proof"] = "proof is required but no skill says how: add your proof skill to skills"
    for mode, cs in conf.get("checks", {}).items():
        bad = [c for c in cs if c not in CHECKS and c not in conf.get("check_commands", {})]
        if bad:
            out[f"checks.{mode}"] = f"no check named {', '.join(bad)}: it never passes"
    try:
        conventions(conf)
    except SystemExit as e:
        out["conventions"] = str(e)
    return out


def area(key):
    """The Settings group a dotted burst key belongs to."""
    top, _, rest = key.partition(".")
    if top in ("profiles", "agents") and rest:
        return f"{'Profile' if top == 'profiles' else 'Harness'} {rest.split('.')[0]}"
    return {"finish": "Finishing", "checks": "Finishing", "check_commands": "Finishing", "nudges": "Finishing", "texts": "Wording"}.get(top, "Burst")


def settings(cfg, path=None):
    """Every burst setting as this effort resolves it: [{"area", "key", "value", "source", "problem"}]. source is
    "effort" (its burst override), "global" (burst.json) or "built-in"."""
    conf = load(cfg, path)
    with open(path or GLOBAL) as f:
        mine, glob = dict(flat(cfg.get("burst") or {})), dict(flat(json.load(f)))
    bad = problems(conf)
    rows = [{"area": area(k), "key": k, "value": v, "source": "effort" if k in mine else "global" if k in glob else "built-in",
             "problem": bad.pop(k, "")} for k, v in flat(conf)]
    rows += [{"area": area(k), "key": k, "value": "", "source": "", "problem": v} for k, v in bad.items()]
    order = {a: i for i, a in enumerate(dict.fromkeys(r["area"] for r in rows if r["area"].startswith("Profile")))}
    return sorted(rows, key=lambda r: (0, order[r["area"]]) if r["area"] in order else (1, r["area"]))


def checks(conf, p):
    """What the Board verifies before it believes this burst finished."""
    out = list(conf.get("checks", {}).get(p["until"], []))
    return out + ["proof"] if p.get("proof") and "proof" not in out else out


def finish(conf, p, report, done):
    return conf["finish"][p["until"]].replace("{report}", report).replace("{done}", done)


def next_name(st, taken=()):
    """BURST-n: n counts up in the effort's state and skips names that exist."""
    n = st.get("burst_n", 0) + 1
    while f"BURST-{n}" in taken:
        n += 1
    st["burst_n"] = n
    return f"BURST-{n}"



def profiles(cfg, path=None, fallback="claude"):
    """The profiles as this effort resolves them, for `rex-effort profiles --json` (Profile[] in the Mac app).
    source names the fields the effort or the global file set; the rest are built-in."""
    conf = load(cfg, path)
    with open(path or GLOBAL) as f:
        glob = json.load(f)
    mine = cfg.get("burst") or {}
    out = []
    for n in conf["profiles"]:
        raw = conf["profiles"][n]  # not resolve(): a bad finish mode is a settings problem, not a reason to fail the list
        p = {"until": "report", "place": "worktree", **raw, "skills": list(raw.get("skills") or [])}
        src = {k: "effort" if k in (mine.get("profiles") or {}).get(n, {}) else "global"
               for k in {**(glob.get("profiles") or {}).get(n, {}), **(mine.get("profiles") or {}).get(n, {})}}
        if "default" in mine or "default" in glob:
            src["default"] = "effort" if "default" in mine else "global"
        try:
            cmd = shlex.join(command(conf, p, fallback=fallback))
        except SystemExit as e:  # a missing plugin: settings --problems says so too
            cmd = str(e)
        warning = model(conf, p, fallback)[1]
        h = harness(conf, p, fallback)
        if p.get("model") and "{model}" not in (h.get("model") or "") and not (h.get("resume") and h.get("thread")):
            warning = f"{p.get('agent') or fallback} ignores {p['model']} because it does not take a profile model"
        out.append({"model_warning": warning, "name": n, "default": n == conf.get("default"), "agent": p.get("agent") or fallback, "kind": kind(conf, p, fallback), "command": cmd,
                    "model": p.get("model"), "effort": p.get("effort"), "until": p["until"], "place": p["place"],
                    "dir": p.get("dir"), "shared": bool(p.get("shared")), "skills": p["skills"], "prompt": p.get("prompt"),
                    "source": src})
    return out
