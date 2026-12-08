"""The cockpit: Inbox (what needs you) and Status (progress, every block in the session, every PR). Textual."""
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time

from rich.text import Text
from textual import work
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.coordinate import Coordinate
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.screen import Screen
from textual.widgets import (DataTable, Footer, Header, Input, Markdown, Static, TabbedContent, TabPane)

from . import burst, effort, gitinfo, recorder, rexapi, tickets
from .render import C, age_code, budget_text, paint, rec_code

A = Text.from_ansi
CURSOR = re.compile(r"\x1b\[(\d*)([CX])")
WATCH = os.path.join(os.path.dirname(__file__), "watch.lua")
WORKING = "#ff4fd8"  # hot pink: cyan read as the grey of idle rows
STAGE = {"done": ("█", "green"), "review": ("█", "cyan"), "doing": ("▓", "yellow"), "todo": ("░", "grey50")}


def vt_text(s):
    """Rex's vt screen uses cursor-forward/erase; turn them into spaces so Rich can render it."""
    return A(CURSOR.sub(lambda m: " " * int(m.group(1) or 1) if m.group(2) == "C" else "", s).replace("\r", ""))


def cell(text, code=None):
    return A(paint(text, 0, code))


def age_cell(ts):
    return A(paint(rexapi.age(ts), 0, age_code(ts)))


def pr_label(pr):
    return f"{pr['repo'].split('/')[1]}#{pr['n']}"


def linear_cell(states):
    style = {"completed": "bold green", "started": "bold cyan", "canceled": "dim", "unstarted": "yellow", "backlog": "dim"}
    out = Text()
    for s in states or []:
        out.append(s["name"] + " ", style=style.get(s["type"], ""))
    return out or Text("-", style="dim")


def block_cell(blk):
    return Text(blk["name"] + " ", style="bold") + cell(blk["state"]) if blk else Text("-", style="dim")


class TicketScreen(Screen):
    """One PR: facts, files changed since its proof, CI checks, brief, its live block."""
    BINDINGS = [Binding("escape", "app.pop_screen", "Back"), ("m", "app.merge", "Merge page"), ("v", "app.open_rec", "Proof"),
                ("b", "boards", "Design files"), ("j", "app.jump", "Open block"), ("R", "app.record", "Record now")]
    CSS = """
    #facts { height: auto; border: round $primary; padding: 0 1; }
    #mid { height: 1fr; }
    #checks { width: 2fr; border: round $accent; }
    #brief { width: 3fr; border: round $secondary; padding: 0 1; }
    #pr-block { height: 35%; border: round $success; overflow-y: auto; }
    """

    def __init__(self, pr):
        super().__init__()
        self.pr, self.files = pr, []

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        yield Static(id="facts")
        with Horizontal(id="mid"):
            yield DataTable(id="checks", cursor_type="row", zebra_stripes=True)
            with VerticalScroll(id="brief"):
                yield Markdown(id="md")
        yield Static(id="pr-block")
        yield Footer()

    def on_mount(self):
        pr, d = self.pr, self.app.d
        self.title, self.sub_title = f"{','.join(pr['tickets'])} · {pr_label(pr)}", pr["title"]
        f = Text()
        f.append(pr["url"] + "\n", style="#7dcfff underline")
        f.append(f"branch {pr['branch']} @ {pr['head'][:10]}   worktree {pr.get('worktree') or '-'}\n", style="dim")
        f.append("state ") + f.append_text(cell(pr["state"]))
        f.append("   ci ") + f.append_text(cell(pr["ci"] or "-", C.get(pr["ci"], "2")))
        f.append("   review ") + f.append_text(cell(pr["review"] or "-", C.get(pr["review"], "2")))
        f.append("   linear ") + f.append_text(linear_cell(pr.get("linear")))
        f.append("\nproof ") + f.append_text(cell(pr["cell"], rec_code(pr["cell"])))
        if pr["rec"]:
            f.append(f"  at {pr['rec']['sha'][:10]}  {pr['rec']['url']}", style="dim")
            for path in d["compare"].get(f"{pr['repo']}:{pr['rec']['sha']}..{pr['head']}") or []:
                f.append(f"\n  changed since proof: {path}", style="red")
        f.append("\nblock ") + f.append_text(block_cell(pr["block"]))
        self.query_one("#facts", Static).update(f)
        t = self.query_one("#checks", DataTable)
        t.add_columns("check", "result")
        t.border_title, self.query_one("#brief").border_title = "CI checks", "Ticket brief"
        self.query_one("#pr-block").border_title = f"Block · {pr['block']['name']}" if pr["block"] else "Block · none"
        tk = tickets.briefs(self.app.cfg["tickets_dir"])
        md = []
        for tid in pr["tickets"]:
            if tid in tk:
                md.append(tk[tid]["text"])
                base = os.path.dirname(os.path.dirname(tk[tid]["path"]))
                for name in re.findall(r"([\w.-]+\.(?:html|png|pdf|fig))", tk[tid]["text"]):
                    for p in (os.path.join(base, name), os.path.join(os.path.dirname(tk[tid]["path"]), name)):
                        if os.path.exists(p) and p not in self.files:
                            self.files.append(p)
        if self.files:
            md.append("\n**Design files** (b opens): " + ", ".join(os.path.basename(x) for x in self.files))
        self.query_one("#md", Markdown).update("\n\n---\n\n".join(md) or "_No brief for this ticket._")
        self.load_checks()
        self.set_interval(2, self.lane_tick)
        self.lane_tick()

    @work(thread=True)
    def load_checks(self):
        out = gitinfo.checks(self.pr)
        order = {"fail": 0, "pending": 1, "cancel": 2, "skipping": 3, "pass": 4}
        style = {"fail": "bold red", "pending": "yellow", "pass": "green", "skipping": "dim", "cancel": "dim"}
        t = self.query_one("#checks", DataTable)
        self.app.call_from_thread(lambda: [t.add_row(c["name"], Text(c["bucket"], style=style.get(c["bucket"], "")))
                                           for c in sorted(out, key=lambda c: order.get(c["bucket"], 9))])

    @work(thread=True, exclusive=True, group="pr-block")
    def lane_tick(self):
        if self.pr["block"]:
            content = rexapi.call(self.pr["block"]["id"], "format", scrollback=False, format="vt").get("content", "")
            self.app.call_from_thread(self.query_one("#pr-block", Static).update, vt_text(content))

    def action_boards(self):
        if not self.files:
            return self.notify("no design files named in the brief", severity="warning")
        for p in self.files:
            rexapi.rex("open", p)


class ParentScreen(Screen):
    """A parent ticket's children and where each stands."""
    BINDINGS = [Binding("escape", "app.pop_screen", "Back")]
    CSS = "#kids { border: round $primary; }"

    def __init__(self, par):
        super().__init__()
        self.par = par

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        yield DataTable(id="kids", cursor_type="row", zebra_stripes=True)
        yield Footer()

    def on_mount(self):
        self.title, self.sub_title = self.par["id"], self.par["title"]
        t = self.query_one("#kids", DataTable)
        t.add_columns("ticket", "stage", "pr", "ci", "proof", "block", "title")
        stage_style = {"done": "bold green", "review": "bold cyan", "doing": "yellow", "todo": "dim"}
        for c in self.par["children"]:
            pr = c["pr"]
            t.add_row(Text(c["id"], style="bold"), Text(c["stage"], style=stage_style[c["stage"]]),
                      pr_label(pr) if pr else "-", cell(pr["ci"] or "-", C.get(pr["ci"], "2")) if pr else "-",
                      cell(pr["cell"], rec_code(pr["cell"])) if pr else "-", block_cell(pr and pr["block"]), c["title"][:70],
                      key=f"{pr['repo']}#{pr['n']}" if pr else c["id"])

    def on_data_table_row_selected(self, ev):
        pr = self.app.prs_by_key.get(ev.row_key.value)
        if pr:
            self.app.push_screen(TicketScreen(pr))


class Table(DataTable):
    """A DataTable whose right-click copies the row's Rex block id (or PR url)."""

    def on_mouse_down(self, ev):
        if ev.button == 3 and self.row_count:
            row = self.hover_coordinate.row
            self.move_cursor(row=row)
            self.app.copy_ref(self.coordinate_to_cell_key(Coordinate(row, 0)).row_key.value)
            ev.stop()


class RecorderScreen(Screen):
    """Recorder blocks, what is due for proof, what they recorded, and controls over them."""
    BINDINGS = [Binding("escape", "app.pop_screen", "Back"), ("R", "record", "Record selected PR"), ("A", "auto", "Toggle auto"),
                ("o", "open", "Open proof / PR"), ("j", "jump", "Open recorder block"), ("y", "app.copy", "Copy block id")]
    CSS = """#about { height: auto; padding: 0 1; border: round $primary; }
    #recs { height: auto; border: round $success; } #due { height: auto; max-height: 35%; border: round $warning; }
    #reqs { height: 1fr; border: round $accent; }"""

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        yield Static(id="about")
        yield Table(id="recs", cursor_type="row")
        yield Table(id="due", cursor_type="row", zebra_stripes=True)
        yield Table(id="reqs", cursor_type="row", zebra_stripes=True)
        yield Footer()

    def on_mount(self):
        self.title = "Recorders"
        self.query_one("#recs", DataTable).add_columns("", "recorder", "block id", "state", "age", "doing / last")
        self.query_one("#due", DataTable).add_columns("pr", "tickets", "proof", "ci", "worktree", "next")
        self.query_one("#reqs", DataTable).add_columns("pr", "tickets", "status", "recorder", "result")
        for i, t in (("#recs", "Recorder blocks"), ("#due", "Due for proof (R records the selected PR)"), ("#reqs", "Requests and results (o opens)")):
            self.query_one(i).border_title = t
        self.rows = []
        self.fill()
        self.load()
        self.set_interval(5, self.fill)

    @work(thread=True)
    def load(self):
        d = self.app.d
        self.rows = recorder.history(d["recorder"], d["recorders"], lambda b: rexapi.rex("capture", "-b", b, "--unwrap"), d["prs"])
        self.app.call_from_thread(self.fill)

    def due(self):
        """Open PRs the recorders cover whose proof is missing or stale, with what stands in the way."""
        d, rc = self.app.d, self.app.d["recorder"]
        out = []
        for p in d["prs"]:
            if p["state"] != "OPEN" or not recorder.covers(rc, p) or not (p["cell"] == "none" or p["cell"].startswith(("stale", "asked", "retake", "BLOCKED"))):
                continue
            why = ("draft" if p["draft"] else f"CI {p['ci'] or 'pending'}" if p["ci"] != "SUCCESS" else
                   "no local worktree for its branch" if not p.get("worktree") else "")
            out.append((p, why))
        return out

    def fill(self):
        d = self.app.d
        rc = d["recorder"]
        idle = recorder.idle(d["recorders"])
        a = Text()
        a.append("Recorder blocks are agents that record proof of a PR (what proof is comes from their proof skill) and post it\n")
        setup = ("self-serve: each recording boots the PR's worktree on its own isolated server (their proof skill)" if recorder.self_serve(rc)
                 else "shared server: R asks the orchestrator to point the dev server first; auto-record is disabled")
        a.append("as a PR comment whose first line names the commit. The Board sends them ")
        a.append(rc["request"].format(n="<pr>", worktree="<worktree>", tickets="<tickets>", repo="<repo>"), style="bold")
        a.append(" and reads back ")
        a.append(f"{rc['done']} #n <url>", style="bold green")
        a.append(" or ")
        a.append(rc["blocked"], style="bold red")
        a.append(". Proof goes stale when non-test files change after the recorded commit.\n")
        a.append("auto ", style="dim")
        a.append(" ON " if rc["auto"] else " OFF ", style="bold black on green" if rc["auto"] else "bold white on grey35")
        a.append("  (A toggles: when on, idle recorders take due PRs with green CI by themselves)   ", style="dim")
        a.append(f"{len(idle)} of {len(d['recorders'])} idle", style="bold")
        a.append(f"   repos: {', '.join(rc['repos']) or 'all'}   match: {rc['match']}\n", style="dim")
        a.append("setup ", style="dim")
        a.append(setup, style="bold" if recorder.self_serve(rc) else "bold yellow")
        self.query_one("#about", Static).update(a)

        def recs():
            for b in d["recorders"]:
                verb = rc["request"].split()[0]
                asks = re.findall(rf"^› ({re.escape(verb)} #\d+[^\n]{{0,80}})", b["screen"], re.M)
                mark = ("◉", f"bold {WORKING}") if b["state"] == "working" else ("●", "green") if b in idle else ("○", "yellow")
                r.add_row(Text(mark[0], style=mark[1]), Text(b["name"], style="bold"), Text(b["id"][-6:], style="#a9b1d6"), cell(b["state"]),
                          age_cell(b["since"]), Text(asks[-1] if asks else (b["now"] or "")[:110], style="" if b["state"] == "working" else "dim"), key=b["id"])

        def due():
            for p, why in self.due():
                nxt = Text(why, style="dim") if why else Text("ready: R records it" + (" (auto will)" if rc["auto"] and recorder.self_serve(rc) else " via orchestrator" if not recorder.self_serve(rc) else ""), style="bold green")
                q.add_row(Text(pr_label(p), style="#7dcfff"), ",".join(p["tickets"]), cell(p["cell"], rec_code(p["cell"])),
                          cell(p["ci"] or "-", C.get(p["ci"], "2")), Text(p.get("worktree") or "–", style="dim"), nxt, key=f"{p['repo']}#{p['n']}")

        def hist():
            style = {"recorded": "bold green", "blocked": "bold white on red", "in progress": f"bold {WORKING}", "no result": "yellow"}
            for i, (n, tks, status, rec, detail) in enumerate(self.rows):
                h.add_row(f"#{n}", tks[:30], Text(status, style=style[status]), rec, Text(detail, style="dim"), key=f"h{i}")

        r, q, h = self.query_one("#recs", DataTable), self.query_one("#due", DataTable), self.query_one("#reqs", DataTable)
        self.app.keep(r, recs)
        self.app.keep(q, due)
        self.app.keep(h, hist)

    def action_record(self):
        q = self.query_one("#due", DataTable)
        if not q.row_count:
            return self.notify("nothing due", severity="warning")
        pr = self.app.prs_by_key.get(q.coordinate_to_cell_key(q.cursor_coordinate).row_key.value)
        why = dict((p["n"], w) for p, w in self.due()).get(pr["n"]) if pr else "?"
        if why and "worktree" in why:  # the recorder records from the local worktree
            return self.notify(why, severity="warning")
        rec = self.query_one("#recs", DataTable)
        chosen = self.app.blocks_by_id.get(rec.coordinate_to_cell_key(rec.cursor_coordinate).row_key.value) if rec.row_count else None
        free = recorder.idle(self.app.d["recorders"])
        target = chosen if chosen in free else (free[0] if free else None)
        if not target:
            return self.notify("no idle recorder", severity="warning")
        rc = self.app.d["recorder"]
        if not recorder.self_serve(rc):
            try:
                name = effort.kickoff_text(self.app.cfg, self.app.d["agent_blocks"], recorder.via_orchestrator(rc, pr, target))
            except Exception as e:
                return self.notify(str(e), severity="error")
            return self.notify(f"asked {name} to point the dev server and dispatch it", title="Via orchestrator")
        st = effort.load_state(self.app.cfg)
        msg = recorder.request(rc, pr, target, st)
        effort.save_state(self.app.cfg, st)
        self.notify(msg, title=f"→ {target['name']}")

    def action_auto(self):
        cfg = self.app.cfg
        if not cfg.get("_path"):
            return self.notify("no config file; run rex-effort init", severity="warning")
        raw = json.load(open(cfg["_path"]))
        raw.setdefault("recorder", {})["auto"] = not self.app.d["recorder"]["auto"]
        with open(cfg["_path"], "w") as f:
            json.dump(raw, f, indent=2)
            f.write("\n")
        cfg["recorder"] = raw["recorder"]
        self.app.d["recorder"] = recorder.conf(cfg)
        self.notify(f"auto-record {'ON' if raw['recorder']['auto'] else 'OFF'}", title="Recorders")
        self.fill()

    def action_open(self):
        f = self.focused
        if f is None or not isinstance(f, DataTable) or not f.row_count:
            return
        key = f.coordinate_to_cell_key(f.cursor_coordinate).row_key.value
        if f.id == "reqs":
            detail = self.rows[int(key[1:])][4]
            url = detail if detail.startswith("http") else None
        else:
            url = (self.app.prs_by_key.get(key) or {}).get("url")
        if url:
            rexapi.rex("open", url)

    def action_jump(self):
        t = self.query_one("#recs", DataTable)
        if t.row_count:
            rexapi.show_in_window(self.app.d["sid"], t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)


class SettingsScreen(Screen):
    """Every setting as this effort resolves it, where each value comes from, and what is broken."""
    BINDINGS = [Binding("escape", "app.pop_screen", "Back"), ("c", "edit", "Change for this effort"), ("g", "edit_global", "Change for every effort"),
                ("p", "problems", "Only problems")]
    CSS = "#rows { height: 1fr; border: round $primary; } #detail { height: auto; max-height: 40%; padding: 0 1; border: round $accent; }"
    STYLE = {"effort": "bold #e0af68", "global": "#7dcfff", "built-in": "dim"}

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        yield Table(id="rows", cursor_type="row", zebra_stripes=True)
        yield Static(id="detail")
        yield Footer()

    def on_mount(self):
        self.title = "Settings"
        self.query_one("#rows", DataTable).add_columns("area", "setting", "from", "value", "problem")
        self.only, self.rows = False, {}
        self.fill()

    def fill(self):
        t = self.query_one("#rows", DataTable)
        t.clear()
        try:
            rows = effort.settings(self.app.cfg)
        except (Exception, SystemExit) as e:
            return self.app.notify(str(e), severity="error")
        self.rows = {r["key"]: r for r in rows}
        bad = sum(bool(r["problem"]) for r in rows)
        last = None
        for r in rows:
            if self.only and not r["problem"]:
                continue
            v = r["value"] if isinstance(r["value"], str) else json.dumps(r["value"])
            head, last = ("" if r["area"] == last else r["area"]), r["area"]
            t.add_row(Text(head, style="bold #bb9af7"), Text(r["key"], style="bold" if r["source"] == "effort" else ""), Text(r["source"], style=self.STYLE.get(r["source"], "")),
                      v.replace("\n", " ")[:70], Text(r["problem"][:60], style="bold red"), key=r["key"])
        t.border_title = (f"{len(rows)} settings, {bad} with a problem · from: effort = this effort's config, global = ~/.rex-effort/burst.json, "
                          "built-in = the starter · c changes the selected one for this effort, g for every effort")

    def selected(self):
        t = self.query_one("#rows", DataTable)
        return t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value if t.row_count else None

    def on_data_table_row_highlighted(self, ev):
        r = self.rows.get(ev.row_key.value)
        if r:
            v = r["value"] if isinstance(r["value"], str) else json.dumps(r["value"], indent=2)
            self.query_one("#detail", Static).update(Text(f"{r['key']}  ({r['source']})\n{v}" + (f"\n!! {r['problem']}" if r["problem"] else "")))

    def action_problems(self):
        self.only = not self.only
        self.fill()

    def action_edit(self, pre=""):
        key = self.selected()
        if key:
            self.app.pop_screen()
            self.app.action_config(f"{pre}{key} ")

    def action_edit_global(self):
        if (self.selected() or "").startswith("burst."):
            self.action_edit("--global ")
        else:
            self.app.notify("only burst.* settings are global; this one belongs to the effort", severity="warning")


class Cockpit(App):
    CSS = """
    TabbedContent { height: 1fr; }
    DataTable { background: transparent; scrollbar-size-vertical: 1; }
    DataTable > .datatable--cursor { background: $boost; text-style: bold; }
    #inbox { height: auto; max-height: 50%; border: round $warning; }
    #ctx { height: 1fr; border: round $secondary; overflow-y: auto; }
    #reply { display: none; border: tall $warning; }
    #reply.show { display: block; }
    #kpis { height: auto; padding: 0 1; }
    #parents { height: auto; max-height: 25%; border: round $success; }
    #prs { height: 1fr; border: round $primary; }
    #kick, #burst, #cfg { display: none; }
    #kick.show, #burst.show, #cfg.show { display: block; }
    #blocks { height: auto; max-height: 45%; border: round $accent; }
    #screen { display: none; height: 35%; border: round $success; overflow-y: auto; }
    #screen.show { display: block; }
    #status { height: 1; padding: 0 1; color: $text-muted; }
    """
    BINDINGS = [
        ("1", "tab('inbox')", "Inbox"), ("2", "tab('status')", "Status"), ("v", "preview", "Preview"),
        ("m", "merge", "Merge page"), ("j", "jump", "Open block"), ("e", "reply", "Reply"), ("y", "copy", "Copy block id"), ("k", "kickoff", "Kick off"),
        ("b", "burst", "Burst"), ("c", "config", "Config"), ("S", "settings", "Settings"), ("d", "dismiss", "Dismiss ask"), ("x", "retire", "Retire"), ("s", "detach", "Detach all"),
        ("Q", "recorders", "Recorders"), ("a", "all", "Old PRs"), ("r", "refresh", "Refresh"), ("q", "quit_twice", "Quit (twice)"),
    ]

    def __init__(self, cfg):
        super().__init__()
        self.cfg, self.d = cfg, None
        self.prs_by_key, self.blocks_by_id, self.selected_block, self.reply_to = {}, {}, None, None
        self.show_old, self.armed = False, (None, 0.0)
        self.detach_memo = {"known": None, "first": {}}  # effort.auto_detach's: seeded by the first full refresh
        self.lock = None   # effort.engine's lock while this Board is the engine; serve is when it runs first
        self.dirty, self.stopping, self.watch_proc = threading.Event(), False, None

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        with TabbedContent(initial="inbox-tab"):
            with TabPane("Inbox", id="inbox-tab"):
                yield Table(id="inbox", cursor_type="row", zebra_stripes=True)
                yield Static(id="ctx")
                yield Input(id="reply", placeholder="Reply — Enter types it into the block")
            with TabPane("Status", id="status-tab"):
                yield Static(id="kpis")
                yield DataTable(id="parents", cursor_type="row", zebra_stripes=True)
                yield Table(id="blocks", cursor_type="row")
                yield Static(id="screen")
                yield Table(id="prs", cursor_type="row", zebra_stripes=True)
                yield Input(id="kick", placeholder="Ticket to kick off, e.g. DEMO-14 — Enter sends to the orchestrator")
                yield Input(id="burst", placeholder="Burst: [-p PROFILE] [--repo PATH | --dir PATH] task — without a place, the orchestrator's checkout")
                yield Input(id="cfg", placeholder="Config: KEY VALUE to set, KEY alone to unset, e.g. burst.profiles.ui.model claude-opus-4-1; start with --global for every effort")
        yield Static("loading…", id="status")
        yield Footer()

    # ids for TabbedContent.active
    def action_tab(self, name):
        self.query_one(TabbedContent).active = f"{name}-tab"

    def on_mount(self):
        self.theme = self.cfg.get("theme", "tokyo-night")
        self.title = self.cfg["name"]
        self.query_one("#inbox", DataTable).add_columns("", "what", "detail", "age")
        self.query_one("#parents", DataTable).add_columns("parent", "progress", "done", "review", "todo", "title")
        self.query_one("#prs", DataTable).add_columns("ticket", "pr", "state", "ci", "review", "proof", "linear", "block", "title")
        self.query_one("#inbox").border_title = "Needs you"
        self.query_one("#ctx").border_title = "Context"
        self.query_one("#parents").border_title = "Progress by parent ticket"
        self.query_one("#prs").border_title = "Pull requests"
        self.query_one("#blocks", DataTable).add_columns("", "block", "block id", "ticket / task", "pr", "holds", "age", "now")
        self.query_one("#screen").border_title = "Screen"
        self.action_refresh()
        self.set_interval(self.cfg["interval"], self.action_refresh)
        self.set_interval(60, self.fast)
        self.set_interval(2, self.screen_tick)
        self.set_interval(120, self.portfolio)
        self.portfolio()
        for fn in (self.listen, self.debounce):
            threading.Thread(target=fn, daemon=True).start()

    def on_resize(self, ev):
        self.screen.set_class(ev.size.width < 110, "narrow")

    def on_unmount(self):
        self.stopping = True
        if self.watch_proc:
            self.watch_proc.kill()

    # ---------- data ----------
    @work(thread=True, exclusive=True, group="full")
    def action_refresh(self):
        self.call_from_thread(self.status, "refreshing…")
        try:
            d = effort.collect(self.cfg, dry=not self.engine())
        except Exception as e:
            self.call_from_thread(self.status, f"[red]refresh failed:[/] {e}")
            return
        self.call_from_thread(self.show, d)

    @work(thread=True, exclusive=True, group="portfolio")
    def portfolio(self):
        parts = []
        for label, c in rexapi.portfolio():
            parts.append(f"{label} ⟳{c.get('working', 0)} ✋{c.get('blocked', 0)} ✓{c.get('done', 0) + c.get('idle', 0)}")
        self.call_from_thread(setattr, self, "sub_title", " │ ".join(parts))

    def listen(self):
        while not self.stopping:
            try:
                sid = rexapi.session_id(self.cfg["session"])
                p = self.watch_proc = subprocess.Popen([rexapi.REX, "do", "-s", sid, WATCH], stdout=subprocess.PIPE,
                                                       stderr=subprocess.DEVNULL, text=True)
                for line in p.stdout:
                    if line.startswith("{"):
                        self.dirty.set()
            except Exception:
                pass
            time.sleep(3)

    def debounce(self):
        while not self.stopping:
            self.dirty.wait()
            time.sleep(1)
            self.dirty.clear()
            try:
                self.call_from_thread(self.fast)
            except Exception:
                return

    @work(thread=True, exclusive=True, group="fast")
    def fast(self):
        if not self.d:
            return
        try:
            bl = effort.blocks(self.cfg, self.d["sid"])
        except Exception:
            return
        if self.engine():
            self.auto_detach(bl)
            try:
                agents = [b for b in bl if b["role"] in ("agent", "orchestrator")]
                effort.notify(self.cfg, effort.signals(self.cfg, agents, effort.load_state(self.cfg), write=True))
            except Exception as e:
                self.call_from_thread(self.notify, str(e)[:200], title="Could not notify the orchestrator", severity="error")
        st = effort.load_state(self.cfg)
        self.call_from_thread(self.apply_blocks, bl, st)

    def engine(self):
        """True while this Board is the effort's engine (it nudges, notifies, auto-detaches): only while no
        rex-effort serve runs, so nothing is done twice and a Board on older code never acts in serve's place. Asked
        again each time: serve may have gone, or come back."""
        from . import serve
        if serve.alive():  # serve is the engine whenever it runs: a Board that took over while it restarted gives way
            if self.lock is not None:
                self.lock.close()
                self.lock = None
            return False
        if self.lock is None:
            self.lock = effort.engine(self.cfg, "board")
        return self.lock is not None

    def auto_detach(self, bl):
        """effort.auto_detach, with what it did shown. Not before the first full refresh (it seeds the known blocks)."""
        if self.d is None:
            return
        for b, err in effort.auto_detach(self.cfg, self.d["sid"], bl, self.detach_memo):
            if err:
                self.call_from_thread(self.notify, err, title=f"Could not detach {b['name']}", severity="error")
            else:
                self.call_from_thread(self.notify, f"{b['folder']}/{b['name']}", title="Detached new block")

    def apply_blocks(self, bl, st):
        effort.patch_blocks(self.cfg, self.d, bl, st)  # what only the full refresh computes (PRs, git) is carried over
        self.render_all()

    def show(self, d):
        self.d = d
        if self.detach_memo["known"] is None:
            self.detach_memo["known"] = {b["id"] for b in d["blocks"]}
        self.render_all()
        auto = "[green]auto-record[/]" if d["recorder"] and d["recorder"]["auto"] else ""
        lin = "" if d["linear"] else "[dim]linear off[/]"
        sent = "  ".join(f"[green]→ {n}[/] {m[:50]}" for n, m in d["sent"])
        bits = [f"updated {d['at']:%H:%M:%S}", f"{len(d['repos'])} repos", auto, lin, sent]
        self.status(" · ".join(b for b in bits if b))

    def status(self, msg):
        self.query_one("#status", Static).update(msg)

    def render_all(self):
        self.blocks_by_id = {b["id"]: b for b in self.d["blocks"]}
        self.prs_by_key = {f"{p['repo']}#{p['n']}": p for p in self.d["prs"]}
        self.render_inbox()
        self.render_status()
        self.render_tree()
        self.tab_badge()

    def tab_badge(self):
        """Live counts in the Board window's own label, so the Rex window list (Mac and iOS) shows them."""
        d = self.d
        n = {s: sum(b["state"] == s for b in d["agent_blocks"]) for s in ("working", "blocked")}
        label = " ".join(["Board", f"⟳{n['working']}"] + ([f"✋{n['blocked']}"] if n["blocked"] else [])
                         + ([f"✉{len(d['asks']) + len(d['merge']) + len(d['done'])}"] if d["asks"] or d["merge"] or d["done"] else []))
        win = next((b["window"] for b in d["blocks"] if b["placed"] and (b["wlabel"] or "").startswith("Board")), None)
        if win and label != getattr(self, "_badge", None):
            self._badge = label
            try:
                rexapi.api(d["sid"], "session.set_window_label", window_id=win, label=label)
            except Exception:
                pass

    @staticmethod
    def keep(table, fill):
        key = None
        if table.row_count:
            try:
                key = table.coordinate_to_cell_key(table.cursor_coordinate).row_key.value
            except Exception:
                pass
        table.clear()
        fill()
        if key is not None:
            try:
                table.move_cursor(row=table.get_row_index(key))
            except Exception:
                pass

    # ---------- inbox ----------
    def render_inbox(self):
        d, t = self.d, self.query_one("#inbox", DataTable)

        def fill():
            for p in d["merge"]:
                t.add_row(Text(" MERGE ", style="bold black on green"), Text(f"{','.join(p['tickets'])} · {pr_label(p)}", style="bold"),
                          Text(p["title"][:90]), "", key=f"pr:{p['repo']}#{p['n']}")
            for b in d["asks"]:
                t.add_row(Text(" ASK ", style="bold black on yellow" if b["sure"] else "bold black on grey50"), Text(b["name"], style="bold"),
                          Text(b["question"][:120]), age_cell(b["since"]), key=f"ask:{b['id']}")
            for b in d["done"]:
                t.add_row(Text(" DONE ", style="bold black on cyan"), Text(b["name"], style="bold"),
                          Text(b["done"][:120]), age_cell(b["since"]), key=f"done:{b['id']}")
        self.keep(t, fill)
        n = t.row_count
        working = sum(b["state"] == "working" for b in d["agent_blocks"])
        t.border_title = f"Needs you ({n})" if n else f"Nothing needs you · {working} agent blocks working"
        self.query_one(TabbedContent).get_tab("inbox-tab").label = f"Inbox ({n})" if n else "Inbox"
        self.render_ctx()

    def inbox_selection(self):
        t = self.query_one("#inbox", DataTable)
        if not t.row_count:
            return None, None
        key = t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value
        kind, _, rest = key.partition(":")
        return kind, (self.prs_by_key.get(rest) if kind == "pr" else self.blocks_by_id.get(rest))

    def render_ctx(self):
        kind, obj = self.inbox_selection()
        ctx, reply = self.query_one("#ctx", Static), self.query_one("#reply", Input)
        reply.set_class(kind == "ask", "show")
        if kind == "ask" and obj:
            self.reply_to = obj
            reply.placeholder = f"e: reply to {obj['name']} — Enter types it into the block · enter on the row opens the block"
            ctx.border_title = f"{obj['name']} · {obj['state']} {rexapi.age(obj['since'])}"
            self.selected_block = obj
        elif kind == "done" and obj:
            ctx.border_title = f"{obj['name']} · done {rexapi.age(obj['since'])} · d dismisses · enter opens the block"
            self.selected_block = obj
        elif kind == "pr" and obj:
            f = Text()
            f.append(obj["title"] + "\n", style="bold")
            f.append(obj["url"] + "\n\n", style="#7dcfff")
            f.append("ci ") + f.append_text(cell(obj["ci"], C.get(obj["ci"], "")))
            f.append("   review ") + f.append_text(cell(obj["review"], C.get(obj["review"], "")))
            f.append("   proof ") + f.append_text(cell(obj["cell"], rec_code(obj["cell"])))
            f.append("\n\nm opens the merge page · enter for detail", style="dim")
            ctx.update(f)
            ctx.border_title = "Ready to merge"
            self.selected_block = obj["block"]
        else:
            ctx.update(Text("Agents are working. Questions they end with the ask marker and PRs ready to merge show up here.", style="dim"))

    def on_data_table_row_highlighted(self, ev):
        tid = ev.data_table.id
        if tid == "inbox":
            self.render_ctx()
        elif tid == "blocks":
            self.selected_block = self.blocks_by_id.get(ev.row_key.value)
            self.query_one("#screen").border_title = f"Screen · {self.selected_block['name']}" if self.selected_block else "Screen"
            self.screen_tick()
            pr = self.selected_block and self.selected_block.get("prs") and self.selected_block["prs"][0]
            if pr:
                try:
                    p = self.query_one("#prs", DataTable)
                    p.move_cursor(row=p.get_row_index(f"{pr['repo']}#{pr['n']}"), scroll=True)
                except Exception:
                    pass
        elif tid == "prs":
            pr = self.prs_by_key.get(ev.row_key.value)
            self.selected_block = pr and pr["block"]

    def on_data_table_row_selected(self, ev):
        tid, key = ev.data_table.id, ev.row_key.value
        if tid == "inbox":
            kind, obj = self.inbox_selection()
            if kind in ("ask", "done"):
                self.action_jump()
            elif kind == "pr" and obj:
                self.push_screen(TicketScreen(obj))
        elif tid == "blocks" and key in self.blocks_by_id:
            self.action_jump()
        elif tid == "prs" and key in self.prs_by_key:
            self.push_screen(TicketScreen(self.prs_by_key[key]))
        elif tid == "parents":
            par = next((p for p in self.d["progress"] if p["id"] == key), None)
            if par:
                self.push_screen(ParentScreen(par))

    def on_input_submitted(self, ev):
        text = ev.value.strip()
        ev.input.value = ""
        if ev.input.id == "reply" and text and self.reply_to:
            effort.answer(self.cfg, self.reply_to, text)
            self.notify(f"sent to {self.reply_to['name']}", title="Replied")
            self.query_one("#inbox", DataTable).focus()
            self.d["asks"] = [b for b in self.d["asks"] if b["id"] != self.reply_to["id"]]
            self.render_inbox()
        elif ev.input.id == "burst" and text:
            self.start_burst(text)
            ev.input.remove_class("show")
        elif ev.input.id == "cfg" and text:
            glob = text.startswith("--global ")
            key, _, value = text.removeprefix("--global ").strip().partition(" ")
            try:
                if not (glob or self.cfg.get("_path")):
                    raise RuntimeError("this session has no effort config; run rex-effort init")
                path, key = (burst.GLOBAL, key.removeprefix("burst.")) if glob else (self.cfg["_path"], key)
                self.notify(effort.config_edit(path, key, value.strip() or None, unset=not value.strip()), title="Config saved")
                self.cfg = effort.load(self.cfg["_path"])
            except (Exception, SystemExit) as e:
                self.notify(str(e), severity="error")
            ev.input.remove_class("show")
        elif ev.input.id == "kick" and text:
            try:
                name = effort.kickoff(self.cfg, self.d["sid"], self.d["agent_blocks"], text.upper())
                self.notify(f"{name}: {self.cfg['kickoff'].format(ticket=text.upper())}", title="Kicked off")
            except Exception as e:
                self.notify(str(e), severity="error")
            ev.input.remove_class("show")

    # ---------- status ----------
    def render_status(self):
        d = self.d
        open_prs = [p for p in d["prs"] if p["state"] == "OPEN"]
        failing = sum(p["ci"] in ("FAILURE", "ERROR") for p in open_prs)
        working = sum(b["state"] == "working" for b in d["agent_blocks"])
        k = Text()

        def kpi(n, label, style):
            k.append(f" {n} ", style=f"bold reverse {style}")
            k.append(f" {label}   ")
        kpi(len(d["merge"]), "ready to merge", "green")
        kpi(len(d["asks"]), "questions", "yellow")
        kpi(len(open_prs), "open PRs", "cyan")
        kpi(failing, "CI failing", "red" if failing else "grey50")
        kpi(len(d["merged_today"]), "merged today", "magenta")
        kpi(working, f"of {len(d['agent_blocks'])} agent blocks working", WORKING)
        self.query_one("#kpis", Static).update(k)
        t = self.query_one("#parents", DataTable)

        def fill_parents():
            for par in d["progress"]:
                kids = par["children"]
                bar = Text()
                for c in sorted(kids, key=lambda c: ["done", "review", "doing", "todo"].index(c["stage"])):
                    ch, style = STAGE[c["stage"]]
                    bar.append(ch * 2, style=style)
                cnt = {s: sum(c["stage"] == s for c in kids) for s in STAGE}
                t.add_row(Text(par["id"], style="bold"), bar, Text(str(cnt["done"]), style="green"),
                          Text(str(cnt["review"] + cnt["doing"]), style="cyan"), Text(str(cnt["todo"]), style="dim"),
                          par["title"][:60], key=par["id"])
        self.keep(t, fill_parents)
        t.border_title = "Progress by parent ticket" + ("" if d["progress"] else " — set tickets_dir or LINEAR_API_KEY")
        p = self.query_one("#prs", DataTable)

        def fill_prs():
            for pr in d["prs"]:
                if not (pr["recent"] or self.show_old):
                    continue
                live = pr["state"] == "OPEN"
                p.add_row(Text(",".join(pr["tickets"]), style="bold white" if live else "dim"),
                          Text(pr_label(pr), style="#7dcfff" if live else "dim"), cell(pr["state"]),
                          cell(pr["ci"] or "-", C.get(pr["ci"], "2")), cell(pr["review"] or "-", C.get(pr["review"], "2")),
                          cell(pr["cell"], rec_code(pr["cell"])), linear_cell(pr.get("linear")), block_cell(pr["block"]),
                          Text(pr["title"][:70], style="" if live else "dim"), key=f"{pr['repo']}#{pr['n']}")
        self.keep(p, fill_prs)
        p.border_title = f"Pull requests ({len(open_prs)} open" + (f", {d['old']} older hidden — a)" if d["old"] and not self.show_old else ")")

    # ---------- blocks ----------
    def render_tree(self):
        """Every block in the session, grouped by folder (its label's prefix), needs-you first, with what it is doing now."""
        d, t = self.d, self.query_one("#blocks", DataTable)
        shown = [b for b in d["blocks"] if b["role"] != "cockpit"]
        asking = {b["id"] for b in d["asks"]}
        finished = {b["id"] for b in d["done"]}
        order = {"orchestrator": 0, "agent": 1, "recorder": 2, "service": 3, "shell": 4}
        folders = {}
        for b in sorted(shown, key=lambda b: (order.get(b["role"], 9), b["folder"], b["id"] not in asking, b["state"] != "working", b["name"])):
            folders.setdefault("★ Orchestration" if b["role"] == "orchestrator" else b["folder"], []).append(b)

        def fill():
            for name, items in folders.items():
                n = sum(b["id"] in asking for b in items)
                t.add_row(Text(""), Text(name, style="bold underline"), "", "", "", "", Text(""), Text(f"{len(items)} blocks" + (f" · {n} need you" if n else ""),
                          style="bold yellow" if n else "dim"), key=f"f:{name}")
                for b in items:
                    ask = b["id"] in asking
                    mark = ("✋", "bold white on red") if b["state"] == "blocked" else ("?", "bold black on yellow") if ask else \
                        {"working": ("◉", f"bold {WORKING}"), "done": ("●", "green"), "idle": ("○", "yellow")}.get(b["state"], ("·", "dim"))
                    done = b["id"] in finished
                    left = b.get("unfinished") if b["state"] != "working" else ""
                    now = b["question"] if ask else ("DONE: " + b["done"]) if done else ("unfinished: " + left) if left else b.get("now", "")
                    style = "bold yellow" if ask else "bold cyan" if done else "#e0af68" if left else "" if b["state"] == "working" else "dim"
                    tks = b.get("tickets", [])
                    what = Text(",".join(tks[:2]) + (f" +{len(tks) - 2}" if len(tks) > 2 else ""), style="bold") if tks else \
                        Text((b.get("task") or "–")[:40], style="dim")
                    hold = " ".join(x for x in (effort.held(b), "shared" if b.get("shared") else "") if x)
                    pr = b.get("prs") and b["prs"][0]
                    t.add_row(Text(f" {mark[0]} ", style=mark[1]), Text("  " + b["name"], style=f"bold {WORKING}" if b["state"] == "working" and not ask else "bold" if ask else ""),
                              Text(b["id"][-6:], style="#a9b1d6"),
                              what,
                              Text(pr_label(pr), style="#7dcfff" if pr["state"] == "OPEN" else "dim") if pr else Text("–", style="dim"),
                              Text(hold[:24] or "–", style="#e0af68" if hold else "dim"),
                              Text(rexapi.age(b["since"]), style="dim"), Text(now[:140], style=style), key=b["id"])
        self.keep(t, fill)
        working = sum(b["state"] == "working" for b in shown)
        t.border_title = f"Blocks ({len(shown)} · {working} working" + (f" · {len(asking)} need you" if asking else "") + ") · enter opens · v preview"

    @work(thread=True, exclusive=True, group="screen")
    def screen_tick(self):
        blk = self.selected_block
        tab = self.query_one(TabbedContent).active
        if not blk or tab not in ("status-tab", "inbox-tab") or (tab == "status-tab" and not self.query_one("#screen").has_class("show")):
            return
        content = rexapi.call(blk["id"], "format", scrollback=False, format="vt").get("content", "")
        target = "#screen" if tab == "status-tab" else "#ctx"
        if tab == "inbox-tab":
            kind, _ = self.inbox_selection()
            if kind not in ("ask", "done"):
                return
            q = Text((blk["question"] if kind == "ask" else "DONE: " + blk["done"]) + "\n\n", style="bold yellow" if kind == "ask" else "bold cyan")
            self.call_from_thread(self.query_one(target, Static).update, q + vt_text(content))
            return
        self.call_from_thread(self.query_one(target, Static).update, vt_text(content))

    # ---------- actions ----------
    def current_pr(self):
        if isinstance(self.screen, TicketScreen):
            return self.screen.pr
        tab = self.query_one(TabbedContent).active
        if tab == "inbox-tab":
            kind, obj = self.inbox_selection()
            return obj if kind == "pr" else None
        if tab == "status-tab":
            t = self.query_one("#prs", DataTable)
            if t.row_count:
                return self.prs_by_key.get(t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)
        return None

    def action_jump(self):
        blk = self.screen.pr["block"] if isinstance(self.screen, TicketScreen) else self.selected_block
        if not blk:
            return self.notify("nothing selected that has a block", severity="warning")
        if blk["placed"]:
            rexapi.focus(self.d["sid"], blk["id"])
        else:
            rexapi.show_in_window(self.d["sid"], blk["id"])
            self.fast()

    def action_quit_twice(self):
        """q closes the Board window, so it takes two presses within 3 seconds."""
        if time.time() - getattr(self, "_quit_armed", 0) < 3:
            return self.exit()
        self._quit_armed = time.time()
        self.notify("press q again to close the Board (reopen: ⌥⌘S)", severity="warning", timeout=3)

    def copy_ref(self, key):
        """Copy a row's Rex block id (blocks, asks) or PR url to the Mac clipboard."""
        key = key.removeprefix("ask:").removeprefix("pr:")
        text = key if key.startswith("block:") else (self.prs_by_key.get(key) or {}).get("url")
        if not text:
            return
        subprocess.run(["pbcopy"], input=text, text=True)
        self.copy_to_clipboard(text)  # OSC 52, for remote terminals
        self.notify(text, title="Copied")

    def action_copy(self):
        t = self.focused if isinstance(self.focused, DataTable) else None
        if t is not None and t.row_count:
            self.copy_ref(t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)

    def action_preview(self):
        self.action_tab("status")
        self.query_one("#screen").toggle_class("show")
        self.query_one("#prs").display = not self.query_one("#screen").has_class("show")  # preview takes the PR table's place
        self.query_one("#blocks").focus()
        self.screen_tick()

    def action_reply(self):
        if self.inbox_selection()[0] == "ask":
            self.query_one("#reply", Input).focus()

    def action_merge(self):
        pr = self.current_pr()
        if not pr:
            return self.notify("select a PR", severity="warning")
        rexapi.rex("open", pr["url"])  # you merge in GitHub; the board never merges

    def action_open_rec(self):
        pr = self.current_pr()
        if pr and pr["rec"]:
            rexapi.rex("open", pr["rec"]["url"])

    def action_record(self):
        pr, rc = self.current_pr(), self.d and self.d["recorder"]
        if not (pr and recorder.covers(rc, pr)):
            return self.notify("no recorder covers this PR", severity="warning")
        free = recorder.idle(self.d["recorders"])
        if not free or not pr.get("worktree"):
            return self.notify("no idle recorder, or no worktree for this branch", severity="warning")
        st = effort.load_state(self.cfg)
        msg = recorder.request(rc, pr, free[0], st)
        effort.save_state(self.cfg, st)
        self.notify(f"{free[0]['name']}: {msg}", title="Recording requested")

    def action_burst(self):
        self.action_tab("status")
        self.query_one("#burst", Input).add_class("show").focus()

    def action_config(self, value=""):
        self.action_tab("status")
        box = self.query_one("#cfg", Input)
        box.value = value
        box.add_class("show").focus()
        box.cursor_position = len(value)

    def action_settings(self):
        self.push_screen(SettingsScreen())

    @work(thread=True, group="burst")
    def start_burst(self, text):
        """rex-effort burst with the typed arguments, in this effort; no place given: the orchestrator's checkout."""
        args = shlex.split(text)
        if not {"--repo", "--dir"} & set(args):
            orch = next((b for b in (self.d or {}).get("agent_blocks", []) if b["role"] == "orchestrator" and b.get("cwd")), None)
            if not orch:
                return self.call_from_thread(self.notify, "no orchestrator checkout to burst from: add --repo PATH or --dir PATH", severity="error")
            args = ["--repo", orch["cwd"]] + args
        cmd = [os.path.realpath(sys.argv[0]), "-e", self.cfg.get("_path") or self.cfg["session"], "burst"] + args
        p = subprocess.run(cmd, capture_output=True, text=True)
        out = (p.stdout or p.stderr).strip().splitlines()
        self.call_from_thread(self.notify, out[-1] if out else "no output", title="Burst started" if p.returncode == 0 else "Burst failed",
                              severity="information" if p.returncode == 0 else "error")

    def action_kickoff(self):
        self.action_tab("status")
        kick = self.query_one("#kick", Input)
        kick.add_class("show")
        kick.focus()

    def action_dismiss(self):
        kind, obj = self.inbox_selection()
        if kind in ("ask", "done") and obj:
            key = (obj.get("signal") or {}).get("at")  # a signal is dismissed by its time: the same text said again is news
            seen, text, lst = ("answered", key or obj["question"], "asks") if kind == "ask" else ("done_seen", key or obj["done"], "done")
            effort.update_state(self.cfg, lambda st: st[seen].__setitem__(obj["id"], text))
            self.d[lst] = [b for b in self.d[lst] if b["id"] != obj["id"]]
            self.render_inbox()

    def action_retire(self):
        blk = self.selected_block
        if not blk:
            return
        if self.armed[0] != blk["id"] or time.time() - self.armed[1] > 5:
            self.armed = (blk["id"], time.time())
            return self.notify(f"press x again to archive and close {blk['name']}", severity="warning")
        self.armed = (None, 0.0)
        if blk["state"] == "working":
            return self.notify(f"{blk['name']} is working; not retiring", severity="error")
        screen = effort.retire(self.cfg, blk)
        effort.record(self.cfg, "retire", by="board", block=blk["id"], name=blk["name"], screen=screen)
        self.notify(f"archived to {screen}", title=f"Retired {blk['name']}")
        self.fast()

    @work(thread=True, exclusive=True, group="detach")
    def action_detach(self):
        moved = effort.detach(self.cfg)
        self.call_from_thread(self.notify, f"{len(moved)} blocks detached into folders", title="Detached")
        self.call_from_thread(self.fast)

    def action_recorders(self):
        if self.d and self.d["recorder"]:
            self.push_screen(RecorderScreen())
        else:
            self.notify("no recorder plugin in this effort's config", severity="warning")

    def action_all(self):
        self.show_old = not self.show_old
        if self.d:
            self.render_status()

    def action_refresh_now(self):
        self.action_refresh()


def run(cfg):
    Cockpit(cfg).run()
