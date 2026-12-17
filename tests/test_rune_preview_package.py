import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]

# Stand-ins for the build and macOS tools, so package.sh runs anywhere.
TOOLS = {
    "uname": "echo arm64",
    "plutil": '[[ $1 != -extract ]] || echo 1.2.3',
    "cargo": "",
    "sips": "",
    "codesign": "",
    "ditto": "",
    "sleep": "",
    "shasum": 'cat "${@: -1}"',
    # Fails the first $FAILURES tries, leaving a partial image that only -ov may replace.
    "hdiutil": """
image=${@: -1}
echo x >> "$TRIES"
if [[ -e $image && " $* " != *" -ov "* ]]; then echo "File exists" >&2; exit 1; fi
if (( $(wc -l < "$TRIES") <= FAILURES )); then
  echo partial > "$image"
  [[ " $* " == *" -quiet "* ]] || echo "Resource busy" >&2
  exit 1
fi
echo complete > "$image"
""",
}


class RunePreviewDiskImage(unittest.TestCase):
    def package(self, failures):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            shutil.copytree(ROOT / "rune/scripts/preview", repo / "rune/scripts/preview")
            (repo / "rune/target/release").mkdir(parents=True)
            (repo / "rune/target/release/effort-rune").touch()
            (repo / "LICENSE").touch()
            (repo / "bin").mkdir()
            for name, body in TOOLS.items():
                (repo / "bin" / name).write_text(f"#!/usr/bin/env bash\n{body}\n")
                (repo / "bin" / name).chmod(0o755)
            tries = repo / "tries"
            env = {"PATH": f"{repo / 'bin'}:/usr/bin:/bin", "TRIES": str(tries), "FAILURES": str(failures)}
            result = subprocess.run(
                ["bash", str(repo / "rune/scripts/preview/package.sh")],
                env=env, capture_output=True, text=True, timeout=60,
            )
            return result, len(tries.read_text().splitlines())

    def test_retries_a_momentary_failure(self):
        result, tries = self.package(failures=1)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(tries, 2)
        self.assertIn("hdiutil create failed (try 1 of 3, exit 1): Resource busy", result.stderr)
        self.assertEqual(result.stdout.strip(), "complete")

    def test_gives_up_after_three_tries_and_says_why(self):
        result, tries = self.package(failures=9)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tries, 3)
        self.assertIn("(try 3 of 3, exit 1): Resource busy", result.stderr)
        self.assertIn("FAIL: hdiutil create did not succeed", result.stderr)


if __name__ == "__main__":
    unittest.main()
