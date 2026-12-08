"""Ticket sources: Linear when LINEAR_API_KEY is set, else markdown briefs in a folder."""
import glob
import json
import os
import re
import time


_LINEAR = {"at": 0.0, "states": {}}


def linear_states(ids):
    """identifier → {name, type} from Linear, cached 5 minutes. Empty without LINEAR_API_KEY."""
    key = os.environ.get("LINEAR_API_KEY")
    want = sorted(set(ids))
    if not key or not want:
        return {}
    if time.time() - _LINEAR["at"] < 300 and all(t in _LINEAR["states"] for t in want):
        return _LINEAR["states"]
    q = "{" + " ".join(f'i{i}: issue(id: "{t}") {{ identifier state {{ name type }} }}' for i, t in enumerate(want)) + "}"
    import mimetypes  # these two cost 15+ ms to import: only when Linear is asked
    import urllib.request
    req = urllib.request.Request("https://api.linear.app/graphql", data=json.dumps({"query": q}).encode(),
                                 headers={"Content-Type": "application/json", "Authorization": key})
    try:  # in-process, not curl: a key on a command line is readable by every process via ps
        out = json.load(urllib.request.urlopen(req, timeout=20))
        _LINEAR.update(at=time.time(), states={v["identifier"]: v["state"] for v in (out.get("data") or {}).values() if v})
    except Exception:
        pass
    return _LINEAR["states"]


UPLOAD = re.compile(r"!\[([^\]]*)\]\((https://uploads\.linear\.app/[^)\s]+)\)")


def _images(text, key, dest, stem):
    """Linear's upload links need the API key, so an agent can't open them: save each under dest and link the copy."""
    n = 0

    def save(m):
        nonlocal n
        try:
            import mimetypes  # these two cost 15+ ms to import: only when Linear is asked
            import urllib.request
            with urllib.request.urlopen(urllib.request.Request(m.group(2), headers={"Authorization": key}), timeout=30) as r:
                ext = mimetypes.guess_extension(r.headers.get_content_type()) or ".png"
                data = r.read()
        except Exception:
            return m.group(0)
        n += 1
        os.makedirs(dest, exist_ok=True)
        path = os.path.join(dest, f"{stem}-{n}{ext}")
        with open(path, "wb") as f:
            f.write(data)
        return f"![{m.group(1)}]({path})"
    return UPLOAD.sub(save, text)


def brief(tid, folder=None, assets=None):
    """{title, text} to start a burst on a ticket: its markdown brief when the folder has one, else its Linear title and
    description (uploaded images saved under `assets`). None when no source has it."""
    b = briefs(folder).get(tid)
    if b:
        return {"title": b["title"], "text": b["text"]}
    key = os.environ.get("LINEAR_API_KEY")
    if not key:
        return None
    q = "query($id:String!){issue(id:$id){identifier title description url}}"
    import mimetypes  # these two cost 15+ ms to import: only when Linear is asked
    import urllib.request
    req = urllib.request.Request("https://api.linear.app/graphql", data=json.dumps({"query": q, "variables": {"id": tid}}).encode(),
                                 headers={"Content-Type": "application/json", "Authorization": key})
    try:
        i = (json.load(urllib.request.urlopen(req, timeout=20)).get("data") or {}).get("issue")
    except Exception:
        i = None
    if not i:
        return None
    text = i["description"] or ""
    if assets:
        text = _images(text, key, assets, i["identifier"])
    return {"title": i["title"], "text": f"# {i['identifier']} — {i['title']}\n\n{i['url']}\n\n{text}".rstrip() + "\n"}


def briefs(folder):
    """id → {title, parent, status, path, text} from '# ID — Title' files with 'Parent: ID' / 'Status: X' lines."""
    out = {}
    if not folder:
        return out
    for path in glob.glob(os.path.join(os.path.expanduser(folder), "*.md")):
        text = open(path).read()
        m = re.match(r"#\s*([A-Z][A-Z0-9]+-\d+)\s*[—–-]\s*(.+)", text)
        if not m:
            continue
        st = re.search(r"Status:\s*([^·\n]+)", text)
        par = re.search(r"Parent:\s*([A-Z][A-Z0-9]+-\d+)", text) or re.search(r"\(parent ([A-Z][A-Z0-9]+-\d+)\)", text)
        out[m.group(1)] = {"title": m.group(2).strip(), "parent": par.group(1) if par else None,
                           "status": st.group(1).strip() if st else "", "path": path, "text": text}
    return out


def progress(folder, allprs):
    """Per parent: its children as done / review / todo, from merged and open PRs plus the brief's status."""
    tk = briefs(folder)
    by_ticket = {}
    for pr in allprs:
        for t in pr["tickets"]:
            by_ticket.setdefault(t, []).append(pr)
    lin = linear_states(tk)
    parents = {}
    for tid, t in tk.items():
        if not t["parent"]:
            continue
        ps = by_ticket.get(tid, [])
        state = lin.get(tid, {}).get("type")
        if any(p["state"] == "MERGED" for p in ps) or state == "completed" or t["status"].lower() == "done":
            stage = "done"
        elif any(p["state"] == "OPEN" for p in ps) or state == "started":
            stage = "review" if any(p["state"] == "OPEN" for p in ps) else "doing"
        else:
            stage = "todo"
        parents.setdefault(t["parent"], []).append({"id": tid, "title": t["title"], "stage": stage,
                                                   "pr": next((p for p in ps if p["state"] == "OPEN"), None)})
    return [{"id": pid, "title": tk.get(pid, {}).get("title", ""), "children": sorted(ch, key=lambda c: c["id"])}
            for pid, ch in sorted(parents.items())]


if __name__ == "__main__":  # cli.ticket_brief runs this under dev-env when its own shell has no LINEAR_API_KEY
    import sys
    print(json.dumps(brief(*sys.argv[1:4])))
