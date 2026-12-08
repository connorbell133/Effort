"""Colors and the plain-text board (for scripts and narrow terminals without the TUI)."""
from .rexapi import age, WAITING

C = {"working": "1;38;2;255;79;216",  # hot pink: cyan read as the grey of idle rows "blocked": "1;97;41", "done": "1;32", "idle": "33",
     "SUCCESS": "32", "FAILURE": "1;31", "ERROR": "1;31", "PENDING": "33", "EXPECTED": "33",
     "APPROVED": "1;32", "REVIEW_REQUIRED": "33", "CHANGES_REQUESTED": "1;31",
     "OPEN": "1;97", "MERGED": "35", "CLOSED": "2", "claude-code": "38;5;208", "codex": "38;5;111"}


def paint(text, width=0, code=None, right=False):
    s = str(text)
    if width:
        s = s[:width].rjust(width) if right else s[:width].ljust(width)
    code = C.get(str(text), "") if code is None else code
    return f"\x1b[{code}m{s}\x1b[0m" if code else s


def age_code(ts):
    import datetime as dt
    if not ts:
        return "2"
    m = (dt.datetime.now(dt.timezone.utc) - ts).total_seconds() / 60
    return "2" if m < 15 else "33" if m < 120 else "31"


def rec_code(cell):
    return ("1;32" if cell.startswith("✓") else "1;31" if cell.startswith("stale") else "1;97;41" if cell == "BLOCKED"
            else "1;36" if "asked" in cell else "2")


def budget_text(b):
    out = []
    if "ctx_left" in b:
        out.append(paint(f"ctx {b['ctx_left']}% left", 0, "1;31" if b["ctx_left"] < 15 else ""))
    if "tokens" in b:
        out.append(b["tokens"])
    if "week" in b:
        out.append(paint(f"wk {b['week']}%", 0, "1;31" if b["week"] >= 90 else ""))
    return " ".join(out)


def head(title, code):
    return f"\n\x1b[1;{code}m▌ {title}\x1b[0m"


def board(d):
    lines = [f"\x1b[1;97;45m {d['session']} \x1b[0m \x1b[2m{d['at']:%H:%M:%S}\x1b[0m"]
    lines.append(head(f"INBOX ({len(d['merge']) + len(d['asks'])})", "93"))
    lines += [f"  {paint('MERGE', 7, '1;32')}{p['url']}  {','.join(p['tickets'])}" for p in d["merge"]]
    lines += [f"  {paint('ASK', 7, '1;33')}{paint(b['name'], 20, '1')} {b['question'][:100]}" for b in d["asks"]]
    lines.append(head("PROGRESS", "94"))
    for par in d["progress"]:
        n = len(par["children"])
        done = sum(c["stage"] == "done" for c in par["children"])
        lines.append(f"  {par['id']:<10}{done}/{n}  {par['title'][:60]}")
    lines.append(head("BLOCKS", "96"))
    for b in d["agent_blocks"]:
        lines.append(f"  {paint(b['folder'], 12, '2')}{paint(b['name'], 22, '1')} {paint(b['state'], 8)}{paint(age(b['since']), 6, age_code(b['since']), True)}")
    return "\n".join(lines)
