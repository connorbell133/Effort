"""Validate the landed macOS version and reserve its exact release tag."""
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
import sys

PACKAGE = Path("apps/desktop/package.json")
LEGACY_PACKAGE = Path("mac-app/package.json")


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
    # The first release check after the move compares commits with different package paths.
    current = git("ls-tree", "--full-tree", "--name-only", sha, "--", PACKAGE)
    path = PACKAGE if current else LEGACY_PACKAGE
    return json.loads(git("show", f"{sha}:{path}"))["version"]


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


def release_for(tag):
    repo = os.environ["GITHUB_REPOSITORY"]
    pages = json.loads(subprocess.check_output(["gh", "api", "--paginate", "--slurp", f"repos/{repo}/releases"]))
    matches = [r for page in pages for r in page if r["tag_name"] == tag]
    if not matches:
        return None
    if len(matches) != 1:
        raise SystemExit(f"Multiple releases match {tag}. Inspect them before retrying.")
    return matches[0]


def completed_draft(tag, sha):
    release = release_for(tag)
    if release is None:
        return False
    if not release["draft"] or release["prerelease"] or release["target_commitish"] != sha:
        raise SystemExit(f"{tag} is published, a prerelease, or targets another commit. Preserving it.")
    # A completed rerun must match the signed job's original manifest before skipping packaging.
    stem = f"Effort-{tag[1:]}-arm64"
    names = [stem + suffix for suffix in [".dmg", ".zip", ".zip.blockmap"]] + ["latest-mac.yml"]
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
            if f"<!-- verified-set-sha256 {fingerprint} -->" in (release["body"] or "").splitlines():
                return True
    raise SystemExit(f"{tag} has an incomplete or conflicting draft. Retry its original draft job for missing files. "
                     "Inspect conflicts before choosing a new version.")


def tag_ref(tag):
    rows = git("ls-remote", "--refs", "origin", "refs/tags/" + tag)
    return rows.split()[0] if rows else None


def create_tag(tag, sha, message):
    ref = "refs/tags/" + tag
    git("-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        "tag", "-a", tag, sha, "-m", message)
    # Only create. Validate the winning remote object even after an uncertain push response.
    result = subprocess.run(["git", "push", "--porcelain", f"--force-with-lease={ref}:", "origin", f"{ref}:{ref}"],
                            stdout=subprocess.PIPE, text=True)
    return result.returncode == 0 and any(row.startswith("*\t") for row in result.stdout.splitlines())


def checked_tag(tag, sha, expected_oid=None):
    ref = "refs/tags/" + tag
    git("fetch", "--no-tags", "origin", ref)
    oid = git("rev-parse", "FETCH_HEAD")
    if ((expected_oid is not None and oid != expected_oid) or git("cat-file", "-t", oid) != "tag" or
            git("cat-file", "-p", oid).splitlines()[:3] != [f"object {sha}", "type commit", f"tag {tag}"] or
            tag_ref(tag) != oid):
        raise SystemExit(f"{tag} must be an annotated tag pointing directly at {sha}. Preserving existing refs.")
    return oid


def reserve(tag, sha):
    original_oid = tag_ref(tag)
    complete = completed_draft(tag, sha)
    if not original_oid:
        if complete:
            raise SystemExit(f"Draft {tag} has lost its tag. Inspect it before retrying.")
        create_tag(tag, sha, f"Effort {tag}")
    oid = checked_tag(tag, sha, original_oid)
    output("tag_oid", oid)
    output("package", "false" if complete else "true")
    if complete:
        print(f"Draft {tag} already contains the verified files.")


def allocation_message(run):
    if not re.fullmatch(r"[1-9][0-9]*", run):
        raise SystemExit("Missing or invalid Actions run ID.")
    return f"RC allocation for Actions run {run}, package attempt 1"


def check_allocation(tag, sha, run, expected_oid):
    oid = checked_tag(tag + "-allocation", sha, expected_oid)
    if git("cat-file", "-p", oid).partition("\n\n")[2] != allocation_message(run):
        raise SystemExit("RC number belongs to another Actions run.")
    return oid


def rc_preflight(tag, sha):
    release = release_for(tag)
    original_oid = tag_ref(tag)
    if not original_oid:
        if release is not None:
            raise SystemExit("An RC release already exists without its protected tag.")
        allocation = tag + "-allocation"
        existing = tag_ref(allocation)
        if existing:
            oid = checked_tag(allocation, sha, existing)
            message = git("cat-file", "-p", oid).partition("\n\n")[2]
            raise SystemExit(f"{message}. Retry its original draft job, or use a new RC number.")
        if os.environ["GITHUB_RUN_ATTEMPT"] != "1":
            raise SystemExit("RC allocation requires a fresh dispatch attempt.")
        run = os.environ["GITHUB_RUN_ID"]
        if not create_tag(allocation, sha, allocation_message(run)):
            raise SystemExit("RC allocation creation was unconfirmed. Use a new number.")
        oid = check_allocation(tag, sha, run, git("rev-parse", "refs/tags/" + allocation))
        output("tag_oid", oid)
        output("package", "true")
        return
    oid = checked_tag(tag, sha, original_oid)
    message = git("cat-file", "-p", oid).partition("\n\n")[2]
    match = re.fullmatch(r"Actions run ([1-9][0-9]*), artifact ([1-9][0-9]*), verified-set-sha256 ([0-9a-f]{64})", message)
    if not match:
        raise SystemExit("Existing RC tag has no verified package identity.")
    check_allocation(tag, sha, match[1], None)
    name = f"Effort-{tag[1:]}-arm64.dmg"
    assets = release["assets"] if release else []
    if (release and not release["draft"] and release["prerelease"] and release["target_commitish"] == sha and
            len(assets) == 1 and assets[0]["name"] == name and assets[0]["state"] == "uploaded"):
        digest = re.fullmatch(r"sha256:([0-9a-f]{64})", assets[0]["digest"] or "")
        receipt = f"<!-- verified-set-sha256 {match[3]} tag-oid {oid} -->"
        if (digest and hashlib.sha256(f"{digest[1]}  {name}\n".encode()).hexdigest() == match[3] and
                receipt in (release["body"] or "").splitlines()):
            output("package", "false")
            return
    raise SystemExit(f"RC already allocated. Retry draft in Actions run {match[1]} with artifact {match[2]}, or use a new RC number.")


def bind_rc(tag, sha):
    run = os.environ["GITHUB_RUN_ID"]
    artifact = os.environ["ARTIFACT_ID"]
    digest = os.environ["VERIFIED_SET_SHA256"]
    if not (re.fullmatch(r"[1-9][0-9]*", run) and re.fullmatch(r"[1-9][0-9]*", artifact)
            and re.fullmatch(r"[a-f0-9]{64}", digest)):
        raise SystemExit("Missing or invalid Actions package identity.")
    check_allocation(tag, sha, run, os.environ["TAG_OID"])
    message = f"Actions run {run}, artifact {artifact}, verified-set-sha256 {digest}"
    if not tag_ref(tag):
        if release_for(tag) is not None:
            raise SystemExit("Existing RC release has no protected tag.")
        create_tag(tag, sha, message)
    oid = checked_tag(tag, sha)
    if git("cat-file", "-p", oid).partition("\n\n")[2] != message:
        raise SystemExit("Protected RC tag belongs to a different run, artifact or digest.")
    print(oid)


if __name__ == "__main__":
    sha = os.environ["GITHUB_SHA"]
    if git("rev-parse", "HEAD") != sha:
        raise SystemExit("Checkout differs from the landed commit.")
    command, = sys.argv[1:]
    rc = os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
    tag = os.environ.get("RELEASE_TAG", "")
    version = version_at(sha)
    if not rc and command != "detect":
        numeric(version)
    if rc:
        match = re.fullmatch(r"v([0-9.]+)-rc\.([1-9][0-9]{0,15})", tag)
        if (os.environ.get("GITHUB_REF") != "refs/heads/main" or not match or
                int(match[2]) > 2**53 - 1 or numeric(match[1]) <= numeric(version)):
            raise SystemExit("Dispatch on main with a future MAJOR.MINOR.PATCH-rc.N version (N >= 1).")
    if command == "detect":
        if rc:
            git("fetch", "--no-tags", "origin", "refs/heads/main")
            git("merge-base", "--is-ancestor", sha, "FETCH_HEAD")
            output("tag", tag)
        else:
            detect(sha)
    elif not rc and tag != "v" + version:
        raise SystemExit("Release tag does not match the landed desktop version.")
    elif command == "tag":
        if rc:
            rc_preflight(tag, sha)
        else:
            reserve(tag, sha)
    elif command == "verify-signing" and rc:
        check_allocation(tag, sha, os.environ["GITHUB_RUN_ID"], os.environ["TAG_OID"])
        if os.environ["GITHUB_RUN_ATTEMPT"] != "1" or tag_ref(tag):
            raise SystemExit("An allocated RC or rerun cannot sign again. Use a new RC number.")
    elif command == "bind-rc" and rc:
        bind_rc(tag, sha)
    elif command in ("verify-tag", "verify-signing"):
        if tag_ref(tag) != os.environ["TAG_OID"]:
            raise SystemExit(f"Remote tag {tag} changed after preflight.")
    else:
        raise SystemExit("Unknown macOS release operation.")
