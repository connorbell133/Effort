"""Validate the landed macOS version and reserve its exact release tag."""
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
import sys

PACKAGE = Path("mac-app/package.json")


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def numeric(version):
    part = r"(0|[1-9][0-9]{0,15})"
    match = re.fullmatch(rf"{part}\.{part}\.{part}", version)
    if not match or any(int(n) > 2**53 - 1 for n in match.groups()):
        raise SystemExit("Expected a stable MAJOR.MINOR.PATCH version with npm-safe integers.")
    return tuple(map(int, match.groups()))


def output(key, value):
    with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
        print(f"{key}={value}", file=stream)


def version_at(sha):
    return json.loads(git("show", f"{sha}:{PACKAGE}"))["version"]


def detect(sha):
    before = os.environ["BEFORE_SHA"]
    if before == "0" * 40:
        return
    git("merge-base", "--is-ancestor", before, sha)
    old, new = version_at(before), version_at(sha)
    if numeric(new) < numeric(old):
        raise SystemExit(f"Desktop version decreased from {old} to {new}.")
    if old != new:
        output("tag", f"v{new}")


def completed_release(tag, sha, rc, oid):
    repo = os.environ["GITHUB_REPOSITORY"]
    pages = json.loads(subprocess.check_output(["gh", "api", "--paginate", "--slurp", f"repos/{repo}/releases"]))
    matches = [r for page in pages for r in page if r["tag_name"] == tag]
    if not matches:
        return False
    if len(matches) != 1:
        raise SystemExit(f"Multiple releases match {tag}. Inspect them before retrying.")
    release = matches[0]
    if release["draft"] != (not rc) or release["prerelease"] != rc or release["target_commitish"] != sha:
        raise SystemExit(f"{tag} has incompatible release state or target. Retry the original upload job for a partial RC.")
    # A completed rerun must match the signed job's original manifest before skipping packaging.
    stem = f"Effort-{tag[1:]}-arm64"
    names = [stem + suffix for suffix in [".dmg", ".zip", ".zip.blockmap"]] + ["latest-mac.yml"]
    if rc:
        names = [stem + ".dmg"]
    assets = {a["name"]: a for a in release["assets"]}
    if assets.keys() - set(names) or len(assets) != len(release["assets"]):
        raise SystemExit(f"Unexpected or duplicate draft assets on {tag}. Preserved for inspection.")
    if set(assets) == set(names):
        manifest = ""
        for name in names:
            asset = assets[name]
            digest = re.fullmatch(r"sha256:([a-f0-9]{64})", asset["digest"] or "")
            if not digest or asset["state"] != "uploaded":
                break
            manifest += f"{digest[1]}  {name}\n"
        else:
            fingerprint = hashlib.sha256(manifest.encode()).hexdigest()
            identity = f" tag-oid {oid}" if rc else ""
            if f"<!-- verified-set-sha256 {fingerprint}{identity} -->" in (release["body"] or "").splitlines():
                return True
    raise SystemExit(f"{tag} has an incomplete or conflicting draft. Retry its original draft job for missing files. "
                     "Inspect conflicts before choosing a new version.")


def tag_ref(tag):
    rows = git("ls-remote", "--refs", "origin", "refs/tags/" + tag)
    return rows.split()[0] if rows else None


def reserve(tag, sha, rc):
    ref = "refs/tags/" + tag
    original_oid = tag_ref(tag)
    complete = completed_release(tag, sha, rc, original_oid)
    if not original_oid:
        if complete:
            raise SystemExit(f"Draft {tag} has lost its tag. Inspect it before retrying.")
        git("-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
            "tag", "-a", tag, sha, "-m", f"Effort {tag}")
        # Only create: a race or lost response is resolved by validating the remote object below.
        subprocess.run(["git", "push", f"--force-with-lease={ref}:", "origin", f"{ref}:{ref}"])
    git("fetch", "--no-tags", "origin", ref)
    oid = git("rev-parse", "FETCH_HEAD")
    if ((original_oid and original_oid != oid) or git("cat-file", "-t", oid) != "tag" or
            git("cat-file", "-p", oid).splitlines()[:3] != [f"object {sha}", "type commit", f"tag {tag}"] or
            tag_ref(tag) != oid):
        raise SystemExit(f"{tag} must be an annotated tag pointing directly at {sha}. Preserving existing refs.")
    output("tag_oid", oid)
    output("package", "false" if complete else "true")
    if complete:
        print(f"Release {tag} already contains the verified files.")


if __name__ == "__main__":
    sha = os.environ["GITHUB_SHA"]
    if git("rev-parse", "HEAD") != sha:
        raise SystemExit("Checkout differs from the landed commit.")
    command, = sys.argv[1:]
    rc = os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
    tag = os.environ.get("RELEASE_TAG", "")
    if rc:
        match = re.fullmatch(r"v([0-9.]+)-rc\.([1-9][0-9]{0,15})", tag)
        if (os.environ.get("GITHUB_REF") != "refs/heads/main" or not match or
                int(match[2]) > 2**53 - 1 or numeric(match[1]) <= numeric(version_at(sha))):
            raise SystemExit("Dispatch on main with a future MAJOR.MINOR.PATCH-rc.N version (N >= 1).")
    if command == "detect":
        if rc:
            output("tag", tag)
        else:
            detect(sha)
    else:
        version = version_at(sha)
        numeric(version)
        if not rc and tag != "v" + version:
            raise SystemExit("Release tag does not match the landed desktop version.")
        if command == "tag":
            reserve(tag, sha, rc)
        elif command == "verify-tag":
            if tag_ref(tag) != os.environ["TAG_OID"]:
                raise SystemExit(f"Remote tag {tag} changed after preflight.")
        else:
            raise SystemExit("Expected detect, tag or verify-tag.")
