import itertools
import os
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path


SELECT = Path(__file__).resolve().parents[1] / ".github/scripts/macos-preflight-paths.sh"


class MacPreflightPaths(unittest.TestCase):
    def test_complete_pr_diff_and_errors(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)

            def git(*args):
                return subprocess.check_output(
                    ["git", *args], cwd=repo, text=True, stderr=subprocess.PIPE
                ).strip()

            def commit():
                git("add", "-A")
                git("-c", "user.name=Test", "-c", "user.email=test@example.com",
                    "commit", "-qm", "fixture")
                return git("rev-parse", "HEAD")

            def select(base, head):
                return subprocess.run(
                    ["bash", str(SELECT)], cwd=repo, text=True, capture_output=True,
                    env={**os.environ, "BASE_SHA": base, "HEAD_SHA": head},
                )

            def assert_selection(base, head, expected):
                result = select(base, head)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.strip(), "package=" + expected)

            git("init", "-q")
            (repo / "README.md").touch()
            (repo / "runtime.ts").touch()
            ancestor = commit()
            (repo / "base-only").touch()
            base = commit()
            git("checkout", "--detach", ancestor)
            (repo / "docs").mkdir()
            for index in range(320):
                (repo / "docs" / f"{index}.md").touch()
            docs = commit()
            assert_selection(base, docs, "false")
            (repo / "rune" / "src").mkdir(parents=True)
            (repo / "rune" / "src" / "view.rs").touch()
            (repo / "tests" / "fixtures" / "rune").mkdir(parents=True)
            (repo / "tests" / "fixtures" / "rune" / "proof.json").touch()
            native = commit()
            assert_selection(base, native, "false")
            (repo / "runtime.ts").rename(repo / "rune" / "runtime.ts")
            assert_selection(base, commit(), "true")
            git("reset", "--hard", native)
            (repo / "rune" / "src" / "view.rs").rename(repo / "view.rs")
            assert_selection(base, commit(), "true")
            git("reset", "--hard", native)
            (repo / "packages").mkdir()
            (repo / "packages" / "shared.ts").touch()
            assert_selection(base, commit(), "true")
            git("reset", "--hard", docs)
            for path in (".github/workflows/macos-rc.yml", ".github/scripts/macos_release.py",
                         "apps/desktop/scripts/sign.sh", "apps/desktop/build/entitlements.mac.plist",
                         "apps/desktop/src/main/updater.ts", "skills/example/SKILL.md",
                         "tests/test_rc.py", "z\nstrange"):
                with self.subTest(path=path):
                    file = repo / path
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.touch()
                    assert_selection(base, commit(), "true")
                    git("reset", "--hard", docs)
            (repo / "runtime.ts").rename(repo / "docs" / "renamed.md")
            assert_selection(base, commit(), "true")
            failure = select(base, "0" * 40)
            self.assertNotEqual(failure.returncode, 0)
            self.assertEqual(failure.stdout, "")

    def test_workspace_installs_run_from_repository_root(self):
        # The macOS jobs default to apps/desktop. Every sibling package path is root-relative.
        for job in ("preflight", "release"):
            workflow = (SELECT.parents[1] / f"workflows/macos-{job}.yml").read_text()
            for package in ("engine/node", "packages/ui", "apps/web"):
                with self.subTest(job=job, package=package):
                    self.assertIn(f"      - run: pnpm --dir {package} install --frozen-lockfile\n"
                                  "        working-directory: .\n", workflow)

    def test_workflow_gate(self):
        workflow = (SELECT.parents[1] / "workflows/macos-preflight.yml").read_text()
        # Default types only: an `edited` event (a title or description change) does not change what is packaged.
        self.assertIn("on:\n  # Not `edited`", workflow)
        self.assertNotIn("types:", workflow.split("\njobs:\n", 1)[0])
        # A newer push cancels the PR's earlier run instead of queueing behind it for a macOS runner.
        self.assertIn("concurrency:\n  group: ${{ github.workflow }}-${{ github.event.pull_request.number }}\n"
                      "  cancel-in-progress: true\n", workflow)
        gate = workflow.split("\n  gate:\n", 1)[1]
        for binding in ("needs: [changes, package]", "if: ${{ !cancelled() }}",
                        "DETECTION: ${{ needs.changes.result }}",
                        "REQUIRED: ${{ needs.changes.outputs.package }}",
                        "PACKAGE_RESULT: ${{ needs.package.result }}"):
            self.assertIn(binding, gate)
        # Exercise the gate's actual Bash step without adding a YAML dependency.
        step = textwrap.dedent(gate.split("        run: |\n", 1)[1])
        conclusions = ["success", "failure", "cancelled", "skipped"]
        for detection, required, package in itertools.product(conclusions, ["true", "false", ""], conclusions):
            with self.subTest(detection=detection, required=required, package=package):
                result = subprocess.run(["bash", "-ec", step], stdout=subprocess.DEVNULL,
                                        env={**os.environ, "DETECTION": detection,
                                             "REQUIRED": required, "PACKAGE_RESULT": package})
                expected = detection == "success" and (required, package) in {
                    ("true", "success"), ("false", "skipped")
                }
                self.assertEqual(result.returncode == 0, expected)
