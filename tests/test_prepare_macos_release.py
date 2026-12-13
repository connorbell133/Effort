import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / ".github/scripts/prepare-macos-release.py"
PACKAGE = "apps/desktop/package.json"
BRANCH = "release/v0.10.0"
REF = f"refs/heads/{BRANCH}"


class ReleaseRepo(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.origin = self.root / "origin.git"
        self.checkout = self.root / "work"
        self.summary = self.root / "summary"
        self.env = dict(os.environ, HOME=tmp.name, GIT_CONFIG_NOSYSTEM="1",
                        GIT_CONFIG_GLOBAL=os.devnull, GITHUB_REF="refs/heads/main",
                        GITHUB_REPOSITORY="example/effort", GITHUB_SERVER_URL="https://github.com",
                        GITHUB_STEP_SUMMARY=str(self.summary))
        (self.root / "gh").symlink_to(Path(__file__).parent.resolve() / "fixtures/release-api.py")
        self.prs = self.root / "pulls.json"
        self.prs.write_text("[]")
        self.env.update(PATH=str(self.root) + os.pathsep + self.env["PATH"], PR_STATE=str(self.prs))
        self.git("init", "--bare", "--initial-branch=main", self.origin, cwd=self.root)
        self.git("clone", self.origin, self.checkout, cwd=self.root)
        self.git("config", "user.name", "Maintainer")
        self.git("config", "user.email", "maintainer@example.test")
        self.package = self.checkout / PACKAGE
        self.package.parent.mkdir(parents=True)
        self.original = '{\n  "name": "effort",\n  "version": "0.9.9",\n  "extra": { "version": "0.9.9" }\n}\n'
        self.package.write_text(self.original)
        self.git("add", ".")
        self.git("commit", "-m", "Initial")
        self.git("push", "origin", "HEAD:main")
        self.base = self.git("rev-parse", "HEAD")

    def git(self, *args, cwd=None):
        return subprocess.run(["git", *args], cwd=cwd or self.checkout, env=self.env,
                              check=True, capture_output=True, text=True).stdout.strip()



class PrepareMacOSRelease(ReleaseRepo):
    def prepare(self, version="0.10.0", success=True):
        result = subprocess.run([sys.executable, SCRIPT], cwd=self.checkout,
                                env=dict(self.env, RELEASE_VERSION=version), capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stderr

    def test_version_only_branch_pr_url_and_retry_after_main_advances(self):
        self.prepare()
        tip = self.git("rev-parse", REF, cwd=self.origin)
        self.assertEqual(self.git("rev-parse", "main", cwd=self.origin), self.base)
        self.assertEqual(self.git("rev-parse", f"{tip}^", cwd=self.origin), self.base)
        self.assertEqual(self.git("diff", "--name-only", self.base, tip, cwd=self.origin), PACKAGE)
        self.assertEqual(self.git("show", f"{tip}:{PACKAGE}", cwd=self.origin),
                         self.original.replace("0.9.9", "0.10.0", 1).strip())
        summary = self.summary.read_text()
        self.assertIn("https://github.com/example/effort/pull/7", summary)
        self.assertIn(f"at `{tip}` against `main` at `{self.base}`", summary)
        self.assertEqual(self.git("tag", cwd=self.origin), "")
        # A fresh runner on main sees an unrelated commit since the first dispatch.
        self.checkout = self.root / "fresh-runner"
        self.git("clone", self.origin, self.checkout, cwd=self.root)
        self.git("config", "user.name", "Maintainer")
        self.git("config", "user.email", "maintainer@example.test")
        (self.checkout / "other").write_text("other main work")
        self.git("add", "other")
        self.git("commit", "-m", "Advance main")
        self.git("push", "origin", "HEAD:main")
        self.prepare()
        self.assertEqual(self.git("rev-parse", REF, cwd=self.origin), tip)
        self.assertEqual(len(json.loads(self.prs.read_text())), 1)

    def test_reuse_prepared_branch_after_pr_failure_and_racing_creation(self):
        self.env["PR_ERROR"] = "1"
        self.prepare(success=False)
        self.assertFalse(self.summary.exists())
        tip = self.git("rev-parse", REF, cwd=self.origin)
        self.git("restore", "--source=HEAD", "--staged", "--worktree", PACKAGE)
        del self.env["PR_ERROR"]
        self.env["PR_RACE"] = "1"
        self.prs.write_text(json.dumps([{"head": {"repo": {"full_name": "fork/effort"}, "ref": BRANCH},
                                         "base": {"ref": "main"}, "number": 6}]))
        self.prepare()
        self.assertIn("/pull/7", self.summary.read_text())
        self.assertEqual(self.git("rev-parse", REF, cwd=self.origin), tip)

    def test_wrong_pr_head_is_never_reported(self):
        self.prepare()
        self.summary.unlink()
        self.git("restore", "--source=HEAD", "--staged", "--worktree", PACKAGE)
        pulls = json.loads(self.prs.read_text())
        pulls[0]["head"]["sha"] = self.base
        self.prs.write_text(json.dumps(pulls))
        self.prepare(success=False)
        self.assertFalse(self.summary.exists())

    def test_reject_invalid_equal_and_lower_versions(self):
        for version in ["v1.0.0", "1", "01.2.3", "1.2.3-rc.1", "1.2.3+build", "1.2.3\n", "$(id)",
                        "9007199254740992.0.0", "0.9.9", "0.8.100"]:
            with self.subTest(version=version):
                self.prepare(version, success=False)
        self.assertEqual(self.git("for-each-ref", "--format=%(refname)", cwd=self.origin), "refs/heads/main")
        self.assertFalse(self.summary.exists())

    def test_wrong_ref_stale_checkout_or_allocated_tag(self):
        self.env["GITHUB_REF"] = "refs/heads/feature"
        self.prepare(success=False)
        self.env["GITHUB_REF"] = "refs/heads/main"
        self.git("commit", "--allow-empty", "-m", "Other checkout")
        self.prepare(success=False)
        self.git("checkout", "--detach", self.base)
        self.git("tag", "v0.10.0")
        self.git("push", "origin", "refs/tags/v0.10.0")
        self.prepare(success=False)
        self.assertEqual(self.git("branch", "--list", BRANCH, cwd=self.origin), "")
        self.assertFalse(self.summary.exists())

    def test_collision_never_updates_branch_or_endorses_unrelated_changes(self):
        # Even a ref pointing exactly at main must not be fast-forwarded.
        self.git("push", "origin", f"HEAD:{REF}")
        self.prepare(success=False)
        self.assertEqual(self.git("rev-parse", REF, cwd=self.origin), self.base)
        self.git("checkout", "-B", BRANCH, self.base)
        self.package.write_text(self.original.replace("0.9.9", "0.10.0", 1))
        (self.checkout / "other").write_text("work owned by someone else")
        self.git("add", ".")
        self.git("commit", "-m", "Different proposal")
        tip = self.git("rev-parse", "HEAD")
        self.git("push", "origin", f"HEAD:{REF}")
        self.git("checkout", "--detach", self.base)
        self.prepare(success=False)
        self.assertEqual(self.git("rev-parse", REF, cwd=self.origin), tip)
        self.assertFalse(self.summary.exists())

    def test_racing_push_reuses_matching_work_and_preserves_different_work(self):
        hook = self.checkout / ".git/hooks/pre-push"
        for matching in [False, True]:
            with self.subTest(matching=matching):
                # Publish a competing ref after the entry point has observed an empty remote ref.
                source = '"$candidate"' if matching else "HEAD"
                hook.write_text(
                    '#!/bin/sh\nread -r _ candidate ref _\n'
                    f'git -c core.hooksPath=/dev/null push origin {source}:"$ref"\n'
                )
                hook.chmod(0o755)
                self.prepare(success=matching)
                if matching:
                    self.assertIn(BRANCH, self.summary.read_text())
                else:
                    self.assertEqual(self.git("rev-parse", REF, cwd=self.origin), self.base)
                    self.assertFalse(self.summary.exists())
                    self.git("update-ref", "-d", REF, cwd=self.origin)
                    self.git("restore", "--source=HEAD", "--staged", "--worktree", PACKAGE)

    def assert_race_after_push(self, changed_ref):
        self.package.write_text(self.original.replace("0.9.9", "1.0.0", 1))
        self.git("commit", "-am", "Competing release")
        competing = self.git("rev-parse", "HEAD")
        self.git("push", "origin", "HEAD:refs/heads/other")
        self.git("checkout", "--detach", self.base)

        # post-receive runs after the server accepts the candidate and before push returns.
        hook = self.origin / "hooks/post-receive"
        hook.write_text(f"#!/bin/sh\ngit update-ref {changed_ref} {competing}\n")
        hook.chmod(0o755)
        message = self.prepare(success=False)
        self.assertIn(changed_ref.rsplit("/", 1)[-1], message.splitlines()[-1])
        self.assertFalse(self.summary.exists())
        self.assertEqual(self.git("rev-parse", changed_ref, cwd=self.origin), competing)
        if changed_ref != REF:
            self.assertEqual(self.git("rev-parse", f"{REF}^", cwd=self.origin), self.base)
            self.assertEqual(self.git("show", f"{REF}:{PACKAGE}", cwd=self.origin),
                             self.original.replace("0.9.9", "0.10.0", 1).strip())

    def test_main_moves_past_target_after_push(self):
        self.assert_race_after_push("refs/heads/main")

    def test_tag_allocated_after_push(self):
        self.assert_race_after_push("refs/tags/v0.10.0")

    def test_release_head_replaced_after_push(self):
        self.assert_race_after_push(REF)


class LandedMacOSRelease(ReleaseRepo):
    def setUp(self):
        super().setUp()
        self.output = self.root / "output"
        self.releases = self.root / "releases.json"
        self.releases.write_text("[[]]")
        self.tag = "v0.10.0"
        self.ref = f"refs/tags/{self.tag}"
        self.env.update(RELEASE_TAG=self.tag, RELEASES=str(self.releases), GITHUB_OUTPUT=str(self.output),
                        BEFORE_SHA=self.base, GITHUB_EVENT_NAME="push")

    def bump(self, version="0.10.0"):
        self.package.write_text(self.original.replace("0.9.9", version, 1))
        self.git("commit", "-am", "An arbitrary message")
        return self.git("rev-parse", "HEAD")

    def run_step(self, mode, *, success=True, error=None, **env):
        self.output.unlink(missing_ok=True)
        result = subprocess.run([sys.executable, SCRIPT.with_name("macos_release.py"), mode], cwd=self.checkout,
                                env={**self.env, "GITHUB_SHA": self.git("rev-parse", "HEAD"), **env},
                                capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        if not success:
            self.assertFalse(self.output.exists(), "failed preflight emitted a job output")
            if error:
                self.assertIn(error, result.stderr)
        return dict(line.split("=", 1) for line in self.output.read_text().splitlines()) if self.output.exists() else {}

    def test_unrelated_manifest_and_installation_pushes_do_not_release(self):
        self.package.write_text(self.original.replace("effort", "another name"))
        self.git("commit", "-am", "Install release workflow")
        self.assertEqual(self.run_step("detect"), {})
        self.assertEqual(self.run_step("detect", BEFORE_SHA="0" * 40), {})
        self.assertEqual(self.git("tag", cwd=self.origin), "")

    def test_detect_across_desktop_package_move(self):
        historical = "mac-app/package.json"
        (self.checkout / historical).parent.mkdir()
        self.git("mv", PACKAGE, historical)
        self.git("commit", "-m", "Historical desktop package location")
        previous = self.git("rev-parse", "HEAD")
        self.git("mv", historical, PACKAGE)
        self.git("commit", "-m", "Move desktop package without a release")
        self.assertEqual(self.run_step("detect", BEFORE_SHA=previous), {})
        self.bump()
        self.assertEqual(self.run_step("detect", BEFORE_SHA=previous), {"tag": self.tag})

    def test_merge_squash_and_multi_commit_push_select_exact_landed_tip(self):
        self.git("switch", "-c", "arbitrary-name")
        bump = self.bump()
        for mode in ["--no-ff", "--squash"]:
            with self.subTest(mode=mode):
                self.git("switch", "-C", "main", self.base)
                self.git("merge", mode, "--no-commit", bump)
                self.git("commit", "-m", "Landed")
                self.git("commit", "--allow-empty", "-m", "Final commit in this push")
                sha = self.git("rev-parse", "HEAD")
                self.assertEqual(self.run_step("detect"), {"tag": self.tag})
                state = self.run_step("tag")
                self.assertEqual(state["package"], "true")
                self.assertEqual(self.git("rev-parse", self.ref + "^{}", cwd=self.origin), sha)
                self.assertEqual(self.git("cat-file", "-t", state["tag_oid"], cwd=self.origin), "tag")
                self.assertEqual(self.run_step("tag"), state)
                self.run_step("verify-tag", TAG_OID=state["tag_oid"])
                self.git("update-ref", "-d", self.ref, cwd=self.origin)
                self.run_step("verify-tag", TAG_OID=state["tag_oid"], success=False)
                self.git("tag", "-d", self.tag)

    def test_rc_dispatch_pins_main_without_bumping_stable(self):
        env = {"GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
               "RELEASE_TAG": "v0.10.0-rc.1", "GITHUB_RUN_ID": "200", "GITHUB_RUN_ATTEMPT": "1"}
        self.assertEqual(self.run_step("detect", **env), {"tag": env["RELEASE_TAG"]})
        for override in [{"GITHUB_REF": "refs/heads/topic"}, {"GITHUB_REF": "refs/tags/main"},
                         {"RELEASE_TAG": "v0.9.9-rc.1"}, {"RELEASE_TAG": "v0.10.0-rc.01"},
                         {"RELEASE_TAG": "v0.10.0"}, {"RELEASE_TAG": "v0.10.0-rc.1\ntag=other"}]:
            self.run_step("detect", success=False, **{**env, **override})
        state = self.run_step("tag", **env)
        self.assertEqual(state["package"], "true")
        allocation = env["RELEASE_TAG"] + "-allocation"
        self.assertEqual(self.git("tag", cwd=self.origin), allocation)
        env["TAG_OID"] = state["tag_oid"]
        # Cancellation after artifact upload leaves only the allocation. No dispatch can repackage it.
        for replay in [{}, {"GITHUB_RUN_ATTEMPT": "2"}, {"GITHUB_RUN_ID": "201"}]:
            self.run_step("tag", success=False, **{**env, **replay})
        self.run_step("verify-signing", success=False, **{**env, "GITHUB_RUN_ID": "201"})
        self.run_step("verify-signing", success=False, **{**env, "TAG_OID": self.base})
        self.run_step("verify-signing", **env)
        self.run_step("verify-signing", success=False, **{**env, "GITHUB_RUN_ATTEMPT": "2"})
        name = "Effort-0.10.0-rc.1-arm64.dmg"
        def fingerprint(digest):
            return hashlib.sha256(f"{digest}  {name}\n".encode()).hexdigest()
        digest = "a" * 64
        package = {**env, "ARTIFACT_ID": "705", "VERIFIED_SET_SHA256": fingerprint(digest)}
        self.run_step("bind-rc", **package)
        oid = self.git("rev-parse", env["RELEASE_TAG"], cwd=self.origin)
        self.assertIn("Actions run 200, artifact 705, verified-set-sha256 " + fingerprint(digest),
                      self.git("cat-file", "-p", oid))
        self.run_step("verify-signing", success=False, **env)
        self.run_step("verify-tag", **{**env, "TAG_OID": oid, "GITHUB_RUN_ATTEMPT": "2"})
        self.run_step("tag", success=False, error="run 200 with artifact 705", **env)
        self.run_step("bind-rc", **package)
        for wrong in [{"GITHUB_RUN_ID": "201"}, {"ARTIFACT_ID": "706"}, {"VERIFIED_SET_SHA256": "0" * 64}]:
            self.run_step("bind-rc", success=False, **{**package, **wrong})
        def release(asset_digest):
            return {"tag_name": env["RELEASE_TAG"], "target_commitish": self.base, "draft": False, "prerelease": True,
                    "assets": [{"name": name, "state": "uploaded", "digest": "sha256:" + asset_digest}],
                    "body": f"<!-- verified-set-sha256 {fingerprint(asset_digest)} tag-oid {oid} -->"}
        self.releases.write_text(json.dumps([[release(digest)]]))
        self.assertEqual(self.run_step("tag", **env), {"package": "false"})
        self.releases.write_text(json.dumps([[release("b" * 64)]]))
        self.run_step("tag", success=False, **env)
        self.git("commit", "--allow-empty", "-m", "Unlanded commit")
        self.run_step("detect", success=False, **env)
        self.git("push", "origin", "HEAD:main")
        self.git("checkout", "--detach", self.base)
        self.assertEqual(self.run_step("detect", **env), {"tag": env["RELEASE_TAG"]})
        self.assertEqual(self.git("rev-parse", env["RELEASE_TAG"] + "^{}", cwd=self.origin), self.base)

    def test_matching_allocation_racing_the_create_cannot_start_packaging(self):
        hook = self.checkout / ".git/hooks/pre-push"
        hook.write_text('#!/bin/sh\nread -r _ candidate ref _\n'
                        'git -c core.hooksPath=/dev/null push origin "$candidate:$ref"\n')
        hook.chmod(0o755)
        env = {"GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
               "RELEASE_TAG": "v0.10.0-rc.2", "GITHUB_RUN_ID": "200", "GITHUB_RUN_ATTEMPT": "1"}
        self.run_step("tag", success=False, **env)
        self.assertEqual(self.git("tag", cwd=self.origin), "v0.10.0-rc.2-allocation")
        self.run_step("tag", success=False, **env)

    def test_bad_versions_and_wrong_checkouts_stop(self):
        for version in ["0.1.0", "0.10.0-beta", "9007199254740992.0.0", "0.01.0"]:
            self.bump(version)
            self.run_step("detect", success=False)
        self.bump()
        self.run_step("tag", GITHUB_SHA=self.base, success=False)
        self.run_step("tag", RELEASE_TAG="v0.1.0", success=False)
        self.assertEqual(self.git("tag", cwd=self.origin), "")

    def test_conflicting_tag_objects_survive(self):
        sha = self.bump()
        self.git("tag", "-a", "other", sha, "-m", "another name")
        for args in [[self.tag, sha], ["-a", self.tag, self.base, "-m", "wrong commit"],
                     ["-a", self.tag, "other", "-m", "nested"]]:
            self.git("tag", *args)
            oid = self.git("rev-parse", self.ref)
            self.git("push", "origin", self.ref)
            self.run_step("tag", success=False)
            self.assertEqual(self.git("rev-parse", self.ref, cwd=self.origin), oid)
            self.git("update-ref", "-d", self.ref, cwd=self.origin)
            self.git("tag", "-d", self.tag)

    def test_racing_tag_creation_rechecks_remote_without_overwrite(self):
        sha = self.bump()
        hook = self.checkout / ".git/hooks/pre-push"
        for winner in [self.base, self.ref]:
            hook.write_text(f'#!/bin/sh\ngit -c core.hooksPath=/dev/null push origin {winner}:{self.ref}\n')
            hook.chmod(0o755)
            self.run_step("tag", success=winner == self.ref)
            expected = self.base if winner == self.base else sha
            self.assertEqual(self.git("rev-parse", self.ref + "^{}", cwd=self.origin), expected)
            self.git("update-ref", "-d", self.ref, cwd=self.origin)
            self.git("tag", "-d", self.tag)

    def test_release_preflight_and_idempotent_completed_draft(self):
        sha = self.bump()
        release = {"tag_name": self.tag, "target_commitish": sha, "draft": True, "prerelease": False,
                   "assets": [], "body": ""}
        for changes in [{"draft": False}, {"prerelease": True}, {"target_commitish": self.base}, {}]:
            self.releases.write_text(json.dumps([[], [{**release, **changes}]]))
            self.run_step("tag", success=False)
            self.assertEqual(self.git("tag", cwd=self.origin), "")
        self.releases.write_text("[[]]")
        state = self.run_step("tag")
        stem = "Effort-0.10.0-arm64"
        names = [stem + ".dmg", stem + ".zip", stem + ".zip.blockmap", "latest-mac.yml"]
        manifest = "".join(f"{'a' * 64}  {name}\n" for name in names)
        receipt = hashlib.sha256(manifest.encode()).hexdigest()
        release.update(assets=[{"name": name, "digest": "sha256:" + "a" * 64, "state": "uploaded"}
                               for name in reversed(names)], body=f"<!-- verified-set-sha256 {receipt} -->\n\nNotes")
        self.releases.write_text(json.dumps([[release]]))
        self.assertEqual(self.run_step("tag"), {**state, "package": "false"})
        for extra_name in ["other.dmg", names[0]]:
            extra = {**release["assets"][0], "name": extra_name}
            conflicting = {**release, "assets": [*release["assets"], extra]}
            self.releases.write_text(json.dumps([[conflicting]]))
            self.run_step("tag", success=False, error="Unexpected or duplicate")
        release["assets"][0]["digest"] = "sha256:" + "b" * 64
        self.releases.write_text(json.dumps([[release]]))
        self.run_step("tag", success=False)
        self.assertEqual(self.git("rev-parse", self.ref, cwd=self.origin), state["tag_oid"])
