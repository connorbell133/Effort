"""Optional recorder plugin: agents that record proof of a PR when asked with a one-line request.

Config (all optional but 'match'):
  "recorder": {"match": "^recorder", "repos": ["owner/app"], "auto": false, "setup": "self",
               "request": "RECORD #{n} {worktree} {tickets}", "done": "RECORDED", "blocked": "RECORDER BLOCKED"}

A recorder is a burst of the "recorder" profile (rex-effort recorder-add): its prompt and proof skill are the
user's. setup "self" (default): each recorder boots the PR's worktree itself, so the Board can
send RECORD straight to it. "orchestrator": recorders film a shared dev server the orchestrator points at the PR, so
the Board asks the orchestrator instead and never auto-records.
"""
import datetime as dt
import re

from .gitinfo import changed_since
from .rexapi import age, parse_ts, type_into

DEFAULTS = {"match": "^recorder", "repos": [], "auto": False, "setup": "self", "request": "RECORD #{n} {worktree} {tickets}",
            "done": "RECORDED", "blocked": "RECORDER BLOCKED"}


def conf(cfg):
    """The recorder settings, or None. proof_marker is the effort's unless the recorder block overrides it."""
    return {**DEFAULTS, "proof_marker": cfg["proof_marker"], **cfg["recorder"]} if cfg.get("recorder") else None


def is_recorder(cfg, b):
    rc = conf(cfg)
    return bool(rc and re.search(rc["match"], b["name"], re.I))


def covers(rc, pr):
    return rc is not None and (not rc["repos"] or pr["repo"] in rc["repos"])


def cell(rc, pr, st, recorders, cache):
    """(label, wants a recording) for the PR's head commit."""
    if not covers(rc, pr):
        return "n/a", False
    blocked = any(re.search(rf"{re.escape(rc['blocked'])}.*#{pr['n']}\b", r["screen"]) for r in recorders)
    req = st["requested"].get(f"{pr['repo']}#{pr['n']}")
    asked = req and req["sha"] == pr["head"]
    if pr["rec"]:
        changed = changed_since(pr, pr["rec"]["sha"], cache)
        if not changed:
            return f"✓ {pr['rec']['sha'][:7]}", False
        if asked:
            return ("BLOCKED" if blocked else f"retake asked {age(parse_ts(req['at']))}"), False
        return f"stale: {len(changed)} file{'s' if len(changed) != 1 else ''}", True
    if asked:
        return ("BLOCKED" if blocked else f"asked {age(parse_ts(req['at']))}"), False
    return "none", True


def self_serve(rc):
    return rc is not None and rc.get("setup", "self") == "self"


def via_orchestrator(rc, pr, r):
    """The message for the orchestrator when recorders film a shared dev server it controls."""
    req = rc["request"].format(n=pr["n"], worktree=pr.get("worktree") or "", tickets=" ".join(pr["tickets"]), repo=pr["repo"])
    return (f"Please get proof for {pr['repo']}#{pr['n']}: point {r['name']}'s dev server at {pr.get('worktree')} "
            f"(head {pr['head'][:10]}), then send {r['name']}: {req}")


def idle(recorders):
    return [r for r in recorders if r["state"] in ("done", "idle") and not re.search(r"Working \(", r["screen"])]


def request(rc, pr, r, st, dry=False):
    msg = rc["request"].format(n=pr["n"], worktree=pr.get("worktree") or "", tickets=" ".join(pr["tickets"]), repo=pr["repo"])
    if pr["rec"]:
        msg += f" (retake: product files changed since {pr['rec']['sha'][:10]}; head {pr['head'][:10]})"
    if not dry:
        type_into(r["id"], msg, r.get("app"))
        st["requested"][f"{pr['repo']}#{pr['n']}"] = {"sha": pr["head"], "at": dt.datetime.now(dt.timezone.utc).isoformat(), "recorder": r["name"]}
    return msg


def history(rc, recorders, capture, prs):
    """Requests seen in recorder scrollback and how each ended, plus proofs on PRs older than that scrollback."""
    rows = []
    for b in recorders:
        text = capture(b["id"])
        for m in re.finditer(r"^› " + re.escape(rc["request"].split()[0]) + r" #(\d+)\s+(\S+)\s*([^\n(]*)", text, re.M):
            n, start = m.group(1), m.end()
            nxt = re.search(r"^› ", text[start:], re.M)
            body = text[start:start + nxt.start()] if nxt else text[start:]
            done = re.search(rf"{re.escape(rc['done'])} #{n}\s+(\S+)", body)
            blocked = re.search(re.escape(rc["blocked"]) + r"[^\n]*", body)
            status = "recorded" if done else "blocked" if blocked else "in progress" if not nxt else "no result"
            rows.append((n, m.group(3).strip(), status, b["name"], done.group(1) if done else (blocked.group(0)[:80] if blocked else "")))
    seen = {(n, s) for n, _, s, _, _ in rows}
    for p in prs:
        if p["rec"] and (str(p["n"]), "recorded") not in seen:
            rows.insert(0, (str(p["n"]), ",".join(p["tickets"]), "recorded", "-", p["rec"]["url"]))
    return rows[::-1]
