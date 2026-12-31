import re
import unittest
from pathlib import Path

WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"


class CIUsagePolicy(unittest.TestCase):
    def workflow(self, name):
        return (WORKFLOWS / name).read_text()

    def test_runner_jobs_have_limits_and_use_reviewed_standard_labels(self):
        # Keep the allowed labels explicit; a new runner class needs a usage review.
        runners = {"ubuntu-latest", "macos-15"}
        for path in WORKFLOWS.glob("*.y*ml"):
            jobs = path.read_text().split("\njobs:\n", 1)[1]
            for job in re.split(r"\n(?=  [\w-]+:\n)", jobs):
                name = job.splitlines()[0].strip()
                with self.subTest(workflow=path.name, job=name):
                    runner = re.search(r"^    runs-on: (.+)$", job, re.M)
                    if runner:
                        self.assertIn(runner[1], runners)
                        limit = re.search(r"^    timeout-minutes: ([1-9][0-9]*)$", job, re.M)
                        self.assertIsNotNone(limit)
                        self.assertLessEqual(int(limit[1]), 90)
                    else:
                        self.assertRegex(job, r"(?m)^    uses: \.\./|^    uses: \./")

    def test_routine_uploads_expire_and_release_uploads_remain_unchanged(self):
        for path in WORKFLOWS.glob("*.y*ml"):
            if path.name == "macos-release.yml":
                continue
            for upload in re.split(r"(?m)^      - ", path.read_text()):
                if "actions/upload-artifact@" in upload:
                    with self.subTest(workflow=path.name):
                        self.assertIn("retention-days: 7", upload)

    def test_no_duplicate_producers_or_superseded_rune_runs(self):
        for name in ("client-ts.yml", "ui-package.yml"):
            triggers = self.workflow(name).split("\npermissions:", 1)[0]
            with self.subTest(workflow=name):
                self.assertIn("  workflow_dispatch:", triggers)
                self.assertIn("  workflow_call:", triggers)
                self.assertNotRegex(triggers, r"(?m)^  (push|pull_request):")
        rune = self.workflow("rune.yml")
        self.assertIn(
            "group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && "
            "github.event.pull_request.number || github.run_id }}",
            rune,
        )
        self.assertIn("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", rune)

    def test_package_skip_does_not_skip_required_runtime_or_secret_checks(self):
        suite = self.workflow("test.yml")
        runtime = suite.split("\n  runtime:\n", 1)[1].split("\n  standalone-engine:", 1)[0]
        self.assertIn("needs: installed-recovery-paths", runtime)
        self.assertIn("if: ${{ !cancelled() }}", runtime)
        self.assertIn(
            "if: github.event_name == 'pull_request' && needs.installed-recovery-paths.result != 'success'",
            runtime,
        )
        self.assertIn("run: exit 1", runtime)
        self.assertIn("node .github/scripts/ci-usage.mjs", runtime)
        for name in ("standalone-client", "standalone-ui", "standalone-engine"):
            body = re.split(r"\n  [\w-]+:\n", suite.split(f"\n  {name}:\n", 1)[1], maxsplit=1)[0]
            self.assertIn("github.event_name != 'pull_request'", body)
            self.assertIn("needs.installed-recovery-paths.outputs.packages == 'true'", body)
        # Without an explicit condition, the selector skipped on main also skips everything after the producers.
        for name in ("standalone-gateway", "standalone-desktop"):
            body = re.split(r"\n  [\w-]+:\n", suite.split(f"\n  {name}:\n", 1)[1], maxsplit=1)[0]
            needs = re.search(r"(?m)^    needs: \[(.+)\]$", body)[1].split(", ")
            condition = re.search(r"(?m)^    if: (.+)$", body)[1]
            self.assertIn("!cancelled()", condition)
            for job in needs:
                self.assertIn(f"needs.{job}.result == 'success'", condition)
        gitleaks = suite.split("\n  gitleaks:\n", 1)[1]
        self.assertNotRegex(gitleaks, r"(?m)^    (if|needs):")
