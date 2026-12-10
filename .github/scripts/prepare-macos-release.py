"""Prepare the desktop version branch from a fresh Actions checkout of main."""
import json
import os
from pathlib import Path
import re
import subprocess

PACKAGE = Path("mac-app/package.json")


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def numeric(version):
    part = r"(0|[1-9][0-9]{0,15})"
    match = re.fullmatch(rf"{part}\.{part}\.{part}", version)
    if not match or any(int(n) > 2**53 - 1 for n in match.groups()):
        raise SystemExit("Expected a stable MAJOR.MINOR.PATCH version with npm-safe integers.")
    return tuple(map(int, match.groups()))


def remote_head(ref, tag, base):
    listing = git("ls-remote", "--refs", "origin", "refs/heads/main", ref, tag)
    refs = {name: sha for sha, name in (line.split() for line in listing.splitlines())}
    if refs.get("refs/heads/main") != base:
        raise SystemExit("Checkout differs from current main. Dispatch again from main.")
    if tag in refs:
        raise SystemExit(f"{tag} already exists. Inspect the tag before choosing a version.")
    return refs.get(ref)


def verify_existing(ref, base, candidate):
    git("fetch", "--no-tags", "origin", ref)
    tip = git("rev-parse", "FETCH_HEAD")
    parents = git("rev-list", "--parents", "-1", tip).split()[1:]
    if parents == [git("merge-base", base, tip)]:
        # Full blob IDs and modes cover every changed path, even after unrelated main commits.
        diff = ("diff", "--full-index", "--binary", "--no-renames")
        if git(*diff, parents[0], tip) == git(*diff, base, candidate):
            return tip
    raise SystemExit(f"{ref} already exists and its history, diff, or package baseline differs. "
                     "Review its PR against current main before retrying.")


def main():
    version = os.environ["RELEASE_VERSION"]
    target = numeric(version)
    if os.environ["GITHUB_REF"] != "refs/heads/main" or git("status", "--porcelain"):
        raise SystemExit("Run from a clean checkout dispatched on main.")
    branch = f"release/v{version}"
    ref = f"refs/heads/{branch}"
    tag = f"refs/tags/v{version}"
    base = git("rev-parse", "HEAD")
    existing = remote_head(ref, tag, base)

    original = PACKAGE.read_bytes()
    package = json.loads(original)
    current = package["version"]
    if target <= numeric(current):
        raise SystemExit(f"Choose a desktop version newer than {current}.")
    package["version"] = version
    updated = original.replace(f'"version": "{current}"'.encode(), f'"version": "{version}"'.encode(), 1)
    if json.loads(updated) != package:
        raise SystemExit(f"Could not edit only the top-level version in {PACKAGE}.")
    PACKAGE.write_bytes(updated)
    git("add", "--", PACKAGE)
    candidate = git("-c", "user.name=github-actions[bot]",
                    "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                    "commit-tree", git("write-tree"), "-p", base, "-m", f"Bump Effort for macOS to {version}")
    head = candidate
    if existing:
        head = verify_existing(ref, base, candidate)
    else:
        # An empty expected value permits creation only, even if a racing ref could fast-forward.
        push = subprocess.run(["git", "push", f"--force-with-lease={ref}:", "origin", f"{candidate}:{ref}"])
        if push.returncode:
            head = verify_existing(ref, base, candidate)

    if remote_head(ref, tag, base) != head:
        raise SystemExit(f"{ref} changed during preparation. Inspect the branch before retrying.")

    repo_url = f'{os.environ["GITHUB_SERVER_URL"]}/{os.environ["GITHUB_REPOSITORY"]}'
    link = f"{repo_url}/compare/main...{branch}?expand=1"
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print(f"Prepared `{branch}` at `{head}` against `main` at `{base}`. "
              f"[Review the diff and open or view the version PR]({link}).", file=summary)
    print(link)


if __name__ == "__main__":
    main()
