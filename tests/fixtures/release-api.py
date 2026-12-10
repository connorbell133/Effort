#!/usr/bin/env python3
"""Local GitHub API responses for release workflow tests."""
import json
import os
from pathlib import Path
import subprocess
import sys

repo = os.environ["GITHUB_REPOSITORY"]
if sys.argv[1:] == ["api", "--paginate", "--slurp", f"repos/{repo}/releases"]:
    print(Path(os.environ["RELEASES"]).read_text())
    sys.exit()
api, method_flag, method, endpoint, *args = sys.argv[1:]
assert [api, method_flag, endpoint] == ["api", "--method", f"repos/{repo}/pulls"]
fields = dict(arg.split("=", 1) for arg in args if arg != "-f")
path = Path(os.environ["PR_STATE"])
pulls = json.loads(path.read_text())
if method == "GET":
    assert fields == {"state": "open", "base": "main", "head": f"{repo.split('/')[0]}:release/v0.10.0"}
    print(json.dumps(pulls))
elif method == "POST":
    if os.environ.get("PR_ERROR"):
        sys.exit(1)
    branch = fields["head"]
    def ref(name):
        sha = subprocess.check_output(["git", "ls-remote", "origin", "refs/heads/" + name], text=True).split()[0]
        return {"ref": name, "sha": sha, "repo": {"full_name": repo}}
    assert fields["base"] == "main" and branch == "release/v0.10.0"
    assert all(p["head"]["repo"]["full_name"] != repo for p in pulls)
    pulls.append({"state": "open", "head": ref(branch), "base": ref("main"), "number": 7,
                  "html_url": f"https://github.com/{repo}/pull/7"})
    path.write_text(json.dumps(pulls))
    if os.environ.get("PR_RACE"):
        sys.exit(1)
    print(json.dumps(pulls[-1]))
else:
    sys.exit(1)
