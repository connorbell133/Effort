"""Pure logic, no Rex: markers, shared checkouts, brief footer, burst profiles, once-only pushes, auto-detach decisions.
Run: uv run --with 'textual>=8,<9' python -m unittest discover tests"""
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

from rex_effort import burst, cli, codexserver, effort, gitinfo, recorder, rexapi, serve, tickets

# Machine-independent: never the real state dir, and not the Rex block these tests may run in.
effort.STATE_DIR = tempfile.mkdtemp()
for _k in ("REX_BLOCK", "REX_SESSION", "REX_EFFORT_BY"):
    os.environ.pop(_k, None)

CFG = {**effort.DEFAULTS, "session": "S", "name": "s", "orchestrator": "Orchestrator",
       "state": os.path.join(tempfile.mkdtemp(), "state.json")}


def block(name, role="agent", **kw):
    return {"id": f"block:{name}", "name": name, "role": role, "placed": False, "wlabel": None, "folder": "repo",
            "top": "/repo", "done": "", "ask": "", "signal": None, "screen_done": "", "screen_ask": "", "ports": [], "holds": [], **kw}


class Markers(unittest.TestCase):
    def test_last_occurrence_wins_and_needs_line_start(self):
        screen = "⏺ DONE: first\nsome text DONE: not at line start\n  ⎿  DONE: tool output\n• DONE: /tmp/r.md\n"
        self.assertEqual(rexapi.last_marked(screen, "DONE:"), "/tmp/r.md")
        self.assertEqual(rexapi.last_marked("nothing here", "DONE:"), "")
        self.assertEqual(rexapi.last_marked("- End with `DONE: <report>`", "DONE:"), "")

    def test_an_ask_is_open_only_while_nothing_came_after_it(self):
        ask = lambda screen: rexapi.open_ask(screen, CFG["ask_marker"], CFG["done_marker"], CFG["typing_marker"])
        top = "⏺ done with the layout\n  NEEDS YOU: Should I update worktrees/rex-effort-mac-app to 6e68d40 and restart\n"
        self.assertEqual(ask(top + "❯ No: the orchestrator owns that checkout\n⏺ Understood.\n❯ \n"), "")  # answered
        self.assertEqual(ask(top + "❯ No: the orchestrator owns it\n⏺ ok\n  DONE: /tmp/r/sample-layout.md\n❯\n"), "")
        self.assertEqual(ask(top + "\u2500" * 20 + "\n❯\xa0\n"), "Should I update worktrees/rex-effort-mac-app to 6e68d40 and restart")
        self.assertTrue(ask(top + "❯ Try \"fix lint errors\"\n"))  # the live prompt's suggestion is not a reply
        self.assertEqual(ask(top + "  DONE: /tmp/r.md\n"), "")  # ask then DONE: done only
        self.assertEqual(ask("nothing\n❯ \n"), "")


class Shared(unittest.TestCase):
    def test_sharers_are_agents_and_orchestrators_in_the_same_checkout(self):
        bl = [block("orch", "orchestrator"), block("a"), block("svc", "service"), block("b", top="/other"), block("c", top=None)]
        self.assertEqual([b["name"] for b in effort.sharers("/repo", bl)], ["orch", "a"])
        self.assertEqual([b["name"] for b in effort.sharers("/repo", bl, me="block:a")], ["orch"])
        self.assertEqual(effort.sharers(None, bl), [])  # not a git checkout: nobody shares it

    def test_annotate_marks_both_sides(self):
        bl = [block("a", cwd="/x"), block("b", cwd="/x"), block("c", cwd="/y")]
        with mock.patch.object(effort.gitinfo, "toplevel", lambda cwd: {"/x": "/repo", "/y": "/y"}[cwd]):
            effort.annotate(bl, effort.load_state({"state": "/nonexistent/state.json"}))
        self.assertEqual([b["shared"] for b in bl], [["b"], ["a"], []])


class Tickets(unittest.TestCase):
    def test_a_burst_name_is_not_a_ticket(self):
        pat = effort.DEFAULTS["ticket"]
        self.assertEqual(effort.gitinfo.ticket_ids(pat, "BURST-7 DEMO-12 fix burst-3 FEAT/BURST-7"), ["DEMO-12"])


class Roles(unittest.TestCase):
    def test_roles_and_folders_are_config(self):
        b = {"name": "db-seed", "wlabel": None, "app": "claude", "proc": "", "cwd": "/nowhere"}
        self.assertEqual(effort.role(CFG, b), "agent")
        cfg = {**CFG, "roles": [{"match": "^db-", "role": "service"}], "role_folders": {"service": "Infra"}}
        self.assertEqual((effort.role(cfg, b), effort.folder(cfg, b)), ("service", "Infra"))

    def test_one_orchestrator_and_the_old_list_still_loads(self):
        orch = {"name": "Orchestrator", "wlabel": "Orchestrator", "app": "claude", "proc": "", "cwd": "/nowhere"}
        self.assertEqual(effort.role(CFG, orch), "orchestrator")
        self.assertEqual(effort.role({**CFG, "orchestrator": None}, orch), "agent")
        pane = {**orch, "app": "", "proc": "zsh"}  # a shell beside it, named after the window
        self.assertEqual(effort.role(CFG, pane), "shell")
        self.assertEqual(effort.orchestrator([block("a"), block("O", "orchestrator")])["name"], "O")
        path = os.path.join(tempfile.mkdtemp(), "e.json")
        with open(path, "w") as f:
            f.write('{"session": "S", "orchestrators": ["Main", "Other"]}')
        cfg = effort.load(path)
        self.assertEqual(cfg["orchestrator"], "Main")
        self.assertNotIn("orchestrators", cfg)

    def test_an_effort_name_never_loads_a_directory_or_file_of_that_name(self):
        here, cdir = tempfile.mkdtemp(), tempfile.mkdtemp()
        os.makedirs(os.path.join(here, "mac-app"))  # case-insensitive on macOS: "Mac-app" exists as a directory
        open(os.path.join(here, "Notes"), "w").close()
        with open(os.path.join(cdir, "Mac-app.json"), "w") as f:
            f.write('{"session": "Mac app"}')
        with open(os.path.join(cdir, "Notes.json"), "w") as f:
            f.write('{"session": "Notes"}')
        cwd = os.getcwd()
        os.chdir(here)
        try:
            with mock.patch.object(effort, "CONFIG_DIR", cdir):
                self.assertEqual(effort.load("Mac-app")["session"], "Mac app")
                self.assertEqual(effort.load("Notes")["session"], "Notes")  # a file, but not spelled like a path
                self.assertEqual(effort.load(os.path.join(cdir, "Notes.json"))["session"], "Notes")
        finally:
            os.chdir(cwd)


class Burst(unittest.TestCase):
    def conf(self, **effort_cfg):
        return burst.load(effort_cfg, os.path.join(tempfile.mkdtemp(), "burst.json"))

    def test_effort_overrides_global_key_by_key(self):
        conf = self.conf(burst={"default": "ui", "profiles": {"backend": {"model": "m2"}, "mine": {"agent": "claude"}}})
        self.assertEqual(conf["default"], "ui")
        self.assertEqual(conf["profiles"]["backend"]["model"], "m2")
        self.assertEqual(conf["profiles"]["backend"]["until"], "green")  # the rest of the global profile stays
        self.assertIn("mine", conf["profiles"])
        self.assertEqual(burst.STARTER["profiles"]["backend"]["model"], "sonnet")  # the starter is not mutated

    def test_orchestrator_role_is_inherited_with_existing_text_overrides(self):
        with tempfile.TemporaryDirectory() as home:
            path = os.path.join(home, "burst.json")
            with open(path, "w") as f:
                json.dump({"texts": {"switch_orchestrator": "My switch context"}}, f)
            conf = burst.load({"burst": {"texts": {"new_orchestrator": "My new context"}}}, path)
            self.assertEqual(conf["texts"]["switch_orchestrator"], "My switch context")
            self.assertEqual(conf["texts"]["new_orchestrator"], "My new context")
            self.assertIn("rex-effort burst", conf["texts"]["orchestrator"])
            self.assertIn("recover or reassign", conf["texts"]["orchestrator"])
            with open(path) as f:
                self.assertNotIn("orchestrator", json.load(f)["texts"])

    def test_starter_stays_under_an_old_global_file(self):
        path = os.path.join(tempfile.mkdtemp(), "burst.json")
        with open(path, "w") as f:
            f.write('{"agents": {"claude": {"cmd": "claude"}}, "profiles": {"mine": {"until": "pr"}}}')
        conf = burst.load({}, path)
        self.assertEqual(conf["agents"]["claude"]["cmd"], "claude")  # the file wins where it says something
        self.assertEqual(conf["agents"]["claude"]["prompt"], "-- {prompt}")  # new built-in keys still arrive
        self.assertIn("standing", conf["finish"])
        self.assertEqual(set(conf["profiles"]), {"ui", "backend", "researcher", "recorder", "mine"})

    def test_resolve_default_profile_flags_and_errors(self):
        conf = self.conf()
        p = burst.resolve(conf, None, model=None, until="pr", shared=False)
        self.assertEqual((p["profile"], p["model"], p["until"], p["place"]), ("backend", "sonnet", "pr", "worktree"))
        self.assertEqual(burst.resolve(conf, "researcher")["place"], "dir")
        self.assertTrue(burst.resolve(conf, "researcher")["shared"])  # an absent --shared does not clear the profile's
        with self.assertRaises(SystemExit):
            burst.resolve(conf, "nope")
        with self.assertRaises(SystemExit):
            burst.resolve(conf, "ui", until="nope")

    def test_a_block_names_its_harness_from_rex_status(self):
        self.assertEqual([effort.harness_of({"app": a}) for a in ("claude-code", "codex", "opencode", "", None)],
                         ["claude", "codex", "opencode", None, None])

    def test_harness_kind(self):
        conf = self.conf()
        self.assertEqual({n: h.get("kind") for n, h in conf["agents"].items()},
                         {"claude": "claude", "claude-lean": "claude", "codex": "codex", "opencode": "opencode"})
        self.assertEqual(burst.kind(conf, burst.resolve(conf, "ui", agent="opencode")), "opencode")
        self.assertIsNone(burst.kind(conf, burst.resolve(conf, "ui", agent="aider --yes")))  # a raw command: guessed later
        conf["agents"]["mine"] = {"cmd": "mine", "kind": "gemini"}
        self.assertIsNone(burst.kind(conf, burst.resolve(conf, "ui", agent="mine")))
        self.assertIn("agents.mine.kind", burst.problems(conf))
        # kind is not a flag: it never reaches the command line
        self.assertEqual(burst.command(conf, burst.resolve(conf, "ui", agent="opencode", model="m", level=None), "go"),
                         ["opencode", "--auto", "--prompt", "go"])  # opencode's TUI has no --model / effort flag
        self.assertEqual(burst.command(conf, burst.resolve(conf, "ui", agent="codex", model="gpt-x"), "go"),
                         ["codex", "--dangerously-bypass-approvals-and-sandbox", "--model", "gpt-x", "-c", "model_reasoning_effort=high", "--", "go"])

    def test_block_json_harness_is_the_bursts_kind_first(self):
        b = {"id": "block:x", "name": "x", "role": "agent", "state": "working", "folder": "", "placed": True, "cwd": "/w",
             "now": "", "since": None, "app": "claude-code"}
        self.assertEqual(effort.block_json(b, lambda p: False, {})["harness"], "claude")  # no burst: Rex's status
        self.assertEqual(effort.block_json({**b, "spawn": {"kind": "opencode"}}, lambda p: False, {})["harness"], "opencode")
        self.assertEqual(effort.block_json({**b, "spawn": {"kind": None}}, lambda p: False, {})["harness"], "claude")

    def test_codex_harness_answers_its_trust_dialog(self):
        # Codex CLI's dialog, as it shows in a git folder it has not seen
        screens, sent = iter(["  Folder access\n  /w\n\n  Trust this folder? Codex can read, edit, and run files here, subject to your "
                              "permission settings.\n\n› 1. Trust and continue\n  2. Back to Agent Command Center\n\n  enter continue · esc back",
                              "›", "›", "›"]), []
        with mock.patch.object(rexapi, "call", lambda bid, m, **kw: {"pid": 1} if m == "process" else {"content": next(screens)}), \
                mock.patch.object(rexapi, "rex", lambda *a: sent.append(a)):
            self.assertTrue(effort.settle("b", burst.STARTER["agents"]["codex"]["dialogs"], sleep=lambda s: None))
        self.assertEqual(sent, [("send-key", "-b", "b", "enter")])

    def test_type_into_pauses_before_enter_only_for_codex(self):
        calls = []
        with mock.patch.object(rexapi, "rex", lambda *a: calls.append(a)), mock.patch.object(rexapi.time, "sleep", lambda s: calls.append(s)):
            rexapi.type_into("b", "hi", "codex")
            self.assertEqual(calls, [("send", "-b", "b", "hi"), 0.3, ("send-key", "-b", "b", "enter")])  # Codex: Enter after input is a newline
            calls.clear()
            rexapi.type_into("b", "hi", "claude-code")
            self.assertEqual(calls, [("send", "-b", "b", "hi"), 0, ("send-key", "-b", "b", "enter")])

    def test_a_model_of_another_kind_is_not_passed(self):
        conf = self.conf()
        p = burst.resolve(conf, "backend", agent="codex")  # the profile's model is Claude's
        self.assertEqual(burst.model(conf, p)[0], None)
        self.assertIn("sonnet", burst.model(conf, p)[1])
        argv = burst.command(conf, p)
        self.assertNotIn("--model", argv)  # Codex runs its own default rather than fail every turn
        self.assertNotIn("sonnet", argv)
        conf["agents"]["codex"]["default_model"] = "gpt-test-large"
        argv = burst.command(conf, p)
        self.assertEqual(argv[argv.index("--model") + 1], "gpt-test-large")
        self.assertIn("runs gpt-test-large", burst.model(conf, p)[1])
        mine = burst.resolve(conf, "backend", agent="codex", model="gpt-test-other")
        self.assertEqual(burst.model(conf, mine), ("gpt-test-other", ""))  # one it runs: passed, nothing said
        self.assertEqual(burst.model(conf, burst.resolve(conf, "backend")), ("sonnet", ""))
        conf["profiles"]["cx"] = {"agent": "codex", "model": "claude-opus-4-1"}
        self.assertIn("profiles.cx.model", burst.problems(conf))

    def test_profile_harness_edit_and_reset(self):
        with tempfile.TemporaryDirectory() as home:
            path = os.path.join(home, "burst.json")
            burst.load({}, path)
            key = "profiles.backend"
            effort.config_edit(path, key, '{"agent":"codex","until":"report"}')
            def profile(cfg):
                return next(p for p in burst.profiles(cfg, path) if p["name"] == "backend")
            self.assertIn("runs its own default model", profile({})["model_warning"])
            effort.config_edit(path, key, '{"model":"gpt-test"}', patch=True)
            self.assertIn("--model gpt-test", profile({})["command"])
            self.assertEqual(profile({})["until"], "report")
            local = {"burst": {"profiles": {"backend": {"model": ""}}}}
            self.assertNotIn("--model", profile(local)["command"])
            self.assertEqual(profile(local)["source"]["model"], "effort")
            effort.config_edit(path, key, '{"agent":"claude-lean","model":"sonnet"}', patch=True)
            self.assertEqual((profile({})["kind"], profile({})["model_warning"]), ("claude", ""))
            effort.config_edit(path, key + ".model", unset=True)
            self.assertEqual(profile({})["model"], burst.STARTER["profiles"]["backend"]["model"])
            with self.assertRaises(SystemExit):
                effort.config_edit(path, key, '[]', patch=True)
            self.assertEqual(profile({})["agent"], "claude-lean")

    def test_model_and_effort_a_harness_cannot_take_are_said(self):
        conf = self.conf()
        conf["profiles"]["oc"] = {"agent": "opencode", "model": "anthropic/x", "effort": "high"}
        self.assertEqual(burst.ignored(conf, burst.resolve(conf, "oc")), ["model", "effort"])
        self.assertEqual(burst.ignored(conf, burst.resolve(conf, "ui")), [])
        bad = burst.problems(conf)
        self.assertIn("opencode", bad["profiles.oc.model"])
        self.assertIn("profiles.oc.effort", bad)
        self.assertNotIn("profiles.ui.model", bad)

    def test_harness_custom_flags_and_switched_off_ones(self):
        conf = self.conf()
        conf["agents"]["claude"].update({"chrome": "--chrome", "mcp": "--mcp-config {mcp}", "effort": ""})
        p = {**burst.resolve(conf, "ui"), "chrome": True, "mcp": "a.json"}
        argv = burst.command(conf, p)
        self.assertIn("--chrome", argv)
        self.assertEqual(argv[argv.index("--mcp-config") + 1], "a.json")
        self.assertNotIn("--effort", argv)  # "" switches a built-in fragment off
        self.assertNotIn("--chrome", burst.command(conf, burst.resolve(conf, "ui")))  # the profile doesn't set it

    def test_command_and_prompt(self):
        conf = self.conf()
        home = conf["_home"]
        for d in ("skills/walk", "elsewhere/pr-proof"):
            os.makedirs(os.path.join(home, d))
            with open(os.path.join(home, d, "SKILL.md"), "w") as f:
                f.write(f"---\nname: x\ndescription: about {d}\n---\n")
        conf["skill_paths"] = [os.path.join(home, "elsewhere")]
        conf["profiles"]["ui"]["skills"] = ["pr-proof"]
        p = burst.resolve(conf, "ui", skills=["walk"])  # --skill adds to the profile's
        self.assertEqual(p["skills"], ["pr-proof", "walk"])
        found = burst.skills(conf, p)
        self.assertEqual([n for n, _ in found], ["pr-proof", "walk"])
        with self.assertRaises(SystemExit):
            burst.skills(conf, burst.resolve(conf, "ui", skills=["nope"]))
        sdir = burst.bundle(found, os.path.join(home, "bundle"))
        self.assertTrue(os.path.isfile(os.path.join(sdir, "skills", "walk", "SKILL.md")))
        argv = burst.command(conf, p, skills_dir=sdir)
        self.assertEqual(argv, ["claude", "--dangerously-skip-permissions", "--model", "opus", "--effort", "high", "--plugin-dir", sdir])
        first = burst.prompt(conf, p, "B", "S", "/w", "/b.md", "/r.md")
        self.assertTrue(first.startswith("You are a UI agent"))  # no prompt of the user's: the starter's
        self.assertIn("Skills loaded for this burst: pr-proof, walk.", first)
        self.assertIn("block B in the Rex session S, working in /w", first)
        self.assertTrue(first.endswith("Read /b.md and carry it out."))
        lean = burst.command(conf, burst.resolve(conf, "backend", agent="claude-lean", tools="Bash,Read"))
        self.assertIn('{"skipDangerousModePermissionPrompt":true,"permissions":{"defaultMode":"bypassPermissions"}}', lean)
        self.assertEqual(lean[-2:], ["--tools", "Bash,Read"])
        self.assertEqual(burst.command(conf, p, "hi there")[-2:], ["--", "hi there"])  # options end before the prompt
        raw = burst.resolve({**conf, "default": None}, None, agent="codex -m x")  # not a harness name: a raw command
        self.assertEqual(burst.command(conf, raw, "go"), ["codex", "-m", "x", "go"])
        self.assertEqual(burst.prompt(conf, raw, "B", "S", "/w", "/b.md", "/r.md"), "Read /b.md and carry it out.")
        # the same profile on a harness that can't load skills: they are listed with their paths
        conf["agents"]["codex"] = {"cmd": "codex"}
        listed = burst.prompt(conf, burst.resolve(conf, "ui", agent="codex"), "B", "S", "/w", "/b.md", "/r.md")
        self.assertTrue(listed.startswith("You are a UI agent"))
        self.assertIn(f"- pr-proof: about elsewhere/pr-proof ({os.path.realpath(home)}/elsewhere/pr-proof/SKILL.md)", listed)
        self.assertEqual(burst.command(conf, burst.resolve(conf, "ui", agent="codex"), "go", skills_dir=None), ["codex", "go"])

    def test_settings_sources_and_problems(self):
        path = os.path.join(tempfile.mkdtemp(), "burst.json")
        burst.load({}, path)
        with open(path) as f:
            self.assertEqual(f.read(), "{}\n")  # the global file starts empty: no copies of the starter to go stale
        effort.config_edit(path, "profiles.ui.model", "m-global")
        effort.config_edit(path, "checks.pr", '["pr", "lint"]')
        cfg = {"burst": {"profiles": {"ui": {"effort": "low", "skills": ["nowhere"]}}}}
        rows = {r["key"]: r for r in burst.settings(cfg, path)}
        self.assertEqual([rows[f"profiles.ui.{k}"]["source"] for k in ("effort", "model", "until")], ["effort", "global", "built-in"])
        self.assertIn("no SKILL.md", rows["profiles.ui.skills"]["problem"])
        self.assertIn("lint", rows["checks.pr"]["problem"])
        self.assertEqual(rows["profiles.backend.prompt"]["problem"], "")  # the starter prompt is the fallback
        self.assertEqual((rows["profiles.ui.model"]["area"], rows["checks.pr"]["area"], rows["texts.nudge"]["area"]), ("Profile ui", "Finishing", "Wording"))
        first = burst.prompt(burst.load({}, path), burst.resolve(burst.load({}, path), "recorder"), "r", "S", "/w", "/b", "/r",
                             values={"request": "REC #<pr>", "done": "OK", "blocked": "NO"})
        self.assertIn("`REC #<pr>`", first)  # the recorder prompt takes its markers from the effort's config
        self.assertIn("`OK #<pr> <url>`, or `NO #<pr> <why>`", first)

    def test_dictation_vocabulary_is_an_effort_setting(self):  # the Mac app's dictation reads it from `settings --json`
        d = tempfile.mkdtemp()
        path = os.path.join(d, "e.json")
        with open(path, "w") as f:
            json.dump({"session": "S"}, f)
        effort.config_edit(path, "dictation_vocabulary", '["kubectl", "DEMO-123"]')
        cfg = {**effort.DEFAULTS, **json.load(open(path)), "_path": path}
        with mock.patch.object(burst, "GLOBAL", os.path.join(d, "burst.json")):
            rows = {r["key"]: r for r in effort.settings(cfg)}
        self.assertEqual(effort.DEFAULTS["dictation_vocabulary"], [])
        self.assertEqual((rows["dictation_vocabulary"]["value"], rows["dictation_vocabulary"]["source"]), (["kubectl", "DEMO-123"], "effort"))

    def test_model_favorites_are_a_global_setting(self):  # the Mac app's model picker: the same list on every device
        d = tempfile.mkdtemp()
        g = os.path.join(d, "burst.json")
        self.assertEqual(burst.STARTER["model_favorites"], [])
        with mock.patch.object(burst, "GLOBAL", g):
            burst.load({})
            effort.config_edit(g, "model_favorites", '["claude/opus", "codex/gpt-test"]')
            row = next(r for r in effort.settings(dict(effort.DEFAULTS)) if r["key"] == "burst.model_favorites")
        self.assertEqual((row["value"], row["source"]), (["claude/opus", "codex/gpt-test"], "global"))

    def test_global_settings_outside_rex(self):  # the Mac app's new-effort dialog: no effort, no Rex session to infer one
        no_rex = mock.patch.object(effort, "load", side_effect=RuntimeError("not in a Rex session; name one with -e"))
        for argv in (["settings", "--json"], ["config", "set", "model_favorites", "[]", "--global"]):
            with no_rex, mock.patch.object(effort, "settings", return_value=[]) as st, \
                    mock.patch.object(effort, "config_edit", return_value="ok") as ed, mock.patch.object(burst, "load"), \
                    mock.patch.object(rexapi, "rex", side_effect=AssertionError("no Rex call")), \
                    mock.patch("sys.stdout", new_callable=io.StringIO):
                cli.main(argv)
            self.assertTrue(st.called or ed.called, argv)
        for argv in (["config", "set", "orchestrator", "x"], ["board", "--json"], ["-e", "gone", "settings", "--json"]):
            with no_rex, self.assertRaises(RuntimeError):
                cli.main(argv)  # an effort's own settings, or a named one, still need it

    def test_checks_and_proof(self):
        conf = self.conf()
        self.assertEqual(burst.checks(conf, burst.resolve(conf, "ui")), ["pr", "green", "report"])
        conf["profiles"]["ui"]["proof"] = True
        self.assertEqual(burst.checks(conf, burst.resolve(conf, "ui")), ["pr", "green", "report", "proof"])
        self.assertIn("no skill says how", burst.problems(conf)["profiles.ui.proof"])
        self.assertEqual(burst.checks(conf, burst.resolve(conf, "researcher")), ["report"])
        self.assertEqual(burst.checks(conf, burst.resolve(conf, "ui", until="standing")), ["proof"])
        conf["finish"]["mine"] = "text only"
        self.assertEqual(burst.checks(conf, burst.resolve(conf, "backend", until="mine")), [])  # no checks: DONE is trusted

    def test_finish_modes_and_names(self):
        conf = self.conf(burst={"finish": {"reviewed": "Finish when review is addressed, then `{done} <{report}>`."}})
        f = effort.footer(CFG, "x", "/r.md", finish=burst.finish(conf, burst.resolve(conf, "ui"), "/r.md", "DONE:"))
        self.assertIn("run `rex-effort checks --wait`, fix what fails", f)
        self.assertIn("write your report to `/r.md`, then run `rex-effort done`", f)
        self.assertNotIn("gh pr checks", f)
        self.assertEqual(rexapi.last_marked(f, "DONE:"), "")
        self.assertEqual(burst.finish(conf, burst.resolve(conf, "ui", until="reviewed"), "/r.md", "DONE:"),
                         "Finish when review is addressed, then `DONE: </r.md>`.")
        self.assertNotIn("<report", burst.finish(conf, burst.resolve(conf, "ui", until="standing"), "/r.md", "DONE:"))
        st = {}
        self.assertEqual([burst.next_name(st), burst.next_name(st, {"BURST-3"})], ["BURST-1", "BURST-2"])
        self.assertEqual(burst.next_name(st, {"BURST-3"}), "BURST-4")


def pr(**kw):
    return {"n": 7, "state": "OPEN", "ci": "SUCCESS", "head": "h", "rec": None, "proof_ok": False, **kw}


class Finish(unittest.TestCase):
    def agent(self, checks, prs=(), report=False, **kw):
        path = os.path.join(tempfile.mkdtemp(), "r.md")
        if report:
            open(path, "w").close()
        since = effort.dt.datetime.now(effort.dt.timezone.utc) - effort.dt.timedelta(minutes=5)
        return block("B", **{"state": "idle", "since": since, "question": "", "done": "DONE: r.md", "prs": list(prs),
                             "spawn": {"checks": checks, "report": path}, **kw})

    def test_unmet(self):
        self.assertEqual(effort.unmet(self.agent(["report"], report=True)), [])
        self.assertEqual([c for c, _ in effort.unmet(self.agent(["pr", "green", "report"]))], ["pr", "report"])
        self.assertEqual([c for c, _ in effort.unmet(self.agent(["pr", "green"], [pr(ci="FAILURE")]))], ["green"])
        self.assertEqual(effort.unmet(self.agent(["pr", "green"], [pr(ci="")])), [])  # a repo without checks is green
        self.assertEqual([c for c, _ in effort.unmet(self.agent(["proof"], [pr()]))], ["proof"])
        self.assertEqual(effort.unmet(self.agent(["pr", "green", "proof"], [pr(state="MERGED", ci="FAILURE")])), [])
        self.assertEqual(effort.unmet(block("old", spawn={})), [])  # not a checked burst

    def test_triage_distrusts_done_and_escalates(self):
        st = effort.load_state({"state": "/nonexistent/state.json"})
        red = self.agent(["pr", "green"], [pr(ci="FAILURE")])
        ok = self.agent(["report"], report=True)
        ok["id"] = "block:ok"
        asks, done = effort.triage(CFG, [red, ok], st)
        self.assertEqual(([b["id"] for b in asks], [b["id"] for b in done]), ([], ["block:ok"]))
        self.assertEqual(red["done"], "")
        self.assertIn("checks are failure on #7", red["unfinished"])
        st["nudged"][red["id"]] = {"n": CFG["nudge_max"], "at": "x"}
        red["done"] = "DONE: r.md"
        asks, _ = effort.triage(CFG, [red], st)
        self.assertTrue(asks and asks[0]["question"].startswith("still unfinished after 3 nudges"))

    def test_a_working_burst_is_not_unfinished_yet(self):
        st = effort.load_state({"state": "/nonexistent/state.json"})
        b = self.agent(["pr"], state="working", done="")
        effort.triage(CFG, [b], st)
        self.assertEqual((b["unfinished"], [c for c, _ in b["left"]]), ("", ["pr"]))
        b["state"] = "idle"
        effort.triage(CFG, [b], st)
        self.assertIn("pull request", b["unfinished"])

    def test_a_done_whose_prs_landed_leaves_the_inbox(self):
        st = effort.load_state({"state": "/nonexistent/state.json"})
        b = block("sample-layout", done="/tmp/r.md", question="", prs=[pr(state="MERGED"), pr(state="CLOSED")])
        self.assertEqual(effort.triage(CFG, [b], st)[1], [])
        b["prs"] = [pr(state="MERGED"), pr()]
        self.assertEqual(effort.triage(CFG, [b], st)[1], [b])
        b["prs"] = []
        self.assertEqual(effort.triage(CFG, [b], st)[1], [b])  # no PR: nothing landed, the DONE stays

    def test_user_checks_nudges_and_merge_rules(self):
        st = effort.load_state({"state": "/nonexistent/state.json"})
        d = tempfile.mkdtemp()
        conf = {"check_commands": {"flag": "test -f flag", "pr_is_7": 'test "$REX_EFFORT_PR" = 7'}, "nudges": {"flag": "make flag for {name}"}}
        b = self.agent(["flag", "nope"])
        b["spawn"]["dir"] = d
        left = effort.unmet(b, conf["check_commands"])
        self.assertEqual([c for c, _ in left], ["flag", "nope"])  # unknown names never pass
        conf["check_commands"]["why"] = "echo first; echo 2 files lack tests; exit 1"
        b["spawn"]["checks"] = ["why"]
        self.assertEqual(effort.unmet(b, conf["check_commands"]), [("why", "the `why` check does not pass: 2 files lack tests")])
        mine = burst.merge(burst.STARTER["texts"], {"left": {"custom": "{check} says no"}, "nudge": "Not yet: {left} -> {next}"})
        self.assertEqual(effort.unmet(b, conf["check_commands"], mine), [("why", "why says no")])  # the wording is the user's
        [(_, text)] = effort.nudges(CFG, [b], st, conf={**burst.STARTER, **conf, "texts": mine})
        self.assertEqual(text, "Not yet: why says no -> make the `why` check pass")
        b["spawn"]["checks"] = ["flag"]
        [(_, text)] = effort.nudges(CFG, [b], st, conf={**burst.STARTER, **conf})
        self.assertIn("Next: make flag for B.", text)  # the user's own nudge text
        open(os.path.join(d, "flag"), "w").close()
        effort._CHECKED.clear()
        self.assertEqual(effort.unmet(b, conf["check_commands"]), [])
        base = pr(state="OPEN", draft=False, ci="FAILURE", review="", cell="n/a", worktree=d)
        self.assertFalse(effort.merge_ready(base))  # the default rule wants green and approved
        self.assertTrue(effort.merge_ready(base, ["ready"]))
        self.assertTrue(effort.merge_ready(base, ["ready", "flag", "pr_is_7"], conf["check_commands"]))
        self.assertFalse(effort.merge_ready({**base, "worktree": None}, ["flag"], conf["check_commands"]))

    def test_nudges(self):
        st = effort.load_state({"state": "/nonexistent/state.json"})
        red = self.agent(["pr", "green"], [pr(ci="FAILURE")])
        [(b, text)] = effort.nudges(CFG, [red], st)
        self.assertIn("fix the failing checks on #7", text)
        self.assertEqual(effort.nudges(CFG, [self.agent(["pr", "green"], [pr(ci="PENDING")])], st), [])  # pending: wait
        self.assertEqual(effort.nudges(CFG, [self.agent(["pr"], [], state="working")], st), [])
        fresh = self.agent(["pr"])
        fresh["since"] = effort.dt.datetime.now(effort.dt.timezone.utc)
        self.assertEqual(effort.nudges(CFG, [fresh], st), [])  # idle for less than nudge_after
        st["nudged"][red["id"]] = {"n": 1, "at": effort.dt.datetime.now(effort.dt.timezone.utc).isoformat()}
        self.assertEqual(effort.nudges(CFG, [red], st), [])  # nudged since it went idle: not again yet
        st["nudged"][red["id"]] = {"n": CFG["nudge_max"], "at": "0"}
        self.assertEqual(effort.nudges(CFG, [red], st), [])  # out of nudges: it is an ask now

    def test_merge_ready_proof_gate(self):
        base = pr(draft=False, review="APPROVED", cell="n/a")
        self.assertTrue(effort.merge_ready(base))
        self.assertFalse(effort.merge_ready({**base, "needs_proof": True}))
        self.assertTrue(effort.merge_ready({**base, "needs_proof": True, "proof_ok": True}))


class HarnessSwitch(unittest.TestCase):
    def test_switch_refuses_working_before_preparing_a_replacement(self):
        with tempfile.TemporaryDirectory() as root:
            cfg = {**CFG, "state": os.path.join(root, "state.json")}
            b = {**block("pilot", "orchestrator"), "state": "working"}
            with mock.patch.object(effort, "blocks", return_value=[b]), self.assertRaisesRegex(SystemExit, "interrupt"):
                from rex_effort.switch import switch
                switch(cfg, "session:S", b["id"], "codex")

    def test_failed_legacy_replacement_closes_only_trial_and_keeps_old_chat(self):
        from rex_effort import switch
        with tempfile.TemporaryDirectory() as root:
            cfg = {**CFG, "state": os.path.join(root, "state.json")}
            old = block("old", state="idle", app="claude-code", cwd=root, spawn={})
            rec = {"session_id": "original", "transcript_path": "/old.jsonl"}
            effort.record_transcript(cfg, old["id"], rec)
            calls = []
            def rex(*args):
                calls.append(args)
                return json.dumps({"block_ids": ["block:trial"]}) if args[:2] == ("window", "new") else ""
            with mock.patch.object(effort, "blocks", return_value=[old]), \
                    mock.patch.object(effort, "collect", return_value={"blocks": [old]}), \
                    mock.patch.object(burst, "load", return_value=burst.STARTER), \
                    mock.patch.object(switch, "prepare", return_value=("claude", "opus", None, root, ["false"])), \
                    mock.patch.object(switch, "started", return_value=False), \
                    mock.patch.object(switch.supervisor, "available", return_value=False), \
                    mock.patch.object(rexapi, "rex", rex), self.assertRaisesRegex(RuntimeError, "did not start"):
                switch.switch(cfg, "session:S", old["id"], "claude")
            self.assertEqual([a[-1] for a in calls if a[:2] == ("block", "close")], ["block:trial"])
            st = effort.load_state(cfg)
            self.assertEqual(st["transcripts"], {old["id"]: rec})
            self.assertEqual(st["predecessors"], {})
            self.assertEqual(effort.actions(cfg), [])

    def test_old_hook_cannot_replace_a_switched_thread(self):
        with tempfile.TemporaryDirectory() as root:
            cfg = {**CFG, "state": os.path.join(root, "state.json")}
            bid = "block:a"
            rec = {"session_id": "codex", "transcript_path": "/codex.jsonl", "kind": "codex"}
            def seed(st):
                st["transcripts"][bid] = rec
                st["generation"] = {bid: "new"}
            effort.update_state(cfg, seed)
            effort.record_transcript(cfg, bid, {"session_id": "exited", "transcript_path": "/exited.jsonl"})
            self.assertEqual(effort.load_state(cfg)["transcripts"][bid], rec)

    def test_successor_keeps_metadata_and_resolves_old_actions(self):
        with tempfile.TemporaryDirectory() as root:
            cfg = {**CFG, "name": "S", "state": os.path.join(root, "state.json")}
            old, new = "block:old", "block:new"
            def seed(st):
                st["spawned"].update({old: {"name": "worker", "parent": "block:parent", "kind": "claude"},
                                      "block:kid": {"parent": old}})
                st["holds"][old] = ["db"]
            effort.update_state(cfg, seed)
            effort.record(cfg, "send", by=old, block=old, text="hello")
            effort.update_state(cfg, lambda st: effort.move_agent(st, old, new))
            st = effort.load_state(cfg)
            self.assertEqual(st["spawned"][new]["parent"], "block:parent")
            self.assertEqual(st["spawned"]["block:kid"]["parent"], new)
            self.assertEqual(st["holds"], {new: ["db"]})
            self.assertEqual(st["predecessors"], {new: old})
            self.assertEqual(effort.actions(cfg)[0]["by"], new)
            self.assertEqual(effort.actions(cfg)[0]["block"], new)

class Launch(unittest.TestCase):
    def test_settle_answers_dialog_once_and_detects_exit(self):
        screens = iter(["Allow external CLAUDE.md file imports?", "Allow external CLAUDE.md file imports?", "❯", "❯", "❯", "❯"])
        sent = []
        with mock.patch.object(rexapi, "call", lambda bid, m, **kw: {"pid": 1} if m == "process" else {"content": next(screens)}), \
                mock.patch.object(rexapi, "rex", lambda *a: sent.append(a)):
            self.assertTrue(effort.settle("b", {"Allow external CLAUDE.md file imports?": "enter"}, sleep=lambda s: None))
        self.assertEqual(sent, [("send-key", "-b", "b", "enter")])
        with mock.patch.object(rexapi, "call", lambda bid, m, **kw: {}):
            self.assertFalse(effort.settle("b", {}, sleep=lambda s: None))

    def test_claude_harnesses_answer_the_folder_trust_dialog(self):
        trust = "Quick safety check: Is this a project you created or one you trust?\n❯ 1. Yes, I trust this folder\n  2. No, exit"
        for harness in ("claude", "claude-lean"):
            screens, sent = iter([trust, "❯", "❯", "❯"]), []
            with mock.patch.object(rexapi, "call", lambda bid, m, **kw: {"pid": 1} if m == "process" else {"content": next(screens)}), \
                    mock.patch.object(rexapi, "rex", lambda *a: sent.append(a)):
                self.assertTrue(effort.settle("b", burst.STARTER["agents"][harness]["dialogs"], sleep=lambda s: None))
            self.assertEqual(sent, [("send-key", "-b", "b", "enter")], harness)

    def test_config_edit(self):
        path = os.path.join(tempfile.mkdtemp(), "e.json")
        with open(path, "w") as f:
            f.write('{"session": "S"}')
        effort.config_edit(path, "burst.profiles.ui.model", "m2")
        effort.config_edit(path, "burst.profiles.ui.proof", "false")
        effort.config_edit(path, "nudge_max", "5")
        with open(path) as f:
            self.assertEqual(effort.json.load(f), {"session": "S", "nudge_max": 5, "burst": {"profiles": {"ui": {"model": "m2", "proof": False}}}})
        effort.config_edit(path, "burst.profiles.ui.model", unset=True)
        with open(path) as f:
            self.assertEqual(effort.json.load(f)["burst"]["profiles"]["ui"], {"proof": False})
        effort.config_edit(path, "burst.profiles.ui.proof", unset=True)  # the last key: no empty objects left behind
        with open(path) as f:
            self.assertEqual(effort.json.load(f), {"session": "S", "nudge_max": 5})


class Footer(unittest.TestCase):
    def test_footer_conventions(self):
        f = effort.footer(CFG, "x", "/s/reports/x.md")
        self.assertIn('Run `rex-effort ask "<one-sentence question>"`', f)  # agents are told to run the commands
        self.assertIn("write your report to `/s/reports/x.md`, then run `rex-effort done`", f)
        self.assertNotIn("NEEDS YOU:", f)
        self.assertIn("Open your PR with `rex-effort pr`", f)
        self.assertIn("puts `x` in the title", f)
        self.assertNotIn("shared", f)
        self.assertNotIn("Do not touch", f)
        self.assertEqual(rexapi.last_marked(f, "DONE:"), "")  # the footer itself never reads as a DONE line

    def test_footer_uses_the_users_conventions(self):
        f = effort.footer(CFG, "x", "/r", template="- I am {name} in {session}; ask with {ask}.\n- {finish}")
        self.assertIn("- I am x in S; ask with NEEDS YOU:.", f)  # a user's own text keeps its marker: the fallback reads it
        self.assertIn("write your report to `/r`, then run `rex-effort done`", f)
        self.assertNotIn("Never merge", f)
        conf = burst.load({}, os.path.join(tempfile.mkdtemp(), "burst.json"))
        self.assertIn("Never merge a PR", burst.conventions(conf))  # no file of the user's: the starter's

    def test_footer_shared_and_holds(self):
        f = effort.footer(CFG, "x", "/r", sharing=["Orchestrator"], others=[("seed", ":5175 db:intent_seed")])
        self.assertIn("shared with Orchestrator: do not commit, switch branch, stash or reset", f)
        self.assertIn("  - seed: :5175 db:intent_seed", f)

    def test_held_and_names(self):
        self.assertEqual(effort.held({"ports": [5175, 8001], "holds": ["db:x"]}), ":5175 :8001 db:x")
        self.assertEqual(effort.slug("DEMO-12 Fix it!"), "demo-12-fix-it")
        self.assertEqual(effort.first_heading("intro\n## Brief: do X\n# later"), "Brief: do X")


def signal_cfg():
    """CFG with a log and state of its own."""
    d = tempfile.mkdtemp()
    return {**CFG, "_path": os.path.join(d, "s.json"), "state": os.path.join(d, "state.json")}


def ago(seconds):
    return effort.dt.datetime.now(effort.dt.timezone.utc) + effort.dt.timedelta(seconds=-seconds)


class Signals(unittest.TestCase):
    """DONE / NEEDS YOU as records in the action log (`rex-effort done` / `ask`), the engine acting on them once."""

    def test_the_commands_record_the_calling_block_and_its_name(self):
        cfg = signal_cfg()
        effort.update_state(cfg, lambda st: st["spawned"].__setitem__("block:a", {"name": "a"}))
        with mock.patch.dict(os.environ, {"REX_BLOCK": "block:a"}), mock.patch.object(rexapi, "rex", side_effect=AssertionError("rex")):
            cli.signal(cfg, "done", "/r/a.md")
            cli.signal(cfg, "ask", "which db?")
        with mock.patch.object(rexapi, "blocks", lambda sid, only=None: (None, [{"name": "b"}] if only == "block:b" else [])), \
                mock.patch.object(rexapi, "session_id", lambda s: "session:1"):
            cli.signal(cfg, "done", "", bid="block:b")  # not a burst: its name from Rex
            with self.assertRaisesRegex(SystemExit, "not a block"):
                cli.signal(cfg, "done", "x", bid="block:zz")
        with mock.patch.dict(os.environ, {}, clear=True), self.assertRaisesRegex(SystemExit, "REX_BLOCK"):
            cli.signal(cfg, "done", "x")
        with self.assertRaisesRegex(SystemExit, "not an effort"):
            cli.signal({**cfg, "_path": None} if False else {k: v for k, v in cfg.items() if k != "_path"}, "done", "x", bid="block:a")
        got = [(a["action"], a["by"], a["block"], a["name"], a["text"]) for a in effort.actions(cfg)]
        self.assertEqual(got, [("done", "block:a", "block:a", "a", "/r/a.md"), ("ask", "block:a", "block:a", "a", "which db?"),
                               ("done", "block:b", "block:b", "b", "finished")])

    def test_a_recorded_signal_makes_the_block_done_or_asking_with_no_screen(self):
        cfg = signal_cfg()
        a, b = block("a", state="working", question=""), block("b", state="idle", question="")
        effort.record(cfg, "done", by="block:a", block="block:a", name="a", text="/r/a.md")
        effort.record(cfg, "ask", by="block:b", block="block:b", name="b", text="which db?")
        effort.signals(cfg, [a, b], effort.load_state(cfg))
        self.assertEqual((a["done"], a["ask"], b["done"], b["ask"], b["question"]), ("/r/a.md", "", "", "which db?", "which db?"))
        asks, done = effort.triage(cfg, [a, b], effort.load_state(cfg))
        self.assertEqual(([x["name"] for x in asks], [x["name"] for x in done]), (["b"], ["a"]))
        effort.record(cfg, "done", by="block:b", block="block:b", name="b", text="/r/b.md")  # a later signal replaces it
        effort.signals(cfg, [b], effort.load_state(cfg))
        self.assertEqual((b["ask"], b["done"]), ("", "/r/b.md"))

    def test_notify_types_each_signal_once_across_restarts(self):
        cfg = signal_cfg()
        typed, busy = [], [True]
        effort.record(cfg, "done", by="block:a", block="block:a", name="a", text="ok")
        effort.record(cfg, "ask", by="block:b", block="block:b", name="b", text="which db?")

        def engine():  # what a fresh serve (or a Board engine) sees: blocks from Rex, signals from the log, state from disk
            bl = [block("Orchestrator", "orchestrator"), block("a", state="working"), block("b", state="working")]
            effort.notify(cfg, effort.signals(cfg, bl, effort.load_state(cfg), write=True))
        with mock.patch.object(rexapi, "type_into", lambda bid, text, app="": typed.append((bid, text))), \
                mock.patch.object(rexapi, "typing", lambda bid, marker: busy[0]):
            engine()
            self.assertEqual(typed, [])  # someone is typing in the orchestrator: held, not lost
            busy[0] = False
            engine()
            engine()
            self.assertEqual(typed, [("block:Orchestrator", "DONE a: ok"), ("block:Orchestrator", "ASK b: which db?")])
            effort.record(cfg, "done", at=ago(-1).isoformat(), by="block:a", block="block:a", name="a", text="ok")  # distinct signal time
            engine()
            effort.notify({**cfg, "notify_orchestrator": False}, effort.signals(cfg, [block("Orchestrator", "orchestrator"), block("a")], effort.load_state(cfg)))
        self.assertEqual(typed[2:], [("block:Orchestrator", "DONE a: ok")])

    def test_a_done_with_checks_unmet_is_not_pushed(self):
        cfg = signal_cfg()
        effort.record(cfg, "done", by="block:a", block="block:a", name="a", text="ok")
        a = block("a", state="idle", question="", since=ago(1), prs=[], spawn={"checks": ["pr"]})
        effort.signals(cfg, [a], effort.load_state(cfg))
        effort.triage(cfg, [a], effort.load_state(cfg))
        self.assertEqual(effort.pushes(effort.load_state(cfg), [a]), [])

    def test_an_ask_stands_until_a_reply_or_the_block_works_again(self):
        cfg = signal_cfg()
        with mock.patch.object(rexapi, "type_into", lambda *a: None), mock.patch.object(rexapi, "typing", lambda *a: False):
            def look(state, since):
                bl = [block("Orchestrator", "orchestrator"), block("a", state=state, since=since, question="")]
                effort.notify(cfg, effort.signals(cfg, bl, effort.load_state(cfg), write=True))
                return bl[1]["ask"]
            effort.record(cfg, "ask", by="block:a", block="block:a", name="a", text="which db?")
            self.assertEqual(look("working", ago(60)), "which db?")  # asked mid-turn: it stands while that turn ends
            self.assertEqual(look("working", ago(0)), "which db?")  # its status moved on, but it never waited yet
            self.assertEqual(look("idle", ago(0)), "which db?")  # waits on it
            self.assertEqual(look("working", ago(0)), "")  # someone answered in its terminal or the app: working again
            self.assertEqual(look("idle", ago(0)), "")  # and it does not come back when that turn ends
            effort.record(cfg, "ask", by="block:a", block="block:a", name="a", text="which table?")
            self.assertEqual(look("idle", ago(0)), "which table?")
            effort.record(cfg, "send", by="app", block="block:a", name="a", text="the new one")  # a recorded reply
            self.assertEqual(look("idle", ago(0)), "")
        # a Board dismiss takes it out of the inbox only, keyed by the signal's time
        effort.record(cfg, "ask", by="block:a", block="block:a", name="a", text="which db?")
        a = block("a", state="idle", question="")
        effort.signals(cfg, [a], effort.load_state(cfg))
        effort.update_state(cfg, lambda st: st["answered"].__setitem__("block:a", a["signal"]["at"]))
        self.assertEqual(effort.triage(cfg, [a], effort.load_state(cfg))[0], [])
        self.assertEqual(a["ask"], "which db?")

    def test_a_done_stops_standing_once_the_block_works_on_after_it(self):
        cfg = signal_cfg()
        effort.record(cfg, "done", by="block:a", block="block:a", name="a", text="/r/a.md")
        with mock.patch.object(rexapi, "typing", lambda *a: False), mock.patch.object(rexapi, "type_into", lambda *a: None):
            for state, want in (("idle", "/r/a.md"), ("working", ""), ("idle", "")):  # e.g. review findings were sent
                a = block("a", state=state, since=ago(0))
                effort.notify(cfg, effort.signals(cfg, [block("Orchestrator", "orchestrator"), a], effort.load_state(cfg), write=True))
                self.assertEqual(a["done"], want)

    def test_a_printed_marker_is_the_fallback_recorded_once_and_said(self):
        cfg = signal_cfg()
        a = lambda **kw: block("a", state="idle", question="", **kw)
        x = a(screen_done="/r/a.md")
        effort.signals(cfg, [x], effort.load_state(cfg))  # a view: it stands, nothing is written
        self.assertEqual((x["done"], x["signal"]["via"], effort.actions(cfg)), ("/r/a.md", "screen", []))
        generation = effort.inbox({"done": [x], "asks": [], "merge": []})[0]["generation"]
        err = io.StringIO()
        with mock.patch.object(sys, "stderr", err):
            for _ in range(2):
                effort.signals(cfg, [a(screen_done="/r/a.md")], effort.load_state(cfg), write=True)
        self.assertIn("a printed DONE: instead of running `rex-effort done`", err.getvalue())
        self.assertEqual([(r["action"], r["text"], r["via"]) for r in effort.actions(cfg)], [("done", "/r/a.md", "screen")])
        self.assertEqual(effort.actions(cfg)[0]["generation"], generation)
        # an old state that pushed / dismissed it by text stays quiet after the upgrade
        y = a(screen_done="/r/a.md")
        effort.signals(cfg, [y], {**effort.load_state(cfg), "pushed": {}})
        self.assertEqual(effort.pushes({"pushed": {"DONE:block:a": "/r/a.md"}}, [y]), [])
        # an ask on screen stands while the screen shows it open
        z = a(screen_ask="which db?")
        effort.signals(cfg, [z], effort.load_state(cfg), write=True)
        self.assertEqual(z["ask"], "which db?")
        z = a(screen_ask="")
        effort.signals(cfg, [z], effort.load_state(cfg))
        self.assertEqual((z["ask"], z["done"]), ("", ""))
        # a block that ran the command once: its screen is not read again
        effort.record(cfg, "done", by="block:a", block="block:a", name="a", text="/r/a2.md")
        w = a(screen_done="/r/other.md")
        effort.signals(cfg, [w], effort.load_state(cfg), write=True)
        self.assertEqual(w["done"], "/r/a2.md")


class AutoDetach(unittest.TestCase):
    """effort.auto_detach: the engine's (serve's, or a Board's when it is the engine)."""

    def run_once(self, memo, bl, now, fail=None):
        detached = []
        with mock.patch.object(rexapi, "detach", mock.Mock(side_effect=fail) if fail else lambda sid, bid, f, n: detached.append(n)):
            got = effort.auto_detach(CFG, "s", bl, memo, now)
        return detached, got

    def test_new_block_detached_once_even_if_it_qualifies_late(self):
        memo = {"known": {"block:old"}, "first": {}}
        late = block("late", "shell", placed=True, wlabel="late")
        old = block("old", placed=True, wlabel="old")
        out = []
        out += self.run_once(memo, [late, old], 1000)[0]          # still a shell (agent starting): wait
        late["role"] = "agent"
        out += self.run_once(memo, [late, old], 1000 + 300)[0]    # 5 minutes later it is an agent: detach
        late["placed"] = True                                     # placed again by the user: leave it
        out += self.run_once(memo, [late, old], 1000 + 400)[0]
        self.assertEqual(out, ["late"])

    def test_left_alone(self):
        memo = {"known": set(), "first": {}}
        out = self.run_once(memo, [block("block-win", placed=True, wlabel="Block"), block("spawned"),
                                   block("shell", "shell", placed=True, wlabel="shell")], 0)[0]
        slow = block("slow", "shell", placed=True, wlabel="slow")
        out += self.run_once(memo, [slow], 0)[0]
        slow["role"] = "agent"
        out += self.run_once(memo, [slow], 601)[0]               # qualified only after 10 minutes: a shell the user started something in
        self.assertEqual(out, [])

    def test_the_first_call_seeds_and_does_nothing(self):
        memo = {"known": None, "first": {}}
        self.assertEqual(self.run_once(memo, [block("x", placed=True, wlabel="x")], 0), ([], []))
        self.assertEqual(memo["known"], {"block:x"})
        self.assertEqual(self.run_once(memo, [block("x", placed=True, wlabel="x")], 1), ([], []))

    def test_failure_is_reported(self):
        _, got = self.run_once({"known": set(), "first": {}}, [block("x", placed=True, wlabel="x")], 0, fail=RuntimeError("boom"))
        self.assertEqual([(b["name"], err) for b, err in got], [("x", "boom")])


class TicketBrief(unittest.TestCase):
    def test_markdown_brief_wins_and_nothing_without_a_source(self):
        d = tempfile.mkdtemp()
        with open(os.path.join(d, "a.md"), "w") as f:
            f.write("# ABC-1 — Fix it\n\nStatus: Todo\n\nThe details.\n")
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(tickets.brief("ABC-1", d), {"title": "Fix it", "text": "# ABC-1 — Fix it\n\nStatus: Todo\n\nThe details.\n"})
            self.assertIsNone(tickets.brief("ABC-2", d))

    def test_linear_images_are_saved_and_linked_and_other_links_left(self):
        resp = mock.MagicMock()
        resp.__enter__.return_value.headers.get_content_type.return_value = "image/png"
        resp.__enter__.return_value.read.return_value = b"png"
        d = tempfile.mkdtemp()
        text = "![a](https://uploads.linear.app/x/y) ![b](https://example.com/z.png)"
        with mock.patch("urllib.request.urlopen", return_value=resp) as op:
            out = tickets._images(text, "key", d, "ABC-1")
        self.assertEqual(out, f"![a]({d}/ABC-1-1.png) ![b](https://example.com/z.png)")
        self.assertEqual(op.call_count, 1)  # the key goes to Linear's uploads only
        self.assertEqual(os.path.getsize(os.path.join(d, "ABC-1-1.png")), 3)


class Sweep(unittest.TestCase):
    PR = {"n": 7, "head": "abc", "branch": "fix", "state": "MERGED", "repo": "o/r"}

    def test_a_worktree_goes_only_when_nothing_is_lost(self):
        self.assertIsNone(effort.sweepable(True, "", []))
        self.assertIn("uncommitted", effort.sweepable(True, " M a.py", []))
        self.assertIn("not in the merged PR", effort.sweepable(False, "", []))
        self.assertIn("BURST-1", effort.sweepable(True, "", ["BURST-1"]))
        self.assertEqual(effort.sweepable(True, "", ["Orchestrator", "dev", "Orchestrator"]),
                         "Orchestrator, dev still works in it")  # two blocks of one name are named once
        with mock.patch.object(effort.rexapi, "run", side_effect=RuntimeError("not a valid commit")):
            self.assertTrue(effort.within("/wt", "abc", "abc"))
            self.assertFalse(effort.within("/wt", "abc", "def"))  # the head was never fetched

    def test_dry_run_says_what_it_would_do_and_changes_nothing(self):
        gone, here = block("old", cwd="/wt/r-fix", state="idle"), block("orch", "orchestrator", cwd="/r")
        d = {"retire": [gone], "blocks": [gone, here]}
        st = {"spawned": {"block:old": {"name": "old", "dir": "/wt/r-fix"}, "block:dead": {"name": "dead", "dir": "/nowhere"}}}
        runs = []

        def run(*argv, **kw):
            runs.append(argv)
            return "abc\n" if "rev-parse" in argv else ""
        with mock.patch.object(effort, "load_state", return_value=st), mock.patch.object(effort.rexapi, "run", run), \
                mock.patch.object(gitinfo, "repo_of", lambda c: ("/r", "o/r") if c != "/nowhere" else (None, None)), \
                mock.patch.object(gitinfo, "worktrees", return_value={"main": "/r", "fix": "/wt/r-fix"}), \
                mock.patch.object(gitinfo, "prs", return_value=[self.PR]):
            out = effort.sweep(CFG, d, dry=True)
        self.assertEqual(out, ["would retire old", "would remove /wt/r-fix and branch fix (#7 merged)", "would forget 2 finished bursts: old, dead"])
        self.assertTrue(all(a[3] in ("rev-parse", "status") for a in runs))




class FastPortfolio(unittest.TestCase):
    def test_a_dry_collect_keeps_the_compare_cache_and_nothing_else(self):
        home = tempfile.mkdtemp()
        cfg = {**CFG, "state": os.path.join(home, "state.json")}
        effort.update_state(cfg, lambda st: st.update(requested={"o/r#1": "x"}, compare={"o/r:old..h": []}))
        prs = [pr(n=n, repo="o/r", url="u", title="t", draft=False, closed=None, branch=f"b{n}", review="", tickets=[], head="h",
                  rec={"sha": sha, "url": "c"}) for n, sha in ((1, "s1"), (2, "bad"))]

        def run(*argv, **kw):
            if "bad...h" in argv[2]:
                raise RuntimeError("rate limited")
            if argv[3].endswith("/pulls/1/files"):  # the PR's own files, asked only for a compare
                return "a.py\ntests/test_a.py\n"
            return '["a.py", "main.py", "tests/test_a.py"]'  # main.py came in with a merge from main: not the PR's
        with mock.patch.object(effort, "STATE_DIR", home), mock.patch.object(burst, "GLOBAL", os.path.join(home, "burst.json")), \
                mock.patch.object(rexapi, "session_id", return_value="session:1"), mock.patch.object(effort, "blocks", return_value=[]), \
                mock.patch.object(gitinfo, "prs", return_value=prs), \
                mock.patch.object(gitinfo, "run", run), mock.patch.object(tickets, "linear_states", return_value={}):
            d = effort.collect(cfg, dry=True)
        self.assertEqual([p["proof_ok"] for p in d["prs"]], [False, False])
        st = effort.load_state(cfg)
        self.assertEqual(st["compare"], {"o/r:old..h": [], "o/r:s1..h": ["a.py"]})  # a failed compare is asked again next time
        self.assertEqual(st["requested"], {"o/r#1": "x"})

    def test_the_pr_store_keeps_each_query_for_its_ttl_and_used_stale_when_gh_fails(self):
        cache, calls, now = {"dir": tempfile.mkdtemp(), "ttl": 60}, [], [1000.0]

        def run(*argv, **kw):
            calls.append(argv)
            if len(calls) == 3:
                raise RuntimeError("API rate limit exceeded")
            return effort.json.dumps({"n": len(calls)})
        with mock.patch.object(gitinfo, "run", run), mock.patch.object(gitinfo.time, "time", lambda: now[0]):
            self.assertEqual(gitinfo.gql("Q", cache, q="repo:o/r")[0], {"n": 1})
            now[0] += 59
            self.assertEqual(gitinfo.gql("Q", cache, q="repo:o/r")[0], {"n": 1})  # within the ttl: no gh
            self.assertEqual(gitinfo.gql("Q", cache, q="repo:o/other")[0], {"n": 2})  # another query, its own entry
            now[0] += 2
            self.assertEqual(gitinfo.gql("Q", cache, q="repo:o/r")[0], {"n": 1})  # past the ttl gh fails: the old answer, noted
            self.assertIn("PRs from 1m ago: API rate limit", cache.pop("stale"))
            self.assertEqual(gitinfo.gql("Q", cache, q="repo:o/r")[0], {"n": 4})
            self.assertNotIn("stale", cache)
            self.assertEqual(gitinfo.gql("Q", {"dir": cache["dir"], "ttl": 0}, q="repo:o/r")[0], {"n": 5})  # 0: never cached
        self.assertEqual(len(calls), 5)
        calls.clear()
        with mock.patch.object(gitinfo, "run", side_effect=RuntimeError("down")), self.assertRaises(RuntimeError):
            gitinfo.gql("Q", cache, q="repo:o/new")  # nothing cached: the failure stands

    def test_the_pr_list_is_paged_past_100_and_only_owned_open_prs_bring_comments(self):
        def node(n, state="MERGED", title="", branch=None, **kw):
            return {"number": n, "title": title, "url": f"u/{n}", "state": state, "isDraft": False, "closedAt": None,
                    "headRefName": branch or f"b{n}", "headRefOid": "h", "repository": {"nameWithOwner": "o/r"}, **kw}
        listed = [node(n, title=f"DEMO-{n} x") for n in range(1, 151)] + [
            node(201, "OPEN", "mine, no ticket", "fix"), node(202, "OPEN", "DEMO-9 the effort's ticket"),
            node(203, "OPEN", "someone's", "other"), node(204, "OPEN", "its body names the ticket", "late"),
            node(205, "MERGED", "closed, ticket only in its body", "old")]
        opened = [{"id": f"id{x['number']}", "url": x["url"], "title": x["title"], "headRefName": x["headRefName"],
                   "reviewDecision": "APPROVED", "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "SUCCESS"}}}]}}
                  for x in listed if x["state"] == "OPEN"]
        proof = [{"body": "a" * 40 + "\nuser-attachments/assets/v", "url": "c"}]
        asked = []

        def page(nodes):
            return {"data": {"search": {"nodes": nodes}}}

        def run(*argv, **kw):
            a = dict(x.split("=", 1) for x in argv if "=" in x and not x.startswith("query"))
            query = next(x for x in argv if x.startswith("query="))[6:]
            asked.append((query, sorted(x for x in argv if "[]" in x)))
            if query == gitinfo.LIST:  # gh --paginate --slurp: every page
                return json.dumps([page(listed[:100]), page(listed[100:])])
            if query == gitinfo.OPEN:
                self.assertIn("is:open", a["q"])
                return json.dumps([page(opened)])
            ids = {k: [x.split("=", 1)[1] for x in argv if x.startswith(f"{k}[]=")] for k in "bc"}
            bodies = {"id201": "", "id203": "about DEMO-77", "id204": "for DEMO-9"}
            return json.dumps({"data": {"b": [{"url": f"u/{i[2:]}", "body": bodies[i]} for i in ids["b"]],
                                        "c": [{"url": f"u/{i[2:]}", "comments": {"nodes": proof}} for i in ids["c"]]}})
        with mock.patch.object(gitinfo, "run", run):
            got = {p["n"]: p for p in gitinfo.prs({"o/r"}, r"DEMO-\d+", 14, "user-attachments", {"fix"}, None, {"DEMO-9"})}
        self.assertEqual(len([n for n in got if n <= 150]), 150)  # past the first page of 100
        self.assertNotIn(205, got)  # a closed PR's body is not read
        self.assertEqual(got[203]["tickets"], ["DEMO-77"])  # an open PR's body still names its ticket
        self.assertEqual({n for n, p in got.items() if p["rec"]}, {201, 202, 204})  # owned: branch, ticket, ticket in body
        self.assertEqual((got[203]["ci"], got[203]["review"]), ("SUCCESS", "APPROVED"))
        self.assertEqual((got[1]["ci"], got[1]["review"]), ("", ""))  # closed PRs: no CI or review asked
        details = [ids for q, ids in asked if q == gitinfo.DETAILS]
        self.assertEqual(details, [["b[]=id203", "b[]=id204", "c[]=id201", "c[]=id202"],
                                   ["b[]", "c[]=id204"]])  # bodies only where no ticket shows; comments only of owned PRs

    def test_portfolio_collects_efforts_in_parallel_each_in_its_own_session(self):
        home = tempfile.mkdtemp()
        cdir = os.path.join(home, "efforts")
        os.makedirs(cdir)
        names = ["a", "b", "c", "d"]
        for n in names:
            with open(os.path.join(cdir, f"{n}.json"), "w") as f:
                effort.json.dump({"session": n.upper()}, f)
        both = effort.threading.Barrier(len(names), timeout=5)  # every collect waits for all: only a parallel portfolio passes
        seen = {}

        def collect(cfg, dry=False, sid=None):
            both.wait()
            self.assertEqual(sid, rexapi.SESSION.get())  # the session portfolio found, not looked up again
            seen[cfg["name"]] = rexapi.SESSION.get()
            return {"blocks": [], "agent_blocks": [], "asks": [{**block("q"), "question": "?"}] if cfg["name"] == "b" else [], "merge": [], "done": [], "prs": [], "prs_stale": None}
        with mock.patch.object(effort, "CONFIG_DIR", cdir), mock.patch.object(effort, "STATE_DIR", os.path.join(home, "state")), \
                mock.patch.object(burst, "GLOBAL", os.path.join(home, "burst.json")), \
                mock.patch.object(rexapi, "sessions", return_value=[{"label": n.upper(), "session_id": f"session:{n}"} for n in names]), \
                mock.patch.object(effort, "collect", collect), mock.patch.object(effort, "doctor", return_value=[]):
            out = effort.portfolio()
        self.assertEqual(seen, {n: f"session:{n}" for n in names})
        self.assertEqual([(s["name"], s["needs_you"]) for s in out], [("a", 0), ("b", 1), ("c", 0), ("d", 0)])

    def test_rex_addresses_the_context_session(self):
        envs = []
        with mock.patch.object(rexapi, "run", lambda *a, env=None: envs.append(env) or ""), \
                mock.patch.dict(os.environ, {"REX_BLOCK": "block:me"}):
            rexapi.rex("ls")
            rexapi.SESSION.set("session:9")
            try:
                rexapi.rex("ls")
                list(rexapi.pmap(lambda _: rexapi.rex("ls"), [1]))  # the pool sees it too
            finally:
                rexapi.SESSION.set(None)
        self.assertIsNone(envs[0])
        for env in envs[1:]:
            self.assertEqual(env["REX_SESSION"], "session:9")
            self.assertNotIn("REX_BLOCK", env)


class Doctor(unittest.TestCase):
    def test_reports_each_problem_once_and_nothing_when_healthy(self):
        ok = [block("Board", "cockpit"), block("Orchestrator", "orchestrator"), block("a")]
        st = {"spawned": {"block:a": {"name": "a"}}, "holds": {}}
        cfg = {**CFG, "_path": "/e/s.json"}
        self.assertEqual(effort.diagnose(cfg, {"S"}, ok, st, [], [("other", "S")]), [])
        self.assertEqual(effort.diagnose(cfg, {"S"}, ok[1:], st, [], [], "serve"), [])  # no Board window: serve is the engine
        st = {"spawned": {"block:a": {"name": "a"}, "block:x": {"name": "x"}}, "holds": {"block:y": ["db:z"]}}
        out = effort.diagnose({**cfg, "board_window": True}, {"S"}, [block("a")], st, [{"key": "k", "problem": "bad"}], [("old", "Gone")], None)
        self.assertEqual(len(out), 7)
        for want in ("setting k: bad", "nothing acts", "no Board", "no orchestrator", "x): rex-effort sweep", "holds for a block", "effort old"):
            self.assertTrue(any(want in line for line in out), want)
        self.assertIn("no Rex session", effort.diagnose(CFG, set(), [], st, [], [])[-1])

    def test_a_retired_burst_is_archived_not_lost(self):
        ok = [block("Orchestrator", "orchestrator")]
        st = {"spawned": {"block:r": {"name": "r"}}, "holds": {}, "archived": {"block:r": {"name": "r"}}}
        self.assertEqual(effort.diagnose({**CFG, "_path": "/e/s.json"}, {"S"}, ok, st, [], []), [])


# keys of mac-app/src/shared/effort.ts: the JSON must carry exactly these
KEYS = {
    "EffortSummary": {"name", "session", "effort", "host", "live", "problems", "needs_you", "live_bursts", "merge_ready", "last_activity", "orchestrator", "archived", "inbox", "activity"},
    "PR": {"repo", "n", "url", "title", "state", "draft", "ci", "review", "merge_ready", "tickets", "block", "via"},
    "Block": {"id", "name", "role", "state", "folder", "placed", "host", "cwd", "ports", "holds", "now", "task", "ticket", "prs",
              "parent", "profile", "until", "checks", "unfinished", "transcript", "brief", "report", "branch", "harness", "since"},
    "InboxItem": {"id", "kind", "block", "title", "text"},
    "Ticket": {"id", "title", "state", "parent", "prs"},
    "EffortHome": {"name", "session", "host", "orchestrator", "blocks", "inbox", "prs", "tickets", "at", "notices", "prs_at", "engine", "actions"},
    "SettingRow": {"area", "key", "value", "source", "problem"},
    "Profile": {"name", "default", "agent", "kind", "command", "model", "model_warning", "effort", "until", "place", "dir", "shared", "skills", "prompt", "source"},
    "PromptFile": {"name", "path", "text", "source", "builtin"},
    "ArchivedBlock": {"id", "name", "role", "profile", "task", "cwd", "transcript", "kind", "screen", "report", "prs", "branch", "closed_at"},
    "Handoff": {"text", "at", "final"},
    "Note": {"n", "at", "text"},
    "NewEffort": {"name", "session", "path"},
}


class MacJson(unittest.TestCase):
    def test_notification_generations_follow_questions_and_pr_revisions(self):
        ask = {"id": "a", "name": "burst", "question": "Which port?", "since": "status-1", "signal": {"action": "ask", "at": "signal-1"}}
        merge = pr(repo="o/r", url="url", title="Fix", tickets=[], updated="pr-1")
        d = {"asks": [ask], "merge": [merge], "done": []}
        self.assertEqual([i["generation"] for i in effort.inbox(d)], ['["h","pr-1"]', "signal-1"])
        ask["signal"]["at"], merge["head"] = "signal-2", "head-2"
        self.assertEqual([i["generation"] for i in effort.inbox(d)], ['["head-2","pr-1"]', "signal-2"])
        merge["updated"] = "pr-2"
        self.assertEqual(effort.inbox(d)[0]["generation"], '["head-2","pr-2"]')
        del merge["updated"]
        self.assertNotIn("generation", effort.inbox(d)[0])
        ask["signal"]["action"] = "done"
        self.assertEqual(effort.inbox(d)[1]["generation"], "status-1")
        del ask["since"]
        self.assertNotIn("generation", effort.inbox(d)[1])

    def collected(self):
        orch = block("Orchestrator", "orchestrator", state="idle", placed=True, cwd="/repo", now="", question="", tickets=[], prs=[])
        a = block("a", state="idle", cwd="/wt/a", now="writing", question="ok to drop the table?", done="", tickets=["DEMO-1"],
                  task="fix it", spawn={"parent": None, "profile": "backend", "until": "green", "checks": ["pr", "green"]},
                  unfinished="", ports=[5190], holds=["db:x"])
        b = block("b", state="done", cwd="/wt/b", now="", question="", done="/r/b.md", tickets=[], task="", spawn={}, prs=[])
        p1 = pr(repo="o/r", url="https://github.com/o/r/pull/7", title="DEMO-1 fix", draft=False, review="CHANGES_REQUESTED", tickets=["DEMO-1"], block=a, via="burst")
        p2 = pr(n=8, repo="o/r", url="https://github.com/o/r/pull/8", title="DEMO-2 other", ci="", review="", tickets=["DEMO-2"],
                block=None, state="MERGED", draft=True, via="ticket")
        a["prs"] = [p1]
        return {"blocks": [orch, a, b], "agent_blocks": [orch, a, b], "prs": [p1, p2], "merge": [p1], "asks": [a], "done": [b],
                "progress": [{"id": "DEMO-0", "title": "Parent", "children": [{"id": "DEMO-1", "title": "Child", "stage": "review", "pr": p1}]}],
                "at": effort.dt.datetime(2026, 12, 7, 12, 0)}

    def test_a_pr_is_the_efforts_only_when_it_can_be_traced(self):
        st = {"spawned": {"block:live": {"name": "DEMO-11", "dir": "/wt/sample", "branch": "feat/demo-11"}},
              "archived": {"block:gone": {"name": "fix-nav", "cwd": "/wt/nav"}}}  # an old record: no branch, its worktree tells
        made = effort.made_by(st, {"feat/nav": "/wt/nav", "main": "/repo"})
        self.assertEqual(made, {"feat/demo-11": "block:live", "feat/nav": "block:gone"})
        tix = effort.effort_tickets({**CFG, "tickets": ["demo-12"]}, st, [block("Orchestrator", "orchestrator")])
        self.assertEqual(tix, {"DEMO-11", "DEMO-12"})
        prs = [pr(n=n, branch=br, tickets=t) for n, br, t in
               [(1, "orch-br", []), (2, "feat/nav", []), (3, "codex/x", ["DEMO-12"]), (4, "codex/y", ["DEMO-13"])]]
        effort.owns(CFG, prs, set(made), {"orch-br"}, tix)
        self.assertEqual([p["via"] for p in prs], ["orchestrator", "burst", "ticket", None])

    def test_session_records_keep_prior_harnesses_in_order(self):
        with tempfile.TemporaryDirectory() as folder:
            cfg = {**CFG, "state": os.path.join(folder, "state.json")}
            bid = "block:a"
            old = {"session_id": "s1", "transcript_path": "/t/old.jsonl"}
            codex = {"session_id": "s2", "transcript_path": "/t/rollout.jsonl"}
            latest = {"session_id": "s3", "transcript_path": "/t/new.jsonl"}
            effort.update_state(cfg, lambda st: st["transcripts"].update({bid: old}))
            effort.record_transcript(cfg, bid, codex, kind="codex")
            effort.record_transcript(cfg, bid, codex, kind="codex")
            effort.record_transcript(cfg, bid, latest)
            st = effort.load_state(cfg)
            previous = [old, {**codex, "kind": "codex"}]
            self.assertEqual(st["transcripts"][bid], {**latest, "previous": previous})
            archived = effort.archive_entry({"id": bid}, st)
            self.assertEqual((archived["previous"], archived["transcript"]), (previous, latest["transcript_path"]))

    def test_board_json_is_effort_home(self):
        cfg = {**CFG, "state": os.path.join(tempfile.mkdtemp(), "state.json")}
        effort.record_transcript(cfg, "block:a", {"session_id": "s1", "transcript_path": "/t/s1.jsonl", "cwd": "/wt/a"})
        d = self.collected()
        d["blocks"][1]["since"] = effort.dt.datetime(2026, 12, 7, 11, 0, tzinfo=effort.dt.timezone.utc)
        with mock.patch.object(tickets, "linear_states", return_value={}):
            h = effort.json.loads(effort.json.dumps(effort.home(cfg, d)))
        self.assertEqual(set(h), KEYS["EffortHome"])
        self.assertEqual((h["host"], h["orchestrator"]), ("local", "block:Orchestrator"))
        for b in h["blocks"]:
            self.assertEqual(set(b), KEYS["Block"])
        orch, a, b = h["blocks"]
        self.assertEqual((orch["folder"], a["folder"]), (None, "repo"))  # a folder only when detached
        self.assertEqual((a["transcript"], b["transcript"]), ("/t/s1.jsonl", None))
        self.assertEqual((a["since"], b["since"]), ("2026-12-07T11:00:00+00:00", None))
        self.assertEqual((a["profile"], a["until"], a["checks"], a["ticket"]), ("backend", "green", ["pr", "green"], "DEMO-1"))
        self.assertEqual((b["profile"], b["checks"], b["unfinished"]), (None, [], None))
        p7 = a["prs"][0]
        self.assertEqual(set(p7), KEYS["PR"])
        self.assertEqual([p["draft"] for p in h["prs"]], [False, True])
        self.assertEqual((p7["state"], p7["ci"], p7["review"], p7["merge_ready"], p7["block"]),
                         ("open", "pass", "changes requested", True, "block:a"))
        p8 = h["prs"][1]
        self.assertEqual((p8["state"], p8["ci"], p8["review"], p8["merge_ready"], p8["block"]), ("merged", None, None, False, None))
        self.assertEqual([(i["kind"], i["block"]) for i in h["inbox"]], [("merge", "block:a"), ("ask", "block:a"), ("done", "block:b")])
        self.assertEqual(len({i["id"] for i in h["inbox"]}), 3)  # an ask and a merge from one block stay apart
        for i in h["inbox"]:
            self.assertEqual(set(i) - {"at", "generation"}, KEYS["InboxItem"])
        self.assertEqual([(t["id"], t["parent"], t["state"]) for t in h["tickets"]],
                         [("DEMO-0", None, ""), ("DEMO-1", "DEMO-0", "review"), ("DEMO-2", None, "")])
        self.assertEqual(h["tickets"][1]["prs"], ["https://github.com/o/r/pull/7"])
        for t in h["tickets"]:
            self.assertEqual(set(t), KEYS["Ticket"])
        self.assertTrue(h["at"].startswith("2026-12-07T12:00:00"))

    def test_codex_burst_rollout_is_found_by_its_brief_in_its_folder(self):
        root, dt = tempfile.mkdtemp(), effort.dt
        since = dt.datetime(2026, 12, 8, 15, 0, tzinfo=dt.timezone.utc)
        day = os.path.join(root, f"{since.astimezone():%Y/%m/%d}")
        os.makedirs(day)

        def rollout(name, cwd, said, at="2026-12-08T15:00:02.000Z"):
            path = os.path.join(day, f"rollout-{name}.jsonl")
            with open(path, "w") as f:
                f.write(json.dumps({"timestamp": at, "ordinal": 0, "type": "session_meta", "payload": {"id": name, "timestamp": at, "cwd": cwd}}) + "\n")
                f.write(json.dumps({"timestamp": at, "type": "response_item", "payload": {"type": "message", "role": "developer"}}) + "\n")
                f.write(json.dumps({"timestamp": at, "type": "event_msg", "payload": {"type": "item_completed", "item": {
                    "type": "UserMessage", "content": [{"type": "text", "text": said}]}}}) + "\n")
            return path
        wt = tempfile.mkdtemp()
        brief = "/state/briefs/cx.md"
        rollout("a-old", wt, f"Read {brief} and carry it out.", at="2026-12-08T14:00:00.000Z")  # the same name, burst before
        rollout("b-other", wt, "something else in the same folder")  # a second Codex in the folder
        rollout("c-elsewhere", "/elsewhere", f"Read {brief} and carry it out.")
        mine = rollout("d-mine", wt, f"You are block cx.\n\nRead {brief} and carry it out.")
        now = since + dt.timedelta(minutes=5)
        self.assertEqual(effort.find_rollout(wt, since, brief, root, now), {"session_id": "d-mine", "transcript_path": mine})
        self.assertIsNone(effort.find_rollout(wt, since, "/state/briefs/other.md", root, now))
        self.assertIsNone(effort.find_rollout(wt, since, brief, os.path.join(root, "none"), now))  # not made yet
        with open(mine, "a") as f:  # codex resume appends to the same file: still the one
            f.write(json.dumps({"type": "event_msg", "payload": {"type": "item_completed", "item": {"type": "UserMessage", "content": []}}}) + "\n")
        self.assertEqual(effort.find_rollout(wt, since, brief, root, now)["transcript_path"], mine)

        # the board records it once for a live Codex burst, with its kind; a Claude burst is left to its hook
        cfg = {**CFG, "state": os.path.join(tempfile.mkdtemp(), "state.json")}
        sp = {"kind": "codex", "brief": brief, "dir": wt, "at": since.isoformat()}
        blocks = [{"id": "block:cx", "cwd": wt, "spawn": sp}, {"id": "block:cl", "cwd": wt, "spawn": {**sp, "kind": "claude"}}]
        real = effort.find_rollout
        with mock.patch.object(effort, "find_rollout", lambda c, s, n: real(c, s, n, root, now)) as _:
            tr = effort.record_rollouts(cfg, blocks)
        self.assertEqual(tr, {"block:cx": {"session_id": "d-mine", "transcript_path": mine, "kind": "codex"}})
        self.assertEqual(effort.load_state(cfg)["transcripts"], tr)
        with mock.patch.object(effort, "find_rollout", side_effect=AssertionError("recorded: not looked up again")):
            effort.record_rollouts(cfg, blocks)
        a = effort.archive_entry({"id": "block:cx", "name": "cx"}, effort.load_state(cfg))
        self.assertEqual((a["transcript"], a["kind"]), (mine, "codex"))  # the archive keeps the path and its reader

    def test_portfolio_json_lists_every_effort_live_or_not(self):
        home = tempfile.mkdtemp()
        cdir, sdir = os.path.join(home, "efforts"), os.path.join(home, "state")
        os.makedirs(cdir)
        for name, session in (("live", "Live"), ("gone", "Gone")):
            with open(os.path.join(cdir, f"{name}.json"), "w") as f:
                effort.json.dump({"session": session, "orchestrator": "Orchestrator"}, f)
        d = self.collected()
        since = effort.dt.datetime(2026, 12, 7, 11, 0, tzinfo=effort.dt.timezone.utc)
        d["blocks"][1].update(state="working", since=since)
        d["blocks"].insert(0, block("Board", "cockpit"))

        def collect(cfg, dry=False, sid=None):
            self.assertTrue(dry)
            self.assertEqual(rexapi.SESSION.get(), "session:1")  # block ids resolve in the effort's own session
            return d
        with mock.patch.object(effort, "CONFIG_DIR", cdir), mock.patch.object(effort, "STATE_DIR", sdir), \
                mock.patch.object(burst, "GLOBAL", os.path.join(home, "burst.json")), \
                mock.patch.object(rexapi, "sessions", return_value=[{"label": "Live", "session_id": "session:1"},
                                                                    {"label": "Plain one", "session_id": "session:2"}]), \
                mock.patch.object(effort, "collect", collect), mock.patch.dict(os.environ, {"REX_BLOCK": "block:me"}), \
                mock.patch.object(effort, "engine_of", return_value="serve"):
            effort.update_state(effort.load(os.path.join(cdir, "live.json")), lambda st: st["spawned"].update({"block:a": {"name": "a"}}))
            out = effort.json.loads(effort.json.dumps(effort.portfolio()))
            self.assertEqual(os.environ.get("REX_BLOCK"), "block:me")  # the threads leave the process environment alone
        self.assertEqual([(s["name"], s["session"], s["effort"]) for s in out],
                         [("gone", "Gone", True), ("live", "Live", True), ("Plain one", "Plain one", False)])
        for s in out:
            self.assertEqual(set(s), KEYS["EffortSummary"])
        gone, live, plain = out
        self.assertEqual((plain["live"], plain["problems"], plain["needs_you"]), (True, [], 0))
        self.assertEqual((gone["live"], gone["needs_you"], gone["last_activity"], gone["orchestrator"]), (False, 0, None, None))
        self.assertEqual((live["orchestrator"], plain["orchestrator"]), ("block:Orchestrator", None))
        self.assertEqual(len(gone["problems"]), 1)
        self.assertIn("no Rex session named 'Gone'", gone["problems"][0])
        self.assertEqual((live["live"], live["problems"], live["host"]), (True, [], "local"))
        self.assertEqual((live["needs_you"], live["live_bursts"], live["merge_ready"]), (2, 1, 1))  # merge and ask need attention
        self.assertEqual([i["kind"] for i in live["inbox"]], ["merge", "ask", "done"])  # the items, for the app's notifications
        self.assertEqual((gone["inbox"], plain["inbox"]), (None, None))  # not collected: unknown, not empty
        self.assertEqual(live["last_activity"], since.isoformat())
        self.assertEqual(live["activity"], [{"id": "block:a", "name": "a", "role": "agent", "state": "working",
                                             "profile": "backend", "since": since.isoformat()}])
        self.assertEqual((gone["activity"], plain["activity"]), (None, None))

    def test_portfolio_survives_a_failing_doctor(self):
        home = tempfile.mkdtemp()
        cdir = os.path.join(home, "efforts")
        os.makedirs(cdir)
        for name in ("a", "b"):
            with open(os.path.join(cdir, f"{name}.json"), "w") as f:
                effort.json.dump({"session": name.upper()}, f)

        def doctor(cfg, *a, **kw):
            if cfg["name"] == "a":
                raise SystemExit("no Rex session named A")
            return []
        with mock.patch.object(effort, "CONFIG_DIR", cdir), mock.patch.object(effort, "STATE_DIR", os.path.join(home, "state")), \
                mock.patch.object(rexapi, "sessions", return_value=[]), mock.patch.object(effort, "doctor", doctor):
            out = effort.portfolio()
        self.assertEqual([(s["name"], s["problems"]) for s in out], [("a", ["doctor failed: no Rex session named A"]), ("b", [])])

    def test_scope_outside_any_block(self):  # the Mac app runs the CLI with no $REX_BLOCK: no caller's session
        asked = []

        def snap(**a):
            asked.append(a)
            return {"sid": "session:1"} if a["name"] == "S" else {}
        with mock.patch.object(rexapi, "snap", snap), mock.patch.dict(os.environ, {"REX_BLOCK": "", "REX_SESSION": ""}):
            self.assertRaises(RuntimeError, rexapi.session_id, "")
            self.assertRaises(SystemExit, rexapi.session_id, "Gone")
            self.assertEqual(cli.scope({"session": "S"}), "session:1")
            self.assertEqual(os.environ.get("REX_SESSION"), "session:1")
        self.assertEqual(len(asked), 3)  # one rex process per lookup: scope finds both sessions in one
        self.assertEqual(asked[-1], {"name": "S", "block": "", "session": ""})

    def test_scope_in_the_efforts_own_session_keeps_the_block(self):
        with mock.patch.object(rexapi, "snap", return_value={"sid": "session:1", "here": "session:1"}), \
                mock.patch.dict(os.environ, {"REX_BLOCK": "block:me", "REX_SESSION": ""}):
            self.assertEqual(cli.scope({"session": "S"}), "session:1")
            self.assertEqual((os.environ["REX_BLOCK"], os.environ["REX_SESSION"]), ("block:me", ""))

    def test_doctor_json(self):
        cfg = {**CFG, "_path": "/nowhere.json"}
        with mock.patch.object(effort, "doctor", return_value=["no Board window: rex-effort open"]), \
                mock.patch.object(effort, "load", return_value=cfg), mock.patch.object(cli, "scope"), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            cli.main(["doctor", "--json"])  # exit 0: the problems are data
        self.assertEqual(effort.json.loads(out.getvalue()), {"problems": ["no Board window: rex-effort open"]})

    def cli_json(self, *argv, **patches):
        cfg = {**CFG, "_path": "/nowhere.json"}
        with mock.patch.object(effort, "load", return_value=cfg), mock.patch.object(cli, "scope"), \
                mock.patch.multiple(effort, **patches), mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            cli.main(list(argv))
        return effort.json.loads(out.getvalue())

    def test_settings_sweep_and_retire_json(self):
        row = {"area": "Effort", "key": "ticket", "value": "x", "source": "built-in", "problem": ""}
        got = self.cli_json("settings", "--json", settings=lambda cfg: [row, {**row, "key": "since_days"}])
        self.assertEqual(got, [row, {**row, "key": "since_days"}])
        for r in got:
            self.assertEqual(set(r), KEYS["SettingRow"])
        d = {"retire": [block("old")]}
        sweeps = []
        self.assertEqual(self.cli_json("sweep", "--json", collect=lambda cfg, dry, sid: d,
                                       sweep=lambda cfg, d, dry, skip, got=None: sweeps.append(dry) or ["would retire old"]), ["would retire old"])
        self.assertEqual(sweeps, [True])  # no --yes: dry
        self.assertEqual(self.cli_json("retire", "--json", collect=lambda cfg, dry, sid: d, retire=mock.Mock()), ["would retire old"])
        self.assertEqual(self.cli_json("retire", "--json", collect=lambda cfg, dry, sid: {"retire": []}), [])

    def test_file_only_commands_skip_scope(self):  # settings / profiles / prompt / note never talk to Rex: no `rex ls` + `whoami`
        cfg = {**CFG, "_path": "/nowhere.json"}
        cfg["state"] = os.path.join(tempfile.mkdtemp(), "state.json")
        for argv, called in ((["settings", "--json"], False), (["profiles", "--json"], False), (["note", "--json"], False), (["config"], True)):
            with mock.patch.object(effort, "load", return_value=cfg), mock.patch.object(cli, "scope") as sc, \
                    mock.patch.object(effort, "settings", return_value=[]), mock.patch.object(burst, "profiles", return_value=[]), \
                    mock.patch("sys.stdout", new_callable=io.StringIO):
                cli.main(argv)
            self.assertEqual(sc.called, called, argv)

    def test_archived_asks_rex_for_block_ids_only(self):
        calls = []
        def api(sid, method, **args):
            calls.append(method)
            return {"blocks": [{"block_id": "block:live", "creator_name": "x"}]}
        got = []
        cfg = {**CFG, "_path": "/nowhere.json"}
        for sid in ("session:1", None):  # None: its session is gone
            with mock.patch.object(effort, "load", return_value=cfg), mock.patch.object(cli, "scope", return_value=sid), \
                    mock.patch.object(rexapi, "api", api), mock.patch.object(rexapi, "blocks", side_effect=AssertionError("no fan-out")), \
                    mock.patch.object(effort, "archived", lambda cfg, live: got.append(live) or []), \
                    mock.patch("sys.stdout", new_callable=io.StringIO):
                cli.main(["archived", "--json"])
        self.assertEqual((calls, got), (["session.list_blocks"], [{"block:live"}, set()]))

    def test_profiles_json_with_sources(self):
        path = os.path.join(tempfile.mkdtemp(), "burst.json")
        burst.load({}, path)
        effort.config_edit(path, "profiles.ui.model", "m-global")
        effort.config_edit(path, "default", "ui")
        cfg = {"burst": {"profiles": {"ui": {"effort": "low", "until": "nowhere"}, "mine": {"agent": "codex", "place": "dir"}}}}
        out = {p["name"]: p for p in effort.json.loads(effort.json.dumps(burst.profiles(cfg, path)))}
        for p in out.values():
            self.assertEqual(set(p), KEYS["Profile"])
        ui, mine, rec = out["ui"], out["mine"], out["recorder"]
        self.assertEqual((ui["default"], ui["model"], ui["effort"], ui["until"]), (True, "m-global", "low", "nowhere"))
        self.assertEqual(ui["source"], {"model": "global", "effort": "effort", "until": "effort", "default": "global"})
        self.assertIn("--model m-global", ui["command"])
        self.assertEqual((mine["agent"], mine["command"], mine["until"], mine["place"], mine["model"]),
                         ("codex", "codex --dangerously-bypass-approvals-and-sandbox", "report", "dir", None))
        self.assertEqual((ui["kind"], mine["kind"], rec["kind"]), ("claude", "codex", "claude"))
        self.assertEqual(mine["source"], {"agent": "effort", "place": "effort", "default": "global"})
        self.assertEqual((rec["agent"], rec["dir"], rec["shared"], rec["skills"], out["backend"]["default"]), ("claude-lean", "~/.rex-effort/proofs", True, [], False))
        self.assertEqual((ui["prompt"], mine["prompt"]), ("ui.md", None))

    def test_prompt_edit_shadows_and_resets_the_starter(self):
        path = os.path.join(tempfile.mkdtemp(), "burst.json")
        conf = burst.load({}, path)
        info = burst.prompt_info(conf, "ui.md")
        self.assertEqual(set(info), KEYS["PromptFile"])
        self.assertEqual((info["source"], info["builtin"]), ("built-in", True))
        self.assertEqual(info["text"], burst.prompt_file(None, "ui.md"))
        burst.write_prompt(conf, "ui.md", "mine")
        info = burst.prompt_info(conf, "ui.md")
        self.assertEqual((info["source"], info["text"], info["path"]), ("global", "mine", os.path.join(conf["_home"], "prompts", "ui.md")))
        burst.write_prompt(conf, "ui.md")  # reset: the starter's again
        self.assertEqual(burst.prompt_info(conf, "ui.md")["source"], "built-in")
        new = burst.prompt_info(conf, "new.md")  # not written yet: empty, and where it would go
        self.assertEqual((new["text"], new["source"], new["builtin"]), ("", "global", False))
        burst.write_prompt(conf, "new.md", "hello\n\n")
        self.assertEqual(burst.prompt_file(conf, "new.md"), "hello")
        with self.assertRaises(SystemExit):  # nothing built in to go back to: never delete the user's only copy
            burst.write_prompt(conf, "new.md")
        self.assertEqual(burst.prompt_file(conf, "new.md"), "hello")

    def test_prompt_refuses_paths_no_profile_names(self):
        d = tempfile.mkdtemp()
        path, secret, mine = os.path.join(d, "burst.json"), os.path.join(d, "secret"), os.path.join(d, "mine.md")
        for f, text in ((secret, "key"), (mine, "my prompt")):
            with open(f, "w") as fh:
                fh.write(text)
        conf = burst.load({"burst": {"profiles": {"x": {"prompt": mine}}}}, path)
        self.assertEqual(burst.prompt_info(conf, "ui.md")["source"], "built-in")  # a bare name
        self.assertEqual(burst.prompt_info(conf, mine)["text"], "my prompt")  # the path a profile names
        burst.write_prompt(conf, mine, "edited")
        self.assertEqual(burst.prompt_file(conf, mine), "edited")
        for bad in (secret, "../secret", "./x.md", "~/x.md", "~root", "-x", "sub/x.md", ""):
            with self.assertRaises(SystemExit, msg=bad):
                burst.prompt_info(conf, bad)
            with self.assertRaises(SystemExit, msg=bad):
                burst.write_prompt(conf, bad, "pwned")
        with open(secret) as fh:
            self.assertEqual(fh.read(), "key")


class Archive(unittest.TestCase):
    def cfg(self):
        root = tempfile.mkdtemp()
        return {**CFG, "_path": "/e.json", "state": os.path.join(root, "state.json"), "archive": os.path.join(root, "archive")}

    def rex(self, calls):
        def rex(*a):
            calls.append(a)
            return "screen text\n" if a[0] == "capture" else ""
        return rex

    def test_retire_closes_the_block_and_keeps_its_chat(self):
        cfg = self.cfg()
        report = os.path.join(tempfile.mkdtemp(), "a.md")
        open(report, "w").close()
        effort.record_transcript(cfg, "block:a", {"session_id": "s1", "transcript_path": "/t/s1.jsonl"})
        effort.update_state(cfg, lambda st: st["spawned"].__setitem__("block:a", {"name": "a", "dir": "/wt/a", "report": report,
                                                                                   "profile": "ui", "task": "fix it"}))
        a = block("a", cwd="/wt/a", placed=False, nblocks=0, window=None,
                  prs=[{"repo": "o/r", "n": 7, "url": "https://github.com/o/r/pull/7", "state": "MERGED"}])
        sh = block("sh", "shell", cwd="/tmp", placed=True, nblocks=1, window="w1")
        calls = []
        with mock.patch.object(rexapi, "rex", self.rex(calls)):
            effort.retire(cfg, a)
            effort.retire(cfg, sh)
        self.assertIn(("block", "close", "block:a"), calls)
        self.assertIn(("window", "close", "w1"), calls)  # the only block of its window: the window goes
        arch = effort.archived(cfg)
        self.assertEqual([x["closed_at"] for x in arch], sorted((x["closed_at"] for x in arch), reverse=True))  # newest first
        got = {x["name"]: x for x in arch}
        for x in arch:
            self.assertEqual(set(x), KEYS["ArchivedBlock"])
        self.assertEqual((got["a"]["transcript"], got["a"]["report"], got["a"]["profile"], got["a"]["task"]), ("/t/s1.jsonl", report, "ui", "fix it"))
        self.assertEqual(got["a"]["prs"], [{"repo": "o/r", "n": 7, "url": "https://github.com/o/r/pull/7", "state": "merged"}])
        self.assertEqual((got["sh"]["role"], got["sh"]["transcript"], got["sh"]["profile"]), ("shell", None, None))
        with open(got["sh"]["screen"]) as f:
            self.assertEqual(f.read(), "screen text\n")

    def test_sweep_keeps_a_forgotten_burst_in_the_archive(self):
        cfg = self.cfg()
        effort.record_transcript(cfg, "block:dead", {"session_id": "s", "transcript_path": "/t/dead.jsonl"})
        effort.update_state(cfg, lambda st: st["spawned"].__setitem__("block:dead", {"name": "dead", "dir": "/nowhere"}))
        with mock.patch.object(gitinfo, "repo_of", return_value=(None, None)):
            out = effort.sweep(cfg, {"retire": [], "blocks": []}, dry=False)
        self.assertEqual(out, ["forget 1 finished burst: dead"])
        st = effort.load_state(cfg)
        self.assertEqual((st["spawned"], st["transcripts"]), ({}, {}))
        self.assertEqual((st["archived"]["block:dead"]["name"], st["archived"]["block:dead"]["transcript"]), ("dead", "/t/dead.jsonl"))

    def test_sweep_names_a_reused_branch_once(self):
        cfg = self.cfg()
        prs = [{"state": "MERGED", "branch": "b", "n": n, "head": f"h{n}"} for n in (1, 2, 3)]
        git = lambda *a: "h2\n" if a[3] == "rev-parse" else ""
        with mock.patch.object(gitinfo, "repo_of", return_value=("/main", "o/r")), \
                mock.patch.object(gitinfo, "worktrees", return_value={"b": "/wt/b"}), \
                mock.patch.object(gitinfo, "prs", return_value=prs), mock.patch.object(rexapi, "run", git), \
                mock.patch.object(effort, "within", lambda path, tip, head: tip == head):
            out = effort.sweep(cfg, {"retire": [], "blocks": [block("x", cwd="/main")]}, dry=True)
        self.assertEqual(out, ["would remove /wt/b and branch b (#3 merged)"])
        with mock.patch.object(gitinfo, "repo_of", return_value=("/main", "o/r")), \
                mock.patch.object(gitinfo, "worktrees", return_value={"b": "/wt/b"}), \
                mock.patch.object(gitinfo, "prs", return_value=prs), mock.patch.object(rexapi, "run", git), \
                mock.patch.object(effort, "within", lambda path, tip, head: tip == head):
            effort.update_state(cfg, lambda st: st["spawned"].update({"block:x1": {"name": "x1", "dir": "/nowhere"}, "block:x2": {"name": "x2", "dir": "/nowhere"}}))
            out = effort.sweep(cfg, {"retire": [block("r1"), block("r2")], "blocks": [block("x", cwd="/main")]}, dry=True,
                               skip=["/wt/b", "r2", "x2"])
        self.assertEqual(out, ["would retire r1", "would forget 1 finished burst: x1"])

    def test_archived_lists_a_burst_closed_outside_rex_effort(self):
        cfg = self.cfg()
        effort.update_state(cfg, lambda st: st["spawned"].update({
            "block:gone": {"name": "DEMO-11", "dir": "/wt/demo-11", "at": "2026-12-07T18:23:57+00:00"},
            "block:live": {"name": "live", "dir": "/wt/live", "at": "2026-12-07T18:00:00+00:00"}}))
        self.assertEqual(effort.archived(cfg), [])  # no live ids known: nothing guessed
        arch = effort.archived(cfg, {"block:live"})
        self.assertEqual([(a["id"], a["name"], a["cwd"]) for a in arch], [("block:gone", "DEMO-11", "/wt/demo-11")])
        self.assertTrue(arch[0]["closed_at"].startswith("2026-12-07T18:23:57"))
        self.assertEqual(effort.load_state(cfg)["archived"], {})  # read only

    def test_retire_block_refuses_the_orchestrator(self):
        orch, sh = block("Orchestrator", "orchestrator"), block("sh", "shell")
        d = {"blocks": [block("Board", "cockpit"), orch, sh]}
        retired = []
        with mock.patch.object(effort, "load", return_value=self.cfg()), mock.patch.object(cli, "scope"), \
                mock.patch.object(effort, "collect", return_value=d), mock.patch.object(effort, "retire", lambda cfg, b: retired.append(b) or "/a.txt"), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            cli.main(["retire", "sh", "--json"])
            self.assertEqual(effort.json.loads(out.getvalue()), ["retired sh → /a.txt"])
            for name in ("Orchestrator", "Board"):
                with self.assertRaises(SystemExit):
                    cli.main(["retire", name])
        self.assertEqual(retired, [sh])

    def test_archive_an_effort_whose_session_is_gone(self):
        cfg = self.cfg()
        effort.update_state(cfg, lambda st: st["spawned"].update({"block:x": {"name": "BURST-1", "dir": "/nowhere"}}))
        d = {"sid": None, "blocks": []}
        with mock.patch.object(rexapi, "run", side_effect=RuntimeError):
            self.assertEqual(effort.close_effort(cfg, d, dry=True), ["would file 1 burst whose block is already gone: BURST-1",
                                                                     "would mark it archived (its Rex session is already gone)"])
            effort.close_effort(cfg, d, dry=False)
        effort.end_session(d)  # no session: nothing to kill
        st = effort.load_state(cfg)
        self.assertTrue(st["closed"])
        self.assertEqual(st["archived"]["block:x"]["name"], "BURST-1")

    def test_orchestrator_only_jj_archive_warns_once_for_its_workspace(self):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, ".jj", "repo"))
            os.makedirs(os.path.join(root, "src"))
            cfg = self.cfg()
            lead = block("Lead", "orchestrator", cwd=os.path.join(root, "src"))
            lines = effort.close_effort(cfg, {"blocks": [lead]}, dry=True)
            self.assertEqual([line for line in lines if "Live changes unchecked" in line],
                             [f"Live changes unchecked in jj workspace Lead ({os.path.realpath(root)})."])

    def test_close_previews_then_archives_everything_and_kills_last(self):
        cfg = self.cfg()
        effort.update_state(cfg, lambda st: st["spawned"].update({"block:a": {"name": "a", "dir": "/wt/a"}, "block:b": {"name": "b", "dir": "/wt/b"}}))
        d = {"sid": "session:S", "blocks": [block("Board", "cockpit"), block("Orchestrator", "orchestrator"), block("a")]}
        git = lambda *a: " M x.py\n?? new.txt\n" if a[2] == "/wt/a" else ""
        with mock.patch.object(rexapi, "run", git):
            lines = effort.close_effort(cfg, d, dry=True)
        self.assertEqual(lines, ["uncommitted in a (/wt/a): M x.py", "uncommitted in a (/wt/a): ?? new.txt",
                                 "would close Orchestrator (orchestrator)", "would close a (agent)",
                                 "would file 1 burst whose block is already gone: b",
                                 "would write the final handoff", "would kill the Rex session S"])
        self.assertEqual(effort.load_state(cfg)["archived"], {})  # dry: nothing changed
        order = []
        with mock.patch.object(effort, "load", return_value=cfg), mock.patch.object(cli, "scope"), \
                mock.patch.object(effort, "collect", return_value=d), mock.patch.object(rexapi, "run", git), \
                mock.patch.object(effort, "handoff", lambda cfg, d: order.append("handoff")), \
                mock.patch.object(rexapi, "rex", lambda *a: order.append(a[:2]) or ""), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            cli.main(["close", "--yes", "--json"])
        self.assertEqual(effort.json.loads(out.getvalue())[-1], "kill the Rex session S")
        self.assertEqual(order, ["handoff", ("capture", "-b"), ("capture", "-b"), ("session", "kill")])
        st = effort.load_state(cfg)
        self.assertEqual(sorted(st["archived"]), ["block:Orchestrator", "block:a", "block:b"])  # b: its block was gone, filed too
        self.assertTrue(st["closed"])
        self.assertEqual(effort.diagnose(cfg, set(), [], st, [], []), [])  # a closed effort's session is meant to be gone


class HandoffNotes(unittest.TestCase):
    def cfg(self):
        return {**CFG, "_path": "/e.json", "state": os.path.join(tempfile.mkdtemp(), "state.json")}

    def run_cli(self, cfg, *argv, live=True):
        sid = (lambda name: "session:1") if live else mock.Mock(side_effect=SystemExit("no Rex session named S"))
        with mock.patch.object(effort, "load", return_value=cfg), mock.patch.object(cli, "scope"), \
                mock.patch.object(rexapi, "session_id", sid), mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            cli.main(list(argv))
        return effort.json.loads(out.getvalue())

    def test_notes_json_newest_first_and_add(self):
        cfg = self.cfg()
        self.assertEqual(self.run_cli(cfg, "note", "--json"), [])
        self.run_cli(cfg, "note", "first", "--json")
        got = self.run_cli(cfg, "note", "second\nline", "--json")
        self.assertEqual([(n["n"], n["text"]) for n in got], [(2, "second\nline"), (1, "first")])
        for n in got:
            self.assertEqual(set(n), KEYS["Note"])
            self.assertRegex(n["at"], r"^\d{4}-\d\d-\d\d \d\d:\d\d$")
        self.assertEqual(effort.notes_json(["no date here"]), [{"n": 1, "at": None, "text": "no date here"}])

    def test_handoff_json_live_then_final(self):
        cfg = self.cfg()
        with mock.patch.object(effort, "handoff", return_value="# Handoff: S\n"):
            got = self.run_cli(cfg, "handoff", "--json")
        self.assertEqual(set(got), KEYS["Handoff"])
        self.assertEqual((got["text"], got["final"]), ("# Handoff: S\n", False))
        gone = self.run_cli(cfg, "handoff", "--json", live=False)  # never written: empty, no time
        self.assertEqual((gone["text"], gone["at"], gone["final"]), ("", None, True))
        with open(os.path.join(os.path.dirname(cfg["state"]), "handoff.md"), "w") as f:
            f.write("# Handoff: final\n")
        with mock.patch.object(effort, "collect", side_effect=AssertionError("a gone session is not collected")):
            gone = self.run_cli(cfg, "handoff", "--json", live=False)
        self.assertEqual((gone["text"], gone["final"]), ("# Handoff: final\n", True))
        self.assertTrue(gone["at"])

    def test_new_problem(self):
        d = tempfile.mkdtemp()
        ok = lambda name: effort.new_problem(name, d, {"Mac app"}, {"Mac-app": "Mac app", "old": "Old one"})
        self.assertIsNone(ok("Payments v2"))
        for bad in ("", " lead", "a/b", "../x", "-flag", ".hidden", "x" * 65, "tab\there"):
            self.assertIn("a name is", ok(bad), bad)
        self.assertIn("Rex session", ok("Mac app"))
        self.assertIn("effort named", ok("Mac-app"))  # its config name
        self.assertIn("effort named", ok("Old one"))  # an archived effort's session label
        self.assertIn("not a directory", effort.new_problem("n", os.path.join(d, "missing"), set(), {}))

    def test_new_json_with_a_harness_model_and_effort(self):
        home, repo = tempfile.mkdtemp(), tempfile.mkdtemp()
        calls = []
        with mock.patch.object(effort, "CONFIG_DIR", home), mock.patch.object(rexapi, "sessions", return_value=[]), \
                mock.patch.object(rexapi, "rex", lambda *a: calls.append(a) or ""), \
                mock.patch.object(burst, "load", return_value=burst.STARTER), \
                mock.patch.object(cli, "open_board", lambda cfg: calls.append(("board", cfg["session"]))), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            cli.main(["new", "Pay v2", "--repo", repo, "--agent", "codex", "--model", "gpt-test", "--effort-level", "high", "--json"])
        got = effort.json.loads(out.getvalue())
        self.assertEqual(set(got), KEYS["NewEffort"])
        self.assertEqual((got["name"], got["session"]), ("Pay-v2", "Pay v2"))
        made = effort.json.loads(calls[0][3])
        opts = made["initial_windows"][0]["layout"]["block"]["options"]
        # the codex harness of burst.json: its cmd, then --model and its effort fragment, as a burst builds them
        codex = ["codex", "--dangerously-bypass-approvals-and-sandbox", "--model", "gpt-test", "-c", "model_reasoning_effort=high"]
        self.assertEqual((made["label"], opts["command"], opts["cwd"]), ("Pay v2", effort.supervisor.command(codex), os.path.realpath(repo)))
        self.assertEqual(len(calls), 1)  # no Board window: serve is the engine (board_window opens one)
        with open(got["path"]) as f:
            saved = effort.json.load(f)
        self.assertEqual((saved["orchestrator"], saved["agent_cmd"]), ("Orchestrator", "codex"))
        calls.clear()
        with mock.patch.object(effort, "CONFIG_DIR", home), mock.patch.object(rexapi, "sessions", return_value=[]), \
                mock.patch.object(rexapi, "rex", lambda *a: calls.append(a) or ""), \
                mock.patch.object(burst, "load", return_value=burst.STARTER), mock.patch("sys.stdout", new_callable=io.StringIO):
            cli.main(["new", "Pay v3", "--repo", repo, "--json"])  # no --agent: the claude harness, its own default model
        made = effort.json.loads(calls[0][3])
        self.assertEqual(made["initial_windows"][0]["layout"]["block"]["options"]["command"],
                         effort.supervisor.command(["claude", "--dangerously-skip-permissions"]))
        with self.assertRaises(SystemExit):
            with mock.patch("sys.stderr", new_callable=io.StringIO):
                cli.main(["new", "Pay v4", "--repo", repo, "--profile", "ui"])  # an orchestrator is not a burst profile
        with mock.patch.object(effort, "CONFIG_DIR", home), mock.patch.object(rexapi, "sessions", return_value=[]), \
                mock.patch.object(rexapi, "rex", side_effect=AssertionError("nothing made")):
            with self.assertRaises(SystemExit):
                cli.main(["new", "Pay v2", "--repo", repo, "--json"])  # its config exists


class ActionLog(unittest.TestCase):
    """Every action is appended to the effort's action log (the Mac app's chat cards), whatever the command printed."""

    def cfg(self):
        return {**CFG, "_path": "/e.json", "name": "e", "state": os.path.join(tempfile.mkdtemp(), "state.json")}

    def run_cli(self, cfg, *argv, env=None, **patches):
        """Every line printed, and the actions logged (at and by left out)."""
        patches.setdefault("STATE_DIR", effort.STATE_DIR)
        before = len(effort.actions(cfg))
        with mock.patch.object(effort, "load", return_value=cfg), mock.patch.object(cli, "scope"), \
                mock.patch.multiple(effort, **patches), mock.patch("sys.stdout", new_callable=io.StringIO) as out, \
                mock.patch.dict(os.environ, env or {"REX_BLOCK": "block:orch"}):
            cli.main(list(argv))
        acts = effort.actions(cfg)[before:]
        for a in acts:
            self.assertEqual(a.pop("by"), (env or {}).get("REX_BLOCK", "block:orch") or (env or {}).get("REX_EFFORT_BY"))
            self.assertRegex(a.pop("at"), r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+00:00$")
        return out.getvalue().splitlines(), acts

    def test_line_is_one_line_under_the_cap_and_says_when_cut(self):
        cfg = self.cfg()
        line = effort.action_json(cfg, "send", at="t", by="block:o", block="block:a", name="a", text="two\nlines")
        self.assertEqual(line.count("\n"), 0)
        self.assertEqual(json.loads(line), {"action": "send", "effort": "e", "at": "t", "by": "block:o", "block": "block:a", "name": "a", "text": "two\nlines"})
        long = effort.action_json(cfg, "sweep", kept=[{"path": f"/wt/{i}", "reason": "x" * 300} for i in range(200)], text="é" * 5000)
        self.assertLess(len(long.encode()), effort.LINE_MAX)
        got = json.loads(long)
        self.assertTrue(got["cut"])
        self.assertTrue(got["text"].startswith("é") and got["text"].endswith("…"))
        self.assertNotIn("cut", json.loads(line))

    def test_by_is_the_block_else_who_ran_it(self):
        cfg = self.cfg()
        with mock.patch.dict(os.environ, {"REX_BLOCK": "block:o", "REX_EFFORT_BY": "app"}):
            effort.record(cfg, "note", text="a")
            effort.record(cfg, "retire", by="board", block="block:x", name="x")
        with mock.patch.dict(os.environ, {"REX_EFFORT_BY": "app"}):
            os.environ.pop("REX_BLOCK", None)
            effort.record(cfg, "note", text="b")
            os.environ.pop("REX_EFFORT_BY")
            effort.record(cfg, "note", text="c")
        self.assertEqual([a["by"] for a in effort.actions(cfg)], ["block:o", "board", "app", None])

    def test_bounded_two_files_and_garbage_skipped(self):
        cfg = self.cfg()
        with mock.patch.object(effort, "ACTIONS_MAX", 2000):
            for i in range(100):
                effort.record(cfg, "note", text=f"n{i}")
        path = effort.actions_path(cfg)
        older = path.replace(".jsonl", ".1.jsonl")
        self.assertEqual(sorted(os.listdir(os.path.dirname(path))), ["actions.1.jsonl", "actions.jsonl", "actions.jsonl.lock"])
        self.assertLess(os.path.getsize(path), 2000 + effort.LINE_MAX)
        self.assertLess(os.path.getsize(older), 2000 + effort.LINE_MAX)
        with open(path, "a") as f:
            f.write('{"cut off\n["x"]\n')
        got = [a["text"] for a in effort.actions(cfg, n=1000)]
        self.assertEqual(got[-1], "n99")  # the newest kept, in order, nothing but actions
        self.assertEqual(got, [f"n{i}" for i in range(100 - len(got), 100)])
        self.assertEqual(len(effort.actions(cfg, n=5)), 5)

    def test_several_writers_lose_no_line(self):
        cfg = self.cfg()
        code = ("import sys; from rex_effort import effort; cfg = {'name': 'e', 'state': sys.argv[1]}\n"
                "for i in range(40): effort.record(cfg, 'note', text=sys.argv[2] + str(i) + 'x' * 500)")
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        ps = [subprocess.Popen([sys.executable, "-c", code, cfg["state"], f"w{w}-"], cwd=root) for w in range(4)]
        self.assertEqual([p.wait() for p in ps], [0] * 4)
        got = effort.actions(cfg, n=1000)
        self.assertEqual(len(got), 160)  # 160 lines of ~600 bytes: under ACTIONS_MAX, all in one file
        for w in range(4):
            self.assertEqual([a["text"][:6].rstrip("x") for a in got if a["text"].startswith(f"w{w}-")][:3], [f"w{w}-0", f"w{w}-1", f"w{w}-2"])

    def test_send_whatever_it_printed(self):
        bl = [block("a")]
        with mock.patch.object(rexapi, "session_id", return_value="session:1"), \
                mock.patch.object(rexapi, "blocks", return_value=(None, bl)), mock.patch.object(rexapi, "type_into"):
            lines, acts = self.run_cli(self.cfg(), "send", "a", "go on")
        self.assertEqual(lines, ["sent to a"])  # no machine line in the output
        self.assertEqual(acts, [{"action": "send", "effort": "e", "block": "block:a", "name": "a", "text": "go on"}])

    def test_retire_one_and_a_preview_is_no_action(self):
        d = {"blocks": [block("sh", "shell")], "retire": [block("x"), block("y")]}
        _, acts = self.run_cli(self.cfg(), "retire", "--json", "sh", collect=lambda cfg, sid, dry: d, retire=lambda cfg, b: "/s.txt",
                               env={"REX_EFFORT_BY": "app", "REX_BLOCK": ""})
        self.assertEqual(acts, [{"action": "retire", "effort": "e", "block": "block:sh", "name": "sh", "screen": "/s.txt"}])  # --json too
        cfg = self.cfg()
        lines, acts = self.run_cli(cfg, "retire", collect=lambda cfg, sid, dry: d, retire=mock.Mock(side_effect=AssertionError))
        self.assertEqual((lines, acts), (["would retire x", "would retire y"], []))
        _, acts = self.run_cli(cfg, "retire", "--yes", collect=lambda cfg, sid, dry: d, retire=lambda cfg, b: f"/{b['name']}.txt")
        self.assertEqual([(a["name"], a["screen"]) for a in acts], [("x", "/x.txt"), ("y", "/y.txt")])

    def test_sweep_says_what_it_retired_removed_kept_and_forgot(self):
        cfg = self.cfg()
        effort.update_state(cfg, lambda st: st["spawned"].update({"block:gone": {"name": "gone", "dir": "/nowhere"}}))
        prs = [{"state": "MERGED", "branch": "b", "n": 3, "head": "h"}, {"state": "MERGED", "branch": "c", "n": 4, "head": "h"}]
        git = lambda *a: "h\n" if a[3] == "rev-parse" else (" M x\n" if a[3] == "status" and a[2] == "/wt/c" else "")
        d = lambda cfg, sid, dry: {"retire": [block("r")], "blocks": [block("x", cwd="/main"), block("r", cwd="/wt/r")]}
        with mock.patch.object(gitinfo, "repo_of", return_value=("/main", "o/r")), \
                mock.patch.object(gitinfo, "worktrees", return_value={"b": "/wt/b", "c": "/wt/c"}), \
                mock.patch.object(gitinfo, "prs", return_value=prs), mock.patch.object(rexapi, "run", git), \
                mock.patch.object(effort, "within", return_value=True):
            _, acts = self.run_cli(cfg, "sweep", collect=d)
            self.assertEqual(acts, [])  # a preview
            _, acts = self.run_cli(cfg, "sweep", "--yes", "--json", collect=d, retire=lambda cfg, b: "/s.txt")
        self.assertEqual(acts, [{"action": "sweep", "effort": "e",
                                 "retired": [{"block": "block:r", "name": "r"}],
                                 "removed": [{"path": "/wt/b", "branch": "b", "pr": 3}],
                                 "kept": [{"path": "/wt/c", "reason": "it has uncommitted changes"}],
                                 "forgotten": [{"block": "block:gone", "name": "gone"}]}])

    def test_note_and_archive(self):
        cfg = self.cfg()
        _, acts = self.run_cli(cfg, "note", "ship it", "--json")
        self.assertEqual(acts, [{"action": "note", "effort": "e", "text": "ship it"}])
        _, acts = self.run_cli(cfg, "note")  # only reads: no action
        self.assertEqual(acts, [])
        _, acts = self.run_cli(cfg, "note", "--clear", "1")
        self.assertEqual(acts, [{"action": "note", "effort": "e", "cleared": 1}])
        d = {"sid": "session:S", "blocks": [block("Board", "cockpit"), block("a")]}
        _, acts = self.run_cli(cfg, "archive", collect=lambda cfg, sid, dry: d, close_effort=lambda cfg, d, dry: ["would close a (agent)"])
        self.assertEqual(acts, [])
        _, acts = self.run_cli(cfg, "archive", "--yes", collect=lambda cfg, sid, dry: d, close_effort=lambda cfg, d, dry: ["closed a"],
                               end_session=lambda d: None)
        self.assertEqual(acts, [{"action": "archive", "effort": "e", "session": "S", "closed": [{"block": "block:a", "name": "a"}]}])

    def test_burst_reads_the_burst_record(self):
        cfg = self.cfg()

        def spawn(cfg, conf, p, name, **kw):
            effort.update_state(cfg, lambda st: st["spawned"].update({"block:n": {
                "name": name, "dir": "/wt/n", "brief": "/b/n.md", "report": "/r/n.md", "task": "do", "profile": "backend", "branch": "n",
                "kind": "codex"}}))
            return f"repo/{name} block:n"
        lines, acts = self.run_cli(cfg, "burst", "do", "--name", "n", "--agent", "my-codex", spawn=spawn)  # its kind first
        self.assertEqual(lines, ["repo/n block:n"])
        self.assertEqual(acts, [{"action": "burst", "effort": "e", "block": "block:n", "name": "n", "profile": "backend", "harness": "codex",
                                 "branch": "n", "dir": "/wt/n", "brief": "/b/n.md", "report": "/r/n.md", "task": "do"}])

    def test_new_goes_to_the_effort_it_was_made_from(self):
        home, repo, sdir = tempfile.mkdtemp(), tempfile.mkdtemp(), tempfile.mkdtemp()
        here = self.cfg()
        real_load = effort.load
        with mock.patch.object(effort, "CONFIG_DIR", home), mock.patch.object(effort, "STATE_DIR", sdir), \
                mock.patch.object(rexapi, "sessions", return_value=[]), \
                mock.patch.object(rexapi, "rex", return_value=""), mock.patch.object(cli, "scope"), \
                mock.patch.object(cli, "open_board", return_value="Board window w"), \
                mock.patch.object(effort, "load", lambda spec="": here if spec == "" else real_load(spec)), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            with mock.patch.dict(os.environ, {"REX_BLOCK": "block:orch"}):
                cli.main(["new", "Pay v2", "--repo", repo])
            with mock.patch.dict(os.environ, {"REX_EFFORT_BY": "app"}):
                os.environ.pop("REX_BLOCK", None)
                cli.main(["new", "Pay v3", "--repo", repo, "--json"])
            made = real_load(os.path.join(home, "Pay-v3.json"))
        self.assertTrue(out.getvalue().splitlines()[0].endswith("Pay-v2.json"))
        [got] = effort.actions(here)
        self.assertEqual((got["action"], got["effort"], got["session"], got["repo"], got["by"]), ("new", "Pay-v2", "Pay v2", os.path.realpath(repo), "block:orch"))  # the new effort, in the log of the one it came from
        self.assertTrue(got["path"].endswith("Pay-v2.json"))
        [got] = effort.actions(made)  # from the app: in the new effort's own log
        self.assertEqual((got["effort"], got["session"], got["by"]), ("Pay-v3", "Pay v3", "app"))


class OneSnapshot(unittest.TestCase):
    """collect asks Rex in one process and git once per checkout (perf audit Q8)."""

    def test_blocks_come_from_one_rex_process(self):
        with open(os.path.join(os.path.dirname(__file__), "fixtures", "rex-snapshot.json")) as fixture:
            snap = effort.json.load(fixture)
        calls = []

        def rex(*a):
            calls.append(a)
            return effort.json.dumps(snap)
        with mock.patch.object(rexapi, "rex", rex):
            view, bl = rexapi.blocks("session:1")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][:2], ("do", rexapi.SNAP))
        self.assertEqual(effort.json.loads(calls[0][-1]), {"sid": "session:1"})
        a, b, c = bl
        self.assertEqual((c["name"], c["state"], c["cwd"]), ("Work", "blocked", "/w/c"))
        self.assertEqual((a["name"], a["folder"], a["window"], a["wlabel"], a["nblocks"], a["placed"]), ("a", "Agents", "w1", "Work", 2, True))
        self.assertEqual((a["state"], a["app"], a["cwd"], a["proc"], a["pid"], a["screen_done"], a["question"]), ("idle", "claude", "/w/a", "claude", 7, "/r.md", "ready?"))
        self.assertEqual(a["ports"], [3000, 5175])  # TCP below the ephemeral range, once each
        self.assertEqual((b["name"], b["placed"], b["state"], b["cwd"], b["ports"], b["screen"]), ("block:b"[-8:], False, "", "", [], ""))

    def test_jj_secondary_uses_its_own_boundary_and_shared_origin(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.realpath(tmp)
            main, second = os.path.join(root, "main"), os.path.join(root, "secondary")
            for path in (".git", "main/.jj/repo", "secondary/.jj", "secondary/src"):
                os.makedirs(os.path.join(root, path))
            with open(os.path.join(second, ".jj/repo"), "w") as f:
                f.write("../../main/.jj/repo")
            with mock.patch.object(gitinfo, "run", return_value="git@github.com:o/r.git") as git:
                self.assertEqual(gitinfo.toplevel(os.path.join(second, "src")), second)
                self.assertEqual(gitinfo.repo_of(second), (main, "o/r"))
                self.assertEqual(gitinfo.worktrees(second), {})
                self.assertEqual(gitinfo.branch(second), "")
                os.makedirs(os.path.join(root, "external/.git/worktrees/secondary"))
                with open(os.path.join(second, ".git"), "w") as f:
                    f.write("gitdir: ../external/.git/worktrees/secondary")
                with open(os.path.join(root, "external/.git/worktrees/secondary/commondir"), "w") as f:
                    f.write("../..")
                self.assertEqual(gitinfo.repo_of(second), (main, "o/r"))
                self.assertEqual(gitinfo.checkout_of(second), (second, os.path.join(root, "external/.git")))
                git.assert_called_once_with("git", "-C", main, "--git-dir=" + main + "/.jj/repo/store/git",
                                            "remote", "get-url", "origin")

    def test_git_facts_from_the_filesystem_and_one_remote_per_checkout(self):
        root = os.path.realpath(tempfile.mkdtemp())
        main, wt, plain = os.path.join(root, "main"), os.path.join(root, "wt"), os.path.join(root, "plain")
        os.makedirs(os.path.join(main, ".git", "worktrees", "wt"))
        os.makedirs(os.path.join(main, "src", "deep"))
        os.makedirs(os.path.join(wt, "pkg"))
        os.makedirs(plain)
        with open(os.path.join(wt, ".git"), "w") as f:
            f.write(f"gitdir: {main}/.git/worktrees/wt\n")
        with open(os.path.join(main, ".git", "worktrees", "wt", "commondir"), "w") as f:
            f.write("../..\n")
        calls = []

        def run(*argv, **kw):
            calls.append(argv)
            return "git@github.com:o/r.git\n"
        gitinfo.origin.cache_clear()
        with mock.patch.object(gitinfo, "run", run):
            self.assertEqual(gitinfo.repo_of(os.path.join(main, "src", "deep")), (main, "o/r"))
            self.assertEqual(gitinfo.repo_of(os.path.join(wt, "pkg")), (main, "o/r"))
            self.assertEqual(gitinfo.repo_of(plain), (None, None))
            self.assertEqual(gitinfo.toplevel(os.path.join(wt, "pkg")), wt)
            self.assertEqual(gitinfo.toplevel(os.path.join(main, "src")), main)
            self.assertIsNone(gitinfo.toplevel(plain))
            self.assertIsNone(gitinfo.toplevel(os.path.join(root, "missing")))
        gitinfo.origin.cache_clear()
        self.assertEqual(calls, [("git", "-C", main, "remote", "get-url", "origin")])  # one git process for both checkouts


class Parent(unittest.TestCase):
    BL = [block("Orchestrator", "orchestrator"), block("a"), block("b")]

    def test_parent_of(self):
        self.assertIsNone(effort.parent_of(self.BL, None))
        self.assertIsNone(effort.parent_of(self.BL, "block:Orchestrator"))  # started by the orchestrator: no parent
        self.assertIsNone(effort.parent_of(self.BL, "block:elsewhere"))  # $REX_BLOCK of a caller outside the effort
        self.assertEqual(effort.parent_of(self.BL, "block:a"), "block:a")
        self.assertEqual(effort.parent_of(self.BL, "b", explicit=True), "block:b")  # --parent takes a name
        with self.assertRaises(SystemExit):
            effort.parent_of(self.BL, "nope", explicit=True)

    def spawn(self, env, parent=None):
        root = tempfile.mkdtemp()
        cfg = {**CFG, "state": os.path.join(root, "st", "state.json")}
        conf = burst.load({}, os.path.join(root, "burst.json"))
        p = burst.resolve(conf, "backend")
        rex = lambda *a: effort.json.dumps({"block_ids": ["block:new"], "window_id": "w"}) if a[:2] == ("window", "new") else ""
        with mock.patch.dict(os.environ, env, clear=False), mock.patch.object(rexapi, "session_id", return_value="session:S"), \
                mock.patch.object(effort, "blocks", return_value=[dict(b, cwd="/x") for b in self.BL]), \
                mock.patch.object(gitinfo, "toplevel", return_value=None), \
                mock.patch.object(rexapi, "rex", rex), mock.patch.object(rexapi, "detach"), \
                mock.patch.object(effort, "settle", return_value=True):
            if "REX_BLOCK" not in env:
                os.environ.pop("REX_BLOCK", None)
            effort.spawn(cfg, conf, p, "kid", dir=root, task="do it", parent=parent)
        rec = effort.load_state(cfg)["spawned"]["block:new"]
        self.assertEqual(rec["kind"], "claude")  # the spawn record carries its harness's kind
        return rec["parent"]

    def test_spawn_records_parent(self):
        self.assertEqual(self.spawn({"REX_BLOCK": "block:a"}), "block:a")
        self.assertIsNone(self.spawn({"REX_BLOCK": "block:Orchestrator"}))
        self.assertIsNone(self.spawn({}))
        self.assertEqual(self.spawn({"REX_BLOCK": "block:a"}, parent="b"), "block:b")  # --parent overrides


def fake_daemon(answer):
    """A stand-in for Codex's app-server daemon on a Unix socket in a private temp folder: it takes the WebSocket
    handshake, then answers each JSON-RPC request with answer(method, params) (an Exception: a JSON-RPC error),
    after a notification first, as the real one interleaves them. Answers (socket path, the requests it got)."""
    import socket as so
    d = tempfile.mkdtemp()
    os.chmod(d, 0o700)
    path, got = os.path.join(d, "s.sock"), []
    srv = so.socket(so.AF_UNIX, so.SOCK_STREAM)
    srv.bind(path)
    srv.listen(1)

    def serve_one():
        c, _ = srv.accept()
        head = b""
        while b"\r\n\r\n" not in head:
            head += c.recv(4096)
        c.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
        conn = codexserver.Conn(c)
        try:
            while True:
                m = json.loads(conn.message())  # client frames are masked: Conn.message unmasks
                got.append(m)
                if "id" not in m:
                    continue
                send = lambda o: c.sendall(bytes([0x81, 126]) + len(json.dumps(o)).to_bytes(2, "big") + json.dumps(o).encode()
                                           if len(json.dumps(o)) >= 126 else bytes([0x81, len(json.dumps(o))]) + json.dumps(o).encode())
                send({"method": "account/updated", "params": {}})
                r = answer(m["method"], m["params"])
                send({"id": m["id"], "error": {"code": -32600, "message": str(r)}} if isinstance(r, Exception) else {"id": m["id"], "result": r})
        except OSError:
            c.close()
    threading.Thread(target=serve_one, daemon=True).start()
    return path, got


class CodexServer(unittest.TestCase):
    THREAD = {"thread": {"id": "t-1", "path": "/s/rollout-t-1.jsonl"}}

    def answer(self, method, params):
        return {"initialize": {"userAgent": "codex/1.0.0"}, "thread/start": self.THREAD, "turn/start": {"turn": {"id": "u"}}}[method]

    def test_start_thread_sends_settings_model_effort_then_the_first_turn(self):
        path, got = fake_daemon(self.answer)
        rec = codexserver.start_thread("/w", {"approvalPolicy": "never", "sandbox": "danger-full-access"}, "Read /b.md", "gpt-x", "low", path=path)
        self.assertEqual(rec, {"session_id": "t-1", "transcript_path": "/s/rollout-t-1.jsonl"})
        methods = [m["method"] for m in got]
        self.assertEqual(methods[:2], ["initialize", "initialized"])
        start = next(m for m in got if m["method"] == "thread/start")["params"]
        self.assertEqual(start, {"approvalPolicy": "never", "sandbox": "danger-full-access", "cwd": "/w", "model": "gpt-x",
                                 "config": {"model_reasoning_effort": "low"}})
        turn = next(m for m in got if m["method"] == "turn/start")["params"]
        self.assertEqual(turn, {"threadId": "t-1", "input": [{"type": "text", "text": "Read /b.md", "text_elements": []}]})

    def test_no_model_or_effort_leaves_them_to_codex(self):
        path, got = fake_daemon(self.answer)
        codexserver.start_thread("/w", {}, "hi", path=path)
        self.assertEqual(next(m for m in got if m["method"] == "thread/start")["params"], {"cwd": "/w"})

    def test_an_error_or_no_daemon_answers_none(self):
        path, _ = fake_daemon(lambda m, p: OSError("boom") if m == "thread/start" else self.answer(m, p))
        self.assertIsNone(codexserver.start_thread("/w", {}, "hi", path=path))
        self.assertIsNone(codexserver.start_thread("/w", {}, "hi", path=os.path.join(tempfile.mkdtemp(), "none.sock")))

    def test_only_this_users_own_socket_in_a_private_folder(self):
        path, _ = fake_daemon(self.answer)
        self.assertEqual(codexserver.own_socket(path), os.path.realpath(path))
        self.assertIsNone(codexserver.own_socket(path, uid=os.getuid() + 1))  # someone else's
        os.chmod(os.path.dirname(path), 0o777)  # a folder others can write: a socket could be swapped in
        self.assertIsNone(codexserver.own_socket(path))
        plain = os.path.join(tempfile.mkdtemp(), "f")
        open(plain, "w").close()
        self.assertIsNone(codexserver.own_socket(plain))  # not a socket

    def spawn(self, started):
        root = tempfile.mkdtemp()
        cfg = {**CFG, "state": os.path.join(root, "st", "state.json")}
        conf = burst.load({}, os.path.join(root, "burst.json"))
        p = {**burst.resolve(conf, "backend"), "agent": "codex", "model": "gpt-x", "effort": "high"}
        made = []

        def rex(*a):
            if a[:2] == ("window", "new"):
                made.append(a[a.index("--") + 1:])
                return json.dumps({"block_ids": ["block:new"], "window_id": "w"})
            return ""
        with mock.patch.object(rexapi, "session_id", return_value="session:S"), mock.patch.object(effort, "blocks", return_value=[]), \
                mock.patch.object(gitinfo, "toplevel", return_value=None), mock.patch.object(rexapi, "rex", rex), \
                mock.patch.object(rexapi, "detach"), mock.patch.object(effort, "settle", return_value=True), \
                mock.patch.object(codexserver, "start_thread", return_value=started) as st:
            effort.spawn(cfg, conf, p, "cx", dir=root, task="do it")
        return made[0], effort.load_state(cfg)["transcripts"], st.call_args

    def test_codex_burst_resumes_the_thread_it_started_and_records_it(self):
        argv, transcripts, call = self.spawn({"session_id": "t-1", "transcript_path": "/s/r.jsonl"})
        self.assertEqual(list(argv), effort.supervisor.command(["codex", "resume", "t-1"]))  # no -c: the TUI stays the daemon's client
        self.assertEqual(transcripts["block:new"], {"session_id": "t-1", "transcript_path": "/s/r.jsonl", "kind": "codex"})
        cwd, settings, first, model, eff = call.args
        self.assertEqual((settings, model, eff), ({"approvalPolicy": "never", "sandbox": "danger-full-access"}, "gpt-x", "high"))
        self.assertIn("briefs/cx.md", first)

    def test_codex_burst_without_the_daemon_starts_as_before(self):
        argv, transcripts, _ = self.spawn(None)
        self.assertEqual(argv[argv.index("supervise") + 1:][:3], ("--", "codex", "--dangerously-bypass-approvals-and-sandbox"))
        self.assertIn("model_reasoning_effort=high", argv)
        self.assertNotIn("block:new", transcripts)  # found later by find_rollout


class TranscriptHook(unittest.TestCase):
    def test_records_only_in_an_effort_block(self):
        cfg = {**CFG, "_path": "/e.json", "state": os.path.join(tempfile.mkdtemp(), "state.json")}
        hook = '{"session_id": "s1", "transcript_path": "/t/s1.jsonl", "hook_event_name": "SessionStart"}'
        with mock.patch.object(effort, "load", return_value=cfg), mock.patch.dict(os.environ, {"REX_BLOCK": "block:a"}):
            cli.transcript_hook(io.StringIO(hook))
        self.assertEqual(effort.load_state(cfg)["transcripts"], {"block:a": {"session_id": "s1", "transcript_path": "/t/s1.jsonl"}})
        plain = {**cfg, "state": os.path.join(tempfile.mkdtemp(), "state.json")}
        plain.pop("_path")
        with mock.patch.object(effort, "load", return_value=plain), mock.patch.dict(os.environ, {"REX_BLOCK": "block:a"}):
            cli.transcript_hook(io.StringIO(hook))  # a session that is not an effort: nothing recorded
        self.assertFalse(os.path.exists(plain["state"]))
        with mock.patch.object(effort, "load", side_effect=RuntimeError("no rex")), mock.patch.dict(os.environ, {"REX_BLOCK": "block:a"}):
            cli.transcript_hook(io.StringIO(hook))  # never fails the agent's start
            cli.transcript_hook(io.StringIO("not json"))
        with mock.patch.object(effort, "load", side_effect=SystemExit("no Rex session named X")), \
                mock.patch.dict(os.environ, {"REX_BLOCK": "block:a"}):
            cli.transcript_hook(io.StringIO(hook))  # rexapi exits outside an effort: still silent, exit 0


# A stand-in for `rex do --all link.lua`: reads requests from the FIFO it is given, answers as link.lua does, prints
# one event first. Op "die" makes it exit (the Rex server restarted), "slow" never answers.
FAKE_LINK = r"""
import json, sys
args = json.loads(sys.argv[sys.argv.index("--args") + 1])
print(json.dumps({"event": "block_closed", "session": "session:1", "block": "block:gone"}), flush=True)
for line in open(args["fifo"]):
    q = json.loads(line)
    if q["op"] == "die":
        sys.exit(1)
    if q["op"] == "slow":
        continue
    if q["op"] == "call" and q["method"] == "session.list_blocks":
        print(json.dumps({"id": q["id"], "error": "invalid session ID"}), flush=True)
        continue
    print("listening: not JSON, skipped", flush=True)
    print(json.dumps({"id": q["id"], "result": {"op": q["op"], "args": q.get("args"), "snap": args["snap"]}}), flush=True)
"""


class FakeLink:
    """serve.Link's request(), answered from a table: what tests give rexapi.LINK."""
    up = True

    def __init__(self, answers):
        self.answers, self.asked, self.closed = answers, [], False

    def request(self, op, timeout=10, **params):
        self.asked.append((op, params))
        got = self.answers(op, params) if callable(self.answers) else self.answers[op]
        if isinstance(got, Exception):
            raise got
        return got

    def close(self):
        self.closed = True


class RexLink(unittest.TestCase):
    """rex-effort serve: one long-lived link to Rex instead of a rex process per read (perf audit A1)."""

    def wait(self, cond, secs=5):
        end = time.monotonic() + secs
        while not cond() and time.monotonic() < end:
            time.sleep(0.01)
        self.assertTrue(cond())

    def test_the_link_speaks_over_a_fifo_and_comes_back_after_it_dies(self):
        events, states = [], []
        link = serve.Link(on_event=events.append, on_state=states.append, argv=[sys.executable, "-c", FAKE_LINK])
        with mock.patch.object(serve, "RETRY", 0.05):
            link.start()
            self.wait(lambda: link.up)
            self.assertEqual(link.request("snap", args={"sid": "session:1"}), {"op": "snap", "args": {"sid": "session:1"}, "snap": rexapi.SNAP})
            with self.assertRaisesRegex(RuntimeError, "invalid session ID"):
                link.request("call", method="session.list_blocks", args={"session_id": "x"})
            self.wait(lambda: events)
            self.assertEqual(events[0], {"event": "block_closed", "session": "session:1", "block": "block:gone"})
            with self.assertRaisesRegex(RuntimeError, "no answer"):
                link.request("slow", timeout=0.05)
            first = link.proc
            out = []
            t = threading.Thread(target=lambda: out.append(self.assertRaises(RuntimeError, link.request, "slow")))
            t.start()
            time.sleep(0.05)
            with self.assertRaisesRegex(RuntimeError, "down"):
                link.request("die")
            t.join(5)
            self.assertTrue(out)  # what waited failed with the link, not after its timeout
            self.wait(lambda: link.up and link.proc is not first)
            self.assertEqual(link.request("ping")["op"], "ping")
            self.assertEqual(states, [True, False, True])
            link.close()
        self.wait(lambda: link.proc.poll() is not None)
        with self.assertRaisesRegex(RuntimeError, "down"):
            serve.Link().request("ping")

    def test_rexapi_asks_over_the_link_and_starts_no_rex_process(self):
        snap = {"view": {"windows": []}, "blocks": [{"block": {"block_id": "block:a", "label": "Agents/a", "creator_name": rexapi.TERM,
                                                               "placement": "detached"}, "screen": {"content": "DONE: /r.md"}}]}
        link = FakeLink(lambda op, p: {"snap": snap if "sid" in p.get("args", {}) else {"sid": "session:1", "here": None},
                                       "call": {"sessions": [{"label": "S", "session_id": "session:1"}], "blocks": [{"block_id": "block:a"}]}}[op])
        with mock.patch.object(rexapi, "LINK", link), mock.patch.object(rexapi, "run", side_effect=AssertionError("a process")):
            self.assertEqual(rexapi.session_id("S"), "session:1")
            _, bl = rexapi.blocks("session:1")
            self.assertEqual([(b["name"], b["screen_done"]) for b in bl], [("a", "/r.md")])
            self.assertEqual(rexapi.sessions(), [{"label": "S", "session_id": "session:1"}])
            self.assertEqual(rexapi.live_ids("session:1"), {"block:a"})
            self.assertEqual(rexapi.live_ids(None), set())
        self.assertEqual(link.asked[1], ("snap", {"args": {"sid": "session:1"}}))
        self.assertEqual(link.asked[-1], ("call", {"method": "session.list_blocks", "args": {"session_id": "session:1"}}))
        with mock.patch.object(rexapi, "LINK", FakeLink({"call": RuntimeError("Rex link down")})):
            self.assertEqual(rexapi.live_ids("session:1"), set())

    def test_serve_answers_each_request_by_id_and_never_dies_of_one(self):
        cfg = {**CFG, "state": os.path.join(tempfile.mkdtemp(), "state.json")}
        link = FakeLink({"call": {"sessions": []}, "block": {"foreground": {"pid": 7}}, "screen": "tail", "snap": {"sid": "session:1"}})
        with mock.patch.object(rexapi, "LINK", link), mock.patch.object(effort, "load", return_value=cfg), \
                mock.patch.object(effort, "collect", return_value={"x": 1}) as collect, \
                mock.patch.object(effort, "home", side_effect=lambda c, d: {"name": c["name"], **d}), \
                mock.patch.object(effort, "archived", side_effect=lambda c, live: sorted(live)):
            self.assertEqual(serve.answer({"id": 1, "op": "ping"}), {"id": 1, "result": {"link": True}})
            self.assertEqual(serve.answer({"id": 2, "op": "call", "method": "session.list"}), {"id": 2, "result": {"sessions": []}})
            self.assertEqual(serve.answer({"id": 3, "op": "block", "block": "block:a", "method": "process"})["result"], {"foreground": {"pid": 7}})
            self.assertEqual(serve.answer({"id": 4, "op": "screen", "block": "block:a"})["result"], "tail")
            self.assertEqual(serve.answer({"id": 5, "op": "board", "effort": "s"}), {"id": 5, "result": {"name": "s", "x": 1}})
            self.assertEqual(collect.call_args.kwargs, {"dry": True})  # a board never acts
            self.assertEqual(serve.answer({"id": 6, "op": "nope"}), {"id": 6, "error": "unknown op 'nope'"})
            self.assertEqual(serve.answer({"id": 7, "op": "screen"}), {"id": 7, "error": "'block'"})
            with mock.patch.object(effort, "portfolio", return_value=[{"name": "s"}]):
                self.assertEqual(serve.answer({"id": 10, "op": "portfolio"})["result"], [{"name": "s"}])
            with mock.patch.object(effort, "handoff", return_value="# s\n"):
                got = serve.answer({"id": 11, "op": "handoff", "effort": "s"})["result"]  # live: snap named its session
            self.assertEqual((got["text"], got["final"]), ("# s\n", False))
            link.answers["call"] = {"blocks": [{"block_id": "block:b"}]}
            self.assertEqual(serve.answer({"id": 8, "op": "archived", "effort": "s"}), {"id": 8, "result": ["block:b"]})
        self.assertIn(("screen", {"block": "block:a", "bytes": 65536}), link.asked)
        with mock.patch.object(rexapi, "LINK", link), mock.patch.object(effort, "load", side_effect=SystemExit("no effort s")):
            self.assertEqual(serve.answer({"id": 9, "op": "board", "effort": "s"}), {"id": 9, "error": "no effort s"})

    def test_serve_exits_with_its_link_when_stdin_closes(self):
        link, out = FakeLink({}), io.StringIO()
        with mock.patch.object(rexapi, "LINK", None), mock.patch.dict(os.environ, {"REX_BLOCK": "block:me"}), \
                mock.patch.object(effort, "STATE_DIR", tempfile.mkdtemp(dir="/tmp")):
            serve.main(io.StringIO('not json\n{"id": 1, "op": "ping"}\n'), out, link=link, model=False)
            self.assertNotIn("REX_BLOCK", os.environ)  # serve is no block: "here" is never its starter's session
        self.assertTrue(link.closed)
        self.assertIn('{"error": "not JSON"}', out.getvalue())



def raw_block(bid, label, state="idle", cwd="/wt/x", screen="", placement="detached", app="claude-code", since="2026-01-01T00:00:00Z"):
    """A terminal as snap.lua returns it."""
    return {"block": {"block_id": bid, "label": label, "creator_name": rexapi.TERM, "placement": placement},
            "status": {"records": [{"state": state, "app": app, "msg": "", "updated_at": since}]},
            "process": {"foreground": {"cwd": cwd, "name": "claude", "pid": 1}}, "screen": {"content": screen}}


class Scratch:
    """A scratch effort in a fake Rex: session Scratch, an orchestrator, agents a and b, a recorder; one PR."""

    def __init__(self, t):
        self.t = t
        home = tempfile.mkdtemp()
        self.cdir, self.sdir = os.path.join(home, "efforts"), os.path.join(home, "state")
        os.makedirs(self.cdir)
        with open(os.path.join(self.cdir, "scratch.json"), "w") as f:
            json.dump({"session": "Scratch", "orchestrator": "Orchestrator", "recorder": {"auto": True}}, f)
        self.window = {"window_id": "w1", "label": "Orchestrator", "layers": [{"blocks": [{"block_id": "block:orch"}]}]}
        self.raw = {"block:orch": raw_block("block:orch", "Orchestrator", cwd="/repo", placement="placed"),
                    "block:a": raw_block("block:a", "Agents/a", state="working", cwd="/wt/a"),
                    "block:b": raw_block("block:b", "Agents/b", cwd="/wt/b"),
                    "block:rec": raw_block("block:rec", "Recorders/recorder", cwd="/wt/r")}
        self.typed, self.detached, self.polls, self.pushed = [], [], [], []
        self.link = FakeLink(self.answer)
        self.patches = [
            mock.patch.object(effort, "CONFIG_DIR", self.cdir), mock.patch.object(effort, "STATE_DIR", self.sdir),
            mock.patch.object(burst, "GLOBAL", os.path.join(home, "burst.json")), mock.patch.object(rexapi, "LINK", self.link),
            mock.patch.object(rexapi, "run", side_effect=AssertionError("a rex or git process")),
            mock.patch.object(rexapi, "type_into", lambda bid, text, app="": self.typed.append((bid, text))),
            mock.patch.object(recorder, "type_into", lambda bid, text, app="": self.typed.append((bid, text))),
            mock.patch.object(rexapi, "typing", lambda bid, marker=None: False),
            mock.patch.object(rexapi, "detach", self.detach),
            mock.patch.object(gitinfo, "repo_of", lambda cwd: ("/repo", "o/r") if cwd else (None, None)),
            mock.patch.object(gitinfo, "worktrees", lambda main: {"main": "/repo", "a-fix": "/wt/a", "b-fix": "/wt/b"}),
            mock.patch.object(gitinfo, "prs", self.prs), mock.patch.object(tickets, "linear_states", return_value={}),
        ]

    def answer(self, op, p):
        if op == "call":
            return {"sessions": [{"label": "Scratch", "session_id": "session:1"}]}
        only = p["args"].get("only")
        blocks = [r for k, r in self.raw.items() if not only or k == only]
        return {"blocks": blocks} if only else {"view": {"windows": [self.window]}, "blocks": blocks}

    def detach(self, sid, bid, folder, name):
        self.detached.append(name)
        self.raw[bid] = {**self.raw[bid], "block": {**self.raw[bid]["block"], "label": f"{folder}/{name}", "placement": "detached"}}

    def prs(self, repos, *a, memo=None):
        self.polls.append(sorted(repos))
        return [{"repo": "o/r", "n": 7, "url": "https://github.com/o/r/pull/7", "title": "fix", "state": "OPEN", "draft": False,
                 "closed": None, "branch": "a-fix", "head": "h1", "review": "", "ci": "SUCCESS", "tickets": [], "rec": None}]

    def __enter__(self):
        for p in self.patches:
            p.start()
        self.cfg = effort.load(os.path.join(self.cdir, "scratch.json"))
        effort.update_state(self.cfg, lambda st: st["spawned"].update({
            "block:a": {"name": "a", "checks": [], "dir": "/wt/a", "branch": "a-fix"},
            "block:b": {"name": "b", "checks": ["report"], "report": "/nonexistent/b.md", "dir": "/wt/b"}}))
        self.model = serve.MODEL = serve.Model(self.pushed.append)
        return self

    def __exit__(self, *exc):
        self.model.close()
        serve.MODEL = None
        for p in reversed(self.patches):
            p.stop()

    def settle(self, lv):
        """Wait until the session's update has run (and the poller's, if one is due)."""
        end = time.monotonic() + 5
        while time.monotonic() < end:
            with lv.mu:
                idle = not lv.running
            if idle and lv.ready.is_set():
                return
            time.sleep(0.01)
        self.t.fail("the model never settled")

    def start(self):
        self.model.sync()
        lv = self.model.find("scratch")
        self.settle(lv)
        lv.poll()  # the poller's first answer
        self.settle(lv)
        return lv


class LiveModel(unittest.TestCase):
    """rex-effort serve holds every session in memory and is the engine (perf audit A2, A4; no Board needed)."""

    def test_the_engine_acts_once_from_the_model_with_no_board(self):
        with Scratch(self) as x:
            lv = x.start()
            self.assertEqual(lv.d["engine"], "serve")
            self.assertEqual(x.polls, [["o/r"]])  # one GitHub ask, from the poller
            # a proof is requested once; the unfinished burst b is nudged; nothing is DONE yet
            typed = dict(x.typed)
            self.assertEqual(sorted(typed), ["block:b", "block:rec"])
            self.assertIn("RECORD #7 /wt/a", typed["block:rec"])
            self.assertIn("/nonexistent/b.md", typed["block:b"])
            home = serve.answer({"id": 1, "op": "board", "effort": "scratch"})["result"]  # from memory: no rex, no collect
            self.assertEqual(home, lv.home)
            self.assertEqual(set(home), KEYS["EffortHome"])
            self.assertEqual([p["n"] for p in home["prs"]], [7])
            self.assertTrue(home["prs_at"])

            # a status event: that block is asked again, alone, and only its fields go out
            x.raw["block:a"] = raw_block("block:a", "Agents/a", cwd="/wt/a", screen="⏺ DONE: /r/a.md")
            x.pushed.clear()
            asked = len(x.link.asked)
            x.model.event({"event": "terminal.program_status_changed", "session": "session:1", "block": "block:a"})
            x.settle(lv)
            self.assertEqual(x.link.asked[asked:], [("snap", {"args": {"sid": "session:1", "only": "block:a"}})])
            self.assertEqual([t for t in x.typed if t[0] == "block:orch"], [("block:orch", "DONE a: /r/a.md")])  # typed into the orchestrator
            kinds = [sorted(p["patch"]) for p in x.pushed if "patch" in p]
            self.assertIn(["block", "effort", "fields"], kinds)
            self.assertNotIn(["effort", "home"], kinds)
            a = next(p["patch"] for p in x.pushed if p.get("patch", {}).get("block") == "block:a")
            self.assertEqual(a["fields"]["state"], "idle")
            self.assertTrue(lv.poked)  # a DONE asks GitHub at once

            # the same event again, and the periodic resync: nothing typed twice
            x.model.event({"event": "terminal.program_status_changed", "session": "session:1", "block": "block:a"})
            x.settle(lv)
            lv.mark(layout=True, full=True)
            x.settle(lv)
            self.assertEqual(sorted(b for b, _ in x.typed), ["block:b", "block:orch", "block:rec"])  # each once

            # a new agent block in a window of its own is detached into its folder, once
            x.raw["block:c"] = raw_block("block:c", "c", cwd="/wt/c", placement="placed")
            x.window["layers"][0]["blocks"].append({"block_id": "block:c"})
            mark = len(x.pushed)
            x.model.event({"event": "block_created", "session": "session:1", "block": "block:c"})
            x.settle(lv)
            lv.mark(layout=True, full=True)
            x.settle(lv)
            self.assertEqual(x.detached, ["c"])
            self.assertTrue(any("home" in p.get("patch", {}) for p in x.pushed[mark:]))  # a block came: the whole home
            self.assertEqual(next(b for b in lv.home["blocks"] if b["id"] == "block:c")["folder"], "repo")
            [summary] = serve.answer({"id": 2, "op": "portfolio"})["result"]
            self.assertEqual(set(summary), KEYS["EffortSummary"])
            self.assertEqual((summary["name"], summary["problems"]), ("scratch", []))

    def test_a_recorded_done_reaches_the_orchestrator_and_the_board_without_asking_rex(self):
        with Scratch(self) as x:
            lv = x.start()
            self.assertTrue(lv.engine())
            x.typed.clear()
            asked = len(x.link.asked)
            effort.record(x.cfg, "done", by="block:a", block="block:a", name="a", text="/r/a.md")  # `rex-effort done` in block a
            lv.mark(acted=True)  # what the loop does when the log grows
            x.settle(lv)
            self.assertEqual(x.typed, [("block:orch", "DONE a: /r/a.md")])
            self.assertEqual(x.link.asked[asked:], [])  # no screen read, no collect
            self.assertEqual([(i["kind"], i["block"], i["text"]) for i in lv.home["inbox"] if i["kind"] == "done"], [("done", "block:a", "/r/a.md")])
            self.assertTrue(lv.poked)  # its PR's checks matter now
            lv.mark(acted=True)
            lv.mark(layout=True, full=True)
            x.settle(lv)
            self.assertEqual(len(x.typed), 1)  # once

    def test_an_action_recorded_by_anyone_is_pushed_without_asking_rex(self):
        with Scratch(self) as x:
            lv = x.start()
            self.assertEqual(lv.home["actions"], [])
            effort.record(x.cfg, "note", by="app", text="hi")
            marks, mark = [], lv.mark
            with mock.patch.object(serve, "TICK", 0.01), \
                    mock.patch.object(lv, "mark", lambda **kw: (marks.append(kw), mark(**kw))):
                x.model.start()  # its loop sees the log grow
                end = time.monotonic() + 5
                while {"acted": True} not in marks and time.monotonic() < end:
                    time.sleep(0.01)
                x.model.closed = True  # the loop stops; the pool stays for the step below
                x.model.wake.set()
                x.model.thread.join(5)
            self.assertIn({"acted": True}, marks)
            x.settle(lv)
            lv.home["actions"] = []  # as before the note: what the log alone changes
            x.pushed.clear()
            asked = len(x.link.asked)
            lv.mark(acted=True)
            x.settle(lv)
            [p] = [p["patch"] for p in x.pushed if "patch" in p]
            self.assertEqual((p["effort"], list(p["fields"]), p["fields"]["actions"][0]["text"]), ("scratch", ["actions"], "hi"))
            self.assertEqual(x.link.asked[asked:], [])  # no Rex, no collect
            self.assertEqual(serve.answer({"id": 1, "op": "board", "effort": "scratch"})["result"]["actions"], p["fields"]["actions"])

    def test_only_efforts_are_modelled_and_a_failed_first_sync_is_tried_again(self):
        with Scratch(self) as x:
            down = [True]
            sessions = [{"label": "Scratch", "session_id": "session:1"}, {"label": "Someone else's", "session_id": "session:2"}]

            def answer(op, p):
                if op == "call" and down[0]:
                    raise RuntimeError("Rex link down")
                return {"sessions": sessions} if op == "call" else x.answer(op, p)
            x.link.answers = answer
            with mock.patch.object(serve, "TICK", 0.01):
                x.model.start()
                time.sleep(0.05)
                self.assertEqual(x.model.lives, {})
                down[0] = False  # the link is up: the next tick syncs
                end = time.monotonic() + 5
                while not x.model.lives and time.monotonic() < end:
                    time.sleep(0.01)
                lv = x.model.find("scratch")
                x.settle(lv)
            self.assertEqual(list(x.model.lives), ["session:1"])  # a plain session is listed, never snapped
            self.assertEqual(x.model.plain, ["Someone else's"])
            self.assertNotIn("session:2", json.dumps(x.link.asked))
            self.assertEqual([s["name"] for s in x.model.portfolio()], ["scratch", "Someone else's"])

    def test_a_closed_effort_board_is_empty_from_memory(self):
        with Scratch(self) as x:
            with open(os.path.join(x.cdir, "gone.json"), "w") as f:
                json.dump({"session": "Gone"}, f)
            x.model.sync()
            h = serve.board({"effort": "gone"})  # never the process path: rexapi.run raises
            self.assertEqual(set(h), KEYS["EffortHome"])
            self.assertEqual((h["session"], h["blocks"], h["engine"]), ("Gone", [], None))
            self.assertIsNone(x.model.board("nobody"))

    def test_with_a_board_as_the_engine_serve_does_nothing(self):
        with Scratch(self) as x:
            board = effort.engine(x.cfg, "board")
            self.assertIsNone(effort.engine(x.cfg, "serve"))  # one owner
            lv = x.start()
            x.raw["block:a"] = raw_block("block:a", "Agents/a", cwd="/wt/a", screen="DONE: /r/a.md")
            x.model.event({"event": "terminal.program_status_changed", "session": "session:1", "block": "block:a"})
            self.settle_and_check(x, lv)
            self.assertEqual(lv.d["engine"], "board")
            board.close()  # the Board quit: serve takes over at its next update
            lv.mark(full=True)
            x.settle(lv)
            self.assertEqual(lv.d["engine"], "serve")
            self.assertIn(("block:orch", "DONE a: /r/a.md"), x.typed)

    def settle_and_check(self, x, lv):
        x.settle(lv)
        self.assertEqual(x.typed, [])
        self.assertEqual(x.detached, [])

    def test_engine_lock_names_its_holder_and_goes_with_it(self):
        cfg = {**CFG, "state": os.path.join(tempfile.mkdtemp(), "s", "state.json")}
        self.assertIsNone(effort.engine_of(cfg))
        f = effort.engine(cfg, "serve")
        self.assertEqual(effort.engine_of(cfg), "serve")
        self.assertIsNone(effort.engine(cfg, "board"))
        f.close()
        self.assertIsNone(effort.engine_of(cfg))
        g = effort.engine(cfg, "board")
        self.assertEqual(effort.engine_of(cfg), "board")
        g.close()

    def test_typescript_and_python_share_the_acting_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            cfg = {**CFG, "state": os.path.join(directory, "state.json")}
            path = os.path.join(directory, "engine.lock")
            probe = ('import {acquireLock} from "./mac-app/src/engine/core.ts"; '
                     'const release = await acquireLock(process.argv[1], true); '
                     'console.log(release ? "free" : "held"); release?.();')
            def owner():
                return subprocess.check_output(["node", "--input-type=module", "-e", probe, path],
                                               cwd=os.path.dirname(os.path.dirname(__file__)), text=True).strip()
            with effort.engine(cfg, "board"):
                self.assertEqual(owner(), "held")
            self.assertEqual(owner(), "free")

    def test_patches_carry_only_what_changed(self):
        old = {"name": "s", "at": "1", "blocks": [{"id": "a", "state": "working", "now": "x"}, {"id": "b", "state": "idle"}],
               "prs": [{"n": 1}], "inbox": []}
        new = json.loads(json.dumps(old))
        self.assertEqual(serve.patches("s", old, new), [])
        new["at"] = "1.5"
        self.assertEqual(serve.patches("s", old, new), [])  # a new stamp alone is no news
        new["blocks"][0]["state"], new["at"], new["inbox"] = "idle", "2", [{"id": "done:a"}]
        self.assertEqual(serve.patches("s", old, new), [{"effort": "s", "block": "a", "fields": {"state": "idle"}},
                                                         {"effort": "s", "fields": {"at": "2", "inbox": [{"id": "done:a"}]}}])
        new["prs"] = [{"n": 1}, {"n": 2}]
        self.assertIn({"effort": "s", "prs": new["prs"]}, serve.patches("s", old, new))
        new["blocks"].pop()
        self.assertEqual(serve.patches("s", old, new), [{"effort": "s", "home": new}])
        self.assertEqual(serve.patches("s", None, new), [{"effort": "s", "home": new}])

    def test_a_state_write_that_changes_nothing_does_not_touch_the_file(self):
        cfg = {**CFG, "state": os.path.join(tempfile.mkdtemp(), "state.json")}
        effort.update_state(cfg, lambda st: st["holds"].update(x=["db:a"]))
        before = os.stat(cfg["state"]).st_mtime_ns
        time.sleep(0.01)
        effort.update_state(cfg, lambda st: st["holds"].get("x"))
        self.assertEqual(os.stat(cfg["state"]).st_mtime_ns, before)

    def test_the_poller_asks_for_open_prs_and_the_full_list_only_when_it_must(self):
        asked = []
        state = {"open": ["u1"], "head": "h", "updated": "2026-12-09T01:00:00Z"}

        def search(query, q, cache=None):
            asked.append("open" if query is gitinfo.OPEN else "list")
            if query is gitinfo.OPEN:
                return [{"id": u, "url": u, "title": "DEMO-1", "headRefName": "b", "isDraft": False, "reviewDecision": None,
                         "headRefOid": state["head"], "updatedAt": state["updated"], "commits": {"nodes": []}} for u in state["open"]]
            return [{"number": 1, "title": "DEMO-1 x", "url": u, "state": "OPEN" if u in state["open"] else "MERGED", "isDraft": True,
                     "closedAt": None, "headRefName": "b", "headRefOid": "h", "updatedAt": "2026-12-09T01:00:00Z",
                     "repository": {"nameWithOwner": "o/r"}} for u in ("u1", "u2")]
        memo = {"full": 600}
        with mock.patch.object(gitinfo, "search", search), mock.patch.object(gitinfo, "gql", return_value=[{"data": {"b": [], "c": []}}]):
            got = gitinfo.prs({"o/r"}, effort.DEFAULTS["ticket"], 14, None, memo=memo)
            self.assertEqual(sorted(asked), ["list", "open"])
            self.assertFalse(got[0]["draft"])  # the open query's isDraft is newer than the list's
            asked.clear()
            state.update(head="new-head", updated="2026-12-09T02:00:00Z")
            got = gitinfo.prs({"o/r"}, effort.DEFAULTS["ticket"], 14, None, memo=memo)
            self.assertEqual(asked, ["open"])  # the list is kept: same open PRs
            self.assertEqual((got[0]["head"], got[0]["updated"]), ("new-head", state["updated"]))
            state["open"] = []  # u1 merged: the list is asked again at once
            asked.clear()
            got = gitinfo.prs({"o/r"}, effort.DEFAULTS["ticket"], 14, None, memo=memo)
            self.assertEqual(sorted(asked), ["list", "open"])
            memo["at"] -= 601
            asked.clear()
            gitinfo.prs({"o/r"}, effort.DEFAULTS["ticket"], 14, None, memo=memo)
            self.assertEqual(sorted(asked), ["list", "open"])  # and every 10 minutes

    def test_a_client_that_stops_reading_never_stalls_serve(self):
        clients, got, stuck = serve.Clients(), [], threading.Event()
        closed = []
        with mock.patch.object(serve.Clients, "BACKLOG", 50):
            reader = clients.add(got.append)
            slow = clients.add(lambda line: stuck.wait(5), lambda: (closed.append(1), stuck.set()))
            t0 = time.monotonic()
            for i in range(60):
                clients.broadcast({"patch": i})
                time.sleep(0.001)  # a burst, not a tight loop: the reader's thread gets the GIL
            self.assertLess(time.monotonic() - t0, 2)  # never waits on the stuck one
            end = time.monotonic() + 5
            while (len(got) < 60 or not closed) and time.monotonic() < end:
                time.sleep(0.01)
        self.assertEqual([json.loads(l)["patch"] for l in got], list(range(60)))
        self.assertNotIn(slow, clients.all)  # fell behind: dropped and closed, so it reconnects and resyncs
        self.assertEqual(closed, [1])
        self.assertIn(reader, clients.all)

    def test_one_serve_per_mac_a_second_relays_to_the_first(self):
        sdir = tempfile.mkdtemp(dir="/tmp")  # a Unix socket path must be short
        r1, w1 = os.pipe()
        out1 = io.StringIO()
        with mock.patch.object(effort, "STATE_DIR", sdir), mock.patch.object(rexapi, "LINK", None):
            first = threading.Thread(target=serve.main, args=(os.fdopen(r1), out1), kwargs={"link": FakeLink({}), "model": False})
            first.start()
            end = time.monotonic() + 5
            while not os.path.exists(serve.sock_path()) and time.monotonic() < end:
                time.sleep(0.01)
            out2 = io.StringIO()
            serve.main(io.StringIO('{"id": 1, "op": "ping"}\n'), out2, link=FakeLink(AssertionError("a second link")))
            lines = [json.loads(l) for l in out2.getvalue().splitlines()]
            self.assertIn({"link": "up"}, lines)
            self.assertIn({"id": 1, "result": {"link": True}}, lines)
            os.close(w1)  # the app quit: the first serve goes, and its socket with it
            first.join(5)
            self.assertFalse(first.is_alive())
            self.assertFalse(os.path.exists(serve.sock_path()))

if __name__ == "__main__":
    unittest.main()


class ServeAliveTest(unittest.TestCase):
    """serve.alive: a Board gives way to a running serve (it holds serve.lock), and acts again once it is gone."""

    def test_alive_only_while_a_serve_holds_the_lock(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(effort, "STATE_DIR", d):
            self.assertFalse(serve.alive())  # no lock file: no serve has ever run
            held = serve.lead(0)
            self.assertTrue(serve.alive())
            held.close()
            self.assertFalse(serve.alive())
