import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / ".github/scripts/prepare-macos-release.py"
PACKAGE = "mac-app/package.json"
BRANCH = "release/v0.10.0"
REF = f"refs/heads/{BRANCH}"


class PrepareMacOSRelease(unittest.TestCase):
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
        self.git("init", "--bare", "--initial-branch=main", self.origin, cwd=self.root)
        self.git("clone", self.origin, self.checkout, cwd=self.root)
        self.git("config", "user.name", "Maintainer")
        self.git("config", "user.email", "maintainer@example.test")
        self.package = self.checkout / PACKAGE
        self.package.parent.mkdir()
        self.original = '{\n  "name": "effort",\n  "version": "0.9.9",\n  "extra": { "version": "0.9.9" }\n}\n'
        self.package.write_text(self.original)
        self.git("add", ".")
        self.git("commit", "-m", "Initial")
        self.git("push", "origin", "HEAD:main")
        self.base = self.git("rev-parse", "HEAD")

    def git(self, *args, cwd=None):
        return subprocess.run(["git", *args], cwd=cwd or self.checkout, env=self.env,
                              check=True, capture_output=True, text=True).stdout.strip()

    def prepare(self, version="0.10.0", success=True):
        result = subprocess.run([sys.executable, SCRIPT], cwd=self.checkout,
                                env=dict(self.env, RELEASE_VERSION=version), capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stderr

    def test_version_only_branch_compare_link_and_retry_after_main_advances(self):
        self.prepare()
        tip = self.git("rev-parse", REF, cwd=self.origin)
        self.assertEqual(self.git("rev-parse", "main", cwd=self.origin), self.base)
        self.assertEqual(self.git("rev-parse", f"{tip}^", cwd=self.origin), self.base)
        self.assertEqual(self.git("diff", "--name-only", self.base, tip, cwd=self.origin), PACKAGE)
        self.assertEqual(self.git("show", f"{tip}:{PACKAGE}", cwd=self.origin),
                         self.original.replace("0.9.9", "0.10.0", 1).strip())
        summary = self.summary.read_text()
        self.assertIn(f"https://github.com/example/effort/compare/main...{BRANCH}?expand=1", summary)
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
