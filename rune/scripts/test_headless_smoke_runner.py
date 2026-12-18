"""Source-only smoke runner checks; no Cargo or real Rune processes are started."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

SCRIPT = Path(__file__).resolve().with_name("headless-smoke.sh")


class SmokeRunnerTests(unittest.TestCase):
    def setUp(self):
        self.stage = TemporaryDirectory(prefix="rune-smoke-runner-")
        self.addCleanup(self.stage.cleanup)
        self.root = Path(self.stage.name)
        self.log = self.root / "calls.jsonl"
        self.env = dict(os.environ)
        self.env.pop("RUNE_HEADLESS_BINARY", None)
        self.env["SMOKE_FIXTURE_LOG"] = str(self.log)
        self.env["PATH"] = f"{self.root}{os.pathsep}{self.env['PATH']}"

    def executable(self, name, body):
        path = self.root / name
        path.write_text("#!/usr/bin/env python3\n" + body)
        path.chmod(0o700)
        return path

    def run_smoke(self):
        return subprocess.run(["bash", str(SCRIPT)], env=self.env, capture_output=True,
                              text=True, timeout=20)

    def test_default_cargo_invocation_and_exit_code(self):
        self.executable("cargo", "import sys\nprint(repr(sys.argv[1:]), file=sys.stderr)\nsys.exit(19)\n")
        result = self.run_smoke()
        self.assertEqual(result.returncode, 19)
        self.assertIn("'run', '--locked', '--', '--scale', '1', '--scene', 'observed', '--tree'", result.stderr)

    def test_explicit_binary_runs_identical_scenarios_then_fails_audit(self):
        fixture_body = """import os, json, sys
from pathlib import Path
args = sys.argv[1:]
mode = 'cargo' if Path(sys.argv[0]).name == 'cargo' else 'pinned'
if mode == 'cargo':
    assert args[:3] == ['run', '--locked', '--'], args
    args = args[3:]
with open(os.environ['SMOKE_FIXTURE_LOG'], 'a') as log:
    log.write(json.dumps({'mode': mode, 'args': args}) + '\\n')
# Deliberately malformed exported tree; the actual shared metadata gate must reject it.
Path(args[args.index('--tree') + 1]).write_text(json.dumps({'accessibility': {'role':'group','children': [{'key':'duplicate','role':'group'},{'key':'duplicate','role':'group'}]}}))
"""
        self.executable("cargo", fixture_body)
        binary = self.executable("pinned binary", fixture_body)
        default = self.run_smoke()
        self.assertNotEqual(default.returncode, 0)
        self.assertIn("duplicate key 'duplicate'", default.stderr)
        default_calls = [json.loads(line) for line in self.log.read_text().splitlines()]
        self.log.unlink()
        self.env["RUNE_HEADLESS_BINARY"] = str(binary)
        result = self.run_smoke()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("duplicate key 'duplicate'", result.stderr)
        self.assertIn(str(binary), result.stdout)
        pinned_calls = [json.loads(line) for line in self.log.read_text().splitlines()]
        self.assertTrue(all(row["mode"] == "cargo" for row in default_calls))
        self.assertTrue(all(row["mode"] == "pinned" for row in pinned_calls))

        def normalized(calls):
            scenarios = []
            for row in calls:
                args = row["args"][:]
                args[args.index("--tree") + 1] = Path(args[args.index("--tree") + 1]).name
                scenarios.append(args)
            return scenarios

        self.assertEqual(normalized(default_calls), normalized(pinned_calls))
        calls = normalized(pinned_calls)
        self.assertGreaterEqual(len(calls), 16)
        self.assertTrue(all(a[:4] == ["--scale", "1", "--scene", "observed"] for a in calls))
        expected = {
            "initial.json", "studio.json", "local.json", "menu.json", "dock.json",
            "sheet-inbox.json", "sheet-bursts.json", "sheet-local-bursts.json",
            "dashboard.json", "archive.json", "voice.json", "appearance.json",
            "notifications.json", "chat-width-options.json", "interface-font-size-options.json",
            "code-font-size-options.json",
        }
        names = [a[a.index("--tree") + 1] for a in calls]
        self.assertTrue(expected <= set(names))
        self.assertEqual(len(names), len(set(names)))

    def test_explicit_binary_validation_and_failure_no_fallback(self):
        self.executable("cargo", "raise SystemExit('unexpected Cargo fallback')\n")
        nonexecutable = self.root / "nonexecutable"
        nonexecutable.write_text("not executable")
        for value in ("", "relative-path", str(self.root / "missing"), str(self.root), str(nonexecutable)):
            with self.subTest(path=value):
                self.env["RUNE_HEADLESS_BINARY"] = value
                result = self.run_smoke()
                self.assertEqual(result.returncode, 2)
                self.assertIn("must be an absolute path", result.stderr)
        binary = self.executable("failing", "raise SystemExit(23)\n")
        self.env["RUNE_HEADLESS_BINARY"] = str(binary)
        self.assertEqual(self.run_smoke().returncode, 23)


if __name__ == "__main__":
    unittest.main()
