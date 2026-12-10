"""Git facts about blocks and PRs: which repo a directory belongs to, worktrees, GitHub PRs and diffs."""
import datetime as dt
import functools
import hashlib
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from .rexapi import parse_ts, run

TESTS = re.compile(r"(\.test\.|\.spec\.|/tests?/|/e2e/|__tests__|\.snap$|_test\.py$|/test_[^/]+\.py$)")


def checkout_of(cwd):
    """(working tree, common git dir) a directory is in, found the way git finds them, from the filesystem (no git
    process): the nearest .git up the tree, a worktree's .git file pointing at its gitdir and that at the common dir."""
    if not cwd or not os.path.isdir(cwd):
        return None, None
    d = os.path.realpath(cwd)
    while True:
        dot = os.path.join(d, ".git")
        if os.path.isdir(dot):
            return d, dot
        if os.path.isfile(dot):
            try:
                with open(dot) as f:
                    gitdir = os.path.realpath(os.path.join(d, f.read().strip().removeprefix("gitdir:").strip()))
            except OSError:
                return None, None
            try:
                with open(os.path.join(gitdir, "commondir")) as f:
                    return d, os.path.realpath(os.path.join(gitdir, f.read().strip()))
            except OSError:
                return d, gitdir  # a submodule: its gitdir is its common dir
        if os.path.isdir(os.path.join(d, ".jj")):
            return d, None
        if d == os.path.dirname(d):
            return None, None
        d = os.path.dirname(d)


def jj_only(cwd):
    top, common = checkout_of(cwd)
    return bool(top and not common)


def pointed_dir(file):
    try:
        if os.path.isfile(file) and os.path.getsize(file) <= 4096:
            with open(file) as f:
                value = f.read().strip()
            target = os.path.realpath(os.path.join(os.path.dirname(file), value))
            if value and os.path.isdir(target):
                return target
    except (OSError, ValueError):
        pass
    return None


def jj_project(top):
    target = pointed_dir(os.path.join(top, ".jj", "repo"))
    return os.path.dirname(os.path.dirname(target)) if target and target.endswith("/.jj/repo") else top


def jj_git_dir(main):
    store = os.path.join(main, ".jj", "repo", "store")
    return pointed_dir(os.path.join(store, "git_target")) or os.path.join(store, "git")


def repo_of(cwd):
    """(main checkout path, 'owner/name' or None) for a directory, resolving Git and jj workspaces."""
    top, common = checkout_of(cwd)
    if not top:
        return None, None
    if not common:
        main = jj_project(top)
        if main != top and not jj_only(main):
            return repo_of(main)
        return main, origin(main, jj_git_dir(main))
    if common.endswith("/.jj/repo/store/git"):
        main = os.path.realpath(os.path.join(common, "../../../.."))
        return main, origin(main, common)
    main = os.path.dirname(common) if common.endswith("/.git") else common
    return main, origin(main)


@functools.lru_cache(maxsize=256)  # one process's memo, moved here from repo_of: one git call per checkout, not per folder
def origin(main, git_dir=None):
    """'owner/name' of a checkout's GitHub origin, or None."""
    try:
        url = run("git", "-C", main, *(["--git-dir=" + git_dir] if git_dir else []), "remote", "get-url", "origin").strip()
    except Exception:
        return None
    m = re.search(r"github\.com[:/]([^/]+/[^/.]+?)(?:\.git)?$", url)
    return m.group(1) if m else None


def worktrees(checkout):
    """branch → worktree path for a checkout."""
    out, path = {}, None
    store = jj_git_dir(jj_project(toplevel(checkout))) if jj_only(checkout) else None
    if store and not os.path.isdir(store):
        return out
    try:
        lines = run("git", "-C", checkout, *(["--git-dir=" + store] if store else []), "worktree", "list", "--porcelain").splitlines()
    except Exception:
        return out
    for line in lines:
        if line.startswith("worktree "):
            path = line[9:]
        elif line.startswith("branch refs/heads/"):
            out[line[18:]] = path
    return out


# The list: every PR of yours in the repos, paged. Lean: bodies and comments were 1.1 MB of 1.5 for one effort, and CI and
# review cost GitHub about 35 ms a PR (2.5 s of 3.5 for 73 PRs), so those are asked for open PRs only.
LIST = """query($q:String!,$endCursor:String){search(query:$q,type:ISSUE,first:100,after:$endCursor){
pageInfo{hasNextPage endCursor}nodes{... on PullRequest{
number title url state isDraft closedAt updatedAt headRefName headRefOid repository{nameWithOwner}}}}}"""
OPEN = """query($q:String!,$endCursor:String){search(query:$q,type:ISSUE,first:100,after:$endCursor){
pageInfo{hasNextPage endCursor}nodes{... on PullRequest{
id url title isDraft headRefName headRefOid updatedAt reviewDecision commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}"""
# Bodies (a ticket named only there) of open PRs that name none elsewhere; comments (the proof) of open PRs the effort
# owns. A body that makes its PR the effort's costs one more ask, for that PR's comments.
DETAILS = """query($b:[ID!]!,$c:[ID!]!){b:nodes(ids:$b){... on PullRequest{url body}}
c:nodes(ids:$c){... on PullRequest{url comments(last:10){nodes{body url}}}}}"""


def ticket_ids(ticket_re, text):
    """Ticket ids in text. BURST-n is a burst's generated block name, never a ticket."""
    return [t for t in re.findall(ticket_re, text) if not re.fullmatch(r"BURST-\d+", t, re.I)]


def gql(query, cache=None, **args):
    """The pages of a GraphQL query (all of them when it takes $endCursor). args: its variables, a list for [ID!]. cache
    {"dir", "ttl"}: an answer younger than ttl seconds is reused from disk (Boards, portfolio and the app share gh's rate
    limit); when gh fails, an older one is, and cache["stale"] says how old. cache["at"]: when the oldest answer used was
    asked (the PR data's age)."""
    key = json.dumps([query, args], sort_keys=True)
    path = cache and cache["ttl"] > 0 and os.path.join(cache["dir"], hashlib.sha1(key.encode()).hexdigest()[:16] + ".json")
    got = None
    if path:
        try:
            with open(path) as f:
                got = json.load(f)
        except (OSError, ValueError):
            pass
    if got and time.time() - got["at"] < cache["ttl"]:
        cache["at"] = min(cache.get("at", got["at"]), got["at"])
        return got["data"]
    argv = ["gh", "api", "graphql", "-f", f"query={query}"] + (["--paginate", "--slurp"] if "$endCursor" in query else [])
    for k, v in args.items():
        argv += ([a for x in v for a in ("-f", f"{k}[]={x}")] or ["-f", f"{k}[]"]) if isinstance(v, list) else ["-f", f"{k}={v}"]
    try:
        data = json.loads(run(*argv))
        data = data if "--slurp" in argv else [data]
    except Exception as e:
        if not got:
            raise
        cache["stale"] = f"PRs from {int(time.time() - got['at']) // 60}m ago: {str(e).strip()[:120]}"
        cache["at"] = min(cache.get("at", got["at"]), got["at"])
        return got["data"]
    if cache:
        cache["at"] = min(cache.get("at", time.time()), time.time())
    if path:
        os.makedirs(cache["dir"], exist_ok=True)
        tmp = f"{path}.{os.getpid()}.{threading.get_ident()}"
        with open(tmp, "w") as f:
            json.dump({"at": time.time(), "q": key, "data": data}, f)
        os.replace(tmp, path)
    return data


def search(query, q, cache=None):
    """The nodes of a paged search for q, every page."""
    return [n for page in gql(query, cache, q=q) for n in page["data"]["search"]["nodes"] if n]


def prs(repos, ticket_re, since_days, proof_marker=None, branches=(), cache=None, tix=(), memo=None):
    """My PRs in these repos that name a ticket or come from one of `branches`. Open ones with CI and review, and when the
    effort owns them (from `branches` or naming one of `tix`) the latest proof comment (sha + url). A ticket named only
    in the body counts for open PRs. cache: see gql. memo (serve's poller): the full list is kept in it and asked again
    only after memo["full"] seconds, or at once when the set of open PRs changed; the open PRs are asked every time."""
    if not repos:
        return []
    since = (dt.date.today() - dt.timedelta(days=since_days)).isoformat()
    q = " ".join(f"repo:{r}" for r in sorted(repos)) + f" is:pr author:@me updated:>={since}"

    def named(n, body=""):
        return ticket_ids(ticket_re, n["title"] + " " + n["headRefName"].upper()) or ticket_ids(ticket_re, body or "")[:1]

    def owned(n, body=""):
        return n["headRefName"] in branches or bool({x.upper() for x in named(n, body)} & set(tix))

    def details(b, c):
        c = c if proof_marker else []
        return gql(DETAILS, cache, b=sorted(b), c=sorted(c))[0]["data"] if b or c else {"b": [], "c": []}

    def open_details():  # beside the list: open PRs' CI and review, then bodies and comments only where needed
        opened = search(OPEN, q + " is:open", cache)
        undecided = [n for n in opened if not named(n) and n["headRefName"] not in branches]
        d = details([n["id"] for n in undecided], [n["id"] for n in opened if owned(n)])
        bodies = {n["url"]: n["body"] for n in d["b"] if n}
        late = details([], [n["id"] for n in undecided if owned(n, bodies.get(n["url"]))])  # owned by a ticket in its body
        return {n["url"]: n for n in opened}, bodies, {n["url"]: n["comments"]["nodes"] for n in d["c"] + late["c"] if n}

    kept = memo is not None and memo.get("q") == q and time.time() - memo.get("at", 0) < memo.get("full", 600)
    with ThreadPoolExecutor(1) as pool:  # its own pool: prs runs inside rexapi.POOL workers (portfolio)
        later = pool.submit(open_details)
        nodes = memo["nodes"] if kept else search(LIST, q, cache)
        opened, bodies, comments = later.result()
    if kept and {n["url"] for n in nodes if n["state"] == "OPEN"} != set(opened):  # one opened, merged or closed since
        nodes, kept = search(LIST, q, cache), False
    if memo is not None and not kept:
        memo.update(q=q, nodes=nodes, at=time.time())
    out = []
    for n in nodes:
        t = named(n, bodies.get(n["url"]))
        if not t and n["headRefName"] not in branches:
            continue
        o = opened.get(n["url"], {})  # a closed PR has no CI or review here
        roll = ((o.get("commits") or {}).get("nodes") or [{}])[0].get("commit", {}).get("statusCheckRollup") or {}
        proof = None
        for c in comments.get(n["url"], ()):
            sha = re.search(r"\b[0-9a-f]{40}\b", c["body"].strip().split("\n", 1)[0])
            if proof_marker and proof_marker in c["body"] and sha:
                proof = {"sha": sha.group(0), "url": c["url"]}
        out.append({"repo": n["repository"]["nameWithOwner"], "n": n["number"], "url": n["url"], "title": n["title"],
                    "state": n["state"], "draft": o.get("isDraft", n["isDraft"]), "closed": parse_ts(n["closedAt"]),
                    "branch": n["headRefName"], "head": o.get("headRefOid") or n["headRefOid"],
                    "updated": o.get("updatedAt") or n.get("updatedAt"), "review": o.get("reviewDecision") or "",
                    "ci": roll.get("state", ""), "tickets": sorted({x.upper() for x in t}), "rec": proof})
    return out


def changed_since(pr, sha, cache):
    """Non-test files this PR touches that changed between sha and the PR head (merges from main don't count)."""
    if sha == pr["head"]:
        return []
    key = f"{pr['repo']}:{sha}..{pr['head']}"
    if key not in cache:  # keyed by immutable shas, so the cache is kept in state for good
        try:
            files = json.loads(run("gh", "api", f"repos/{pr['repo']}/compare/{sha}...{pr['head']}", "--jq", "[.files[].filename]"))
            # the PR's own files, asked only here (not in the search: heavy, and only a proof needs them)
            mine = set(run("gh", "api", "--paginate", f"repos/{pr['repo']}/pulls/{pr['n']}/files", "--jq", ".[].filename").splitlines())
        except Exception:
            return ["?compare failed"]  # not cached: asked again next time
        cache[key] = [f for f in files if f in mine and not TESTS.search(f)]
    return cache[key]


def checks(pr):
    try:
        return json.loads(run("gh", "pr", "checks", str(pr["n"]), "-R", pr["repo"], "--json", "name,bucket"))
    except Exception as e:
        return [{"name": f"gh failed: {str(e)[:60]}", "bucket": "fail"}]


@functools.lru_cache(maxsize=256)
def toplevel(cwd):
    """The working tree (checkout or worktree) a directory is in, or None."""
    return checkout_of(cwd)[0]


def branch(cwd):
    try:
        return run("git", "-C", cwd, "branch", "--show-current").strip() if cwd and os.path.isdir(cwd) and not jj_only(cwd) else ""
    except Exception:
        return ""
