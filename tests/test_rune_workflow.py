import re
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STEPS = re.split(r"(?m)^      - ", (ROOT / ".github/workflows/rune.yml").read_text().split("\n  preview:\n", 1)[1])
CONDITION = "if: steps.checks.outputs.rehearse == 'true'"


class RunePreviewChecks(unittest.TestCase):
    def test_only_the_same_commit_checks_are_conditional(self):
        conditional = [step.splitlines()[0] for step in STEPS if CONDITION in step]
        self.assertEqual(conditional, [
            "name: Package Effort from the same commit",
            "name: Install, launch and quit against Effort from the same commit",
            "name: Rehearse a restart and the return to the same Effort",
            "name: Rehearse the return to the released Effort 0.1.4-rc.3",
        ])
        # Nothing that needs Effort.app or the rehearsal is left outside the condition.
        for step in STEPS:
            if "mac-arm64/Effort.app" in step or "hosted.sh" in step:
                self.assertIn(CONDITION, step)
        self.assertNotIn("upload-artifact", "".join(STEPS))

    def choose(self, event, change):
        script = next(step for step in STEPS if step.startswith("name: Choose the checks"))
        script = textwrap.dedent(script.split("run: |\n", 1)[1])
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)

            def git(*args):
                subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
                               cwd=repo, check=True, capture_output=True)

            git("init", "-qb", "main")
            git("commit", "-q", "--allow-empty", "-m", "base")
            git("checkout", "-qb", "change")
            (repo / change).parent.mkdir(parents=True)
            (repo / change).write_text("x")
            git("add", "-A")
            git("commit", "-qm", "change")
            # main moves too, under the scripts: only the pull request's own change counts.
            git("checkout", "-q", "main")
            (repo / "rune/scripts").mkdir(parents=True, exist_ok=True)
            (repo / "rune/scripts/other.sh").write_text("x")
            git("add", "-A")
            git("commit", "-qm", "main moved")
            git("merge", "-q", "--no-ff", "-m", "merge", "change")
            output = repo / ".git/output"
            subprocess.run(["bash", "-e", "-c", script], cwd=repo, check=True, capture_output=True,
                           env={"PATH": "/usr/local/bin:/usr/bin:/bin", "GITHUB_EVENT_NAME": event, "GITHUB_OUTPUT": str(output)})
            return output.read_text().strip()

    def test_a_pull_request_rehearses_only_when_it_changes_the_scripts(self):
        self.assertEqual(self.choose("pull_request", "rune/src/main.rs"), "rehearse=false")
        self.assertEqual(self.choose("pull_request", "rune/scripts/dogfood/pair.mjs"), "rehearse=true")
        self.assertEqual(self.choose("pull_request", ".github/workflows/rune.yml"), "rehearse=true")
        for event in ("push", "workflow_dispatch"):
            self.assertEqual(self.choose(event, "rune/src/main.rs"), "rehearse=true")


if __name__ == "__main__":
    unittest.main()
