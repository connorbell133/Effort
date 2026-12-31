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
    # Only an archive (-c) needs its target to exist: package.sh removes it afterwards.
    "ditto": '[[ $1 != -c ]] || touch "${@: -1}"',
    "sleep": "",
    # The private helper bundlers: require their exact source and destination, record how each
    # was run, and create its own files or fail before any disk image is made.
    "node": """
echo "$PWD $*" >> "$BUNDLER"
[[ $# == 2 && -f $1 ]] || exit 1
case "$1" in
  scripts/terminal/bundle.mjs)
    [[ $2 == 'dist/Effort Rune Preview.app/Contents/Resources/terminal' && -z ${BUNDLE_FAILS:-} ]] || exit 1
    files=(bridge.mjs ghostty-vt.wasm ghostty-callbacks.wasm gespenst-LICENSE gespenst-THIRD_PARTY_NOTICES.md) ;;
  scripts/worker-actions/bundle.mjs)
    [[ $2 == 'dist/Effort Rune Preview.app/Contents/Resources/worker-actions' && -z ${WORKER_BUNDLE_FAILS:-} ]] || exit 1
    files=(bridge.mjs) ;;
  *) exit 1 ;;
esac
mkdir -p "$2"
for file in "${files[@]}"; do
  echo "$file" > "$2/$file"
done
""",
    # Never the real xcrun. Apple answers $DMG_STATUS for the DMG and accepts the app.
    "xcrun": """
echo "$1 $2 ${3:-}" >> "$XCRUN"
if [[ $1 == notarytool ]]; then
  status=Accepted
  [[ $3 != *.dmg ]] || status=$DMG_STATUS
  echo "{\\"status\\": \\"$status\\"}"
  [[ $status != Error ]] || exit 1
fi
""",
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
    def package(self, failures=0, relay=True, change=None, inside=False, bundle_fails=False, worker_helper=True, worker_bundle_fails=False, **signing):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "around/checkout" if inside else Path(tmp)
            shutil.copytree(ROOT / "rune/scripts/preview", repo / "rune/scripts/preview")
            (repo / "rune/scripts/terminal").mkdir()
            shutil.copy(ROOT / "rune/scripts/terminal/bundle.mjs", repo / "rune/scripts/terminal/bundle.mjs")
            if worker_helper:
                (repo / "rune/scripts/worker-actions").mkdir()
                shutil.copy(ROOT / "rune/scripts/worker-actions/bundle.mjs", repo / "rune/scripts/worker-actions/bundle.mjs")
            (repo / "rune/target/release").mkdir(parents=True)
            (repo / "rune/target/release/effort-rune").touch()
            (repo / "LICENSE").touch()
            staged = repo / "rune/relay/host-relay.mjs"
            if relay:
                staged.parent.mkdir()
                shutil.copy(ROOT / "rune/relay/host-relay.mjs", staged)
                shutil.copy(ROOT / "rune/relay/peer-project.mjs", staged.parent)
            (repo / "bin").mkdir()
            for name, body in TOOLS.items():
                (repo / "bin" / name).write_text(f"#!/usr/bin/env bash\n{body}\n")
                (repo / "bin" / name).chmod(0o755)
            git = ["git", "-c", "user.name=Package", "-c", "user.email=package@example.invalid"]
            (repo / ".gitignore").write_text("/rune/target/\n/rune/dist/\n")
            for command in (["init", "-q"], ["add", "-A"], ["commit", "-qm", "source"]):
                subprocess.run([*git, *command], cwd=repo.parent if inside else repo, check=True)
            self.revision = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()
            if change:
                (repo / change).parent.mkdir(parents=True, exist_ok=True)
                (repo / change).write_text("not committed")
            tries = repo / "tries"
            env = {"PATH": f"{repo / 'bin'}:/usr/bin:/bin", "TRIES": str(tries), "FAILURES": str(failures),
                   "XCRUN": str(repo / "xcrun.log"), "BUNDLER": str(repo / "bundler.log"), **signing}
            if bundle_fails:
                env["BUNDLE_FAILS"] = "1"
            if worker_bundle_fails:
                env["WORKER_BUNDLE_FAILS"] = "1"
            result = subprocess.run(
                ["bash", str(repo / "rune/scripts/preview/package.sh")],
                env=env, capture_output=True, text=True, timeout=60,
            )
            self.images = sorted(p.name for p in (repo / "rune/dist").glob("*.dmg"))
            plist = repo / "rune/dist/Effort Rune Preview.app/Contents/Info.plist"
            self.plist = plist.read_text() if plist.exists() else ""
            log = repo / "xcrun.log"
            self.xcrun = log.read_text().splitlines() if log.exists() else []
            bundled = repo / "rune/dist/Effort Rune Preview.app/Contents/Resources/host-relay.mjs"
            self.bundled = bundled.read_bytes() if bundled.exists() else None
            if self.bundled:
                self.assertEqual((bundled.parent / "peer-project.mjs").read_bytes(),
                                 (ROOT / "rune/relay/peer-project.mjs").read_bytes())
            bundler = repo / "bundler.log"
            self.bundler = bundler.read_text().splitlines() if bundler.exists() else []
            self.bundler = [line.replace(str(repo), "REPO") for line in self.bundler]
            terminal = repo / "rune/dist/Effort Rune Preview.app/Contents/Resources/terminal"
            self.terminal = sorted(p.name for p in terminal.iterdir()) if terminal.exists() else []
            worker_actions = repo / "rune/dist/Effort Rune Preview.app/Contents/Resources/worker-actions"
            self.worker_actions = sorted(p.name for p in worker_actions.iterdir()) if worker_actions.exists() else []
            return result, len(tries.read_text().splitlines()) if tries.exists() else 0

    def test_retries_a_momentary_failure(self):
        result, tries = self.package(failures=1)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(tries, 2)
        self.assertIn("hdiutil create failed (try 1 of 3, exit 1): Resource busy", result.stderr)
        self.assertEqual(result.stdout.splitlines(), [f"built from commit {self.revision}", "complete"])
        self.assertEqual(self.images, [self.image()])

    def image(self, dirty=""):
        return f"Effort-Rune-Preview-1.2.3-{self.revision[:12]}{dirty}-arm64.dmg"

    def test_names_the_commit_and_marks_what_it_does_not_cover(self):
        # The untracked files the test itself adds (bin/, tries) are not in the package.
        for change, dirty in ((None, ""), ("notes.txt", ""), ("LICENSE", "-dirty"), ("rune/src/new.rs", "-dirty"),
                              ("packages/ui/src/new.ts", "-dirty")):
            with self.subTest(change):
                result, _ = self.package(change=change)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"built from commit {self.revision}{dirty}\n", result.stdout)
                self.assertEqual(self.images, [self.image(dirty)])
                self.assertIn(f"<key>EffortSourceRevision</key><string>{self.revision}{dirty}</string>", self.plist)

    def test_refuses_to_borrow_the_commit_of_a_repository_around_it(self):
        result, tries = self.package(inside=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((tries, self.images), (0, []))
        self.assertIn("is not a checkout of its own", result.stderr)

    def test_bundles_the_host_relay_and_stops_without_it(self):
        result, _ = self.package()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bundled, (ROOT / "rune/relay/host-relay.mjs").read_bytes())
        result, tries = self.package(relay=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tries, 0)
        self.assertIn("host-relay.mjs", result.stderr)

    def test_bundles_both_helpers_and_stops_without_either(self):
        result, _ = self.package()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bundler, [
            "REPO/rune scripts/terminal/bundle.mjs dist/Effort Rune Preview.app/Contents/Resources/terminal",
            "REPO/rune scripts/worker-actions/bundle.mjs dist/Effort Rune Preview.app/Contents/Resources/worker-actions",
        ])
        self.assertEqual(self.terminal, ["bridge.mjs", "gespenst-LICENSE", "gespenst-THIRD_PARTY_NOTICES.md",
                                         "ghostty-callbacks.wasm", "ghostty-vt.wasm"])
        self.assertEqual(self.worker_actions, ["bridge.mjs"])
        result, tries = self.package(bundle_fails=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tries, 0, "a disk image was made without the terminal helper")
        self.assertEqual(result.stdout, "")
        for args in ({"worker_helper": False}, {"worker_bundle_fails": True}):
            with self.subTest(args):
                result, tries = self.package(**args)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(tries, 0, "a disk image was made without the worker action helper")
                self.assertEqual(result.stdout, "")
                self.assertIn("scripts/worker-actions/bundle.mjs", result.stderr)

    def test_gives_up_after_three_tries_and_says_why(self):
        result, tries = self.package(failures=9)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tries, 3)
        self.assertIn("(try 3 of 3, exit 1): Resource busy", result.stderr)
        self.assertIn("FAIL: hdiutil create did not succeed", result.stderr)

    def notarized_package(self, dmg_status):
        # Made-up values: the fake codesign and xcrun read none of them.
        result, _ = self.package(
            CODESIGN_IDENTITY="fake identity", APPLE_API_KEY="/no/such/key.p8",
            APPLE_API_KEY_ID="fake", APPLE_API_ISSUER="fake", DMG_STATUS=dmg_status,
        )
        return result

    def test_staples_and_checksums_an_accepted_dmg(self):
        result = self.notarized_package("Accepted")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines()[-1], "complete")
        self.assertIn(f"stapler staple dist/{self.image()}", self.xcrun)

    def test_stops_when_dmg_notarization_fails(self):
        # Rejected: notarytool exits 0 with another status. Error: notarytool itself fails.
        for status in ("Invalid", "Error"):
            with self.subTest(status):
                result = self.notarized_package(status)
                self.assertNotEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertNotIn(f"stapler staple dist/{self.image()}", self.xcrun)


class DiskImageAttach(unittest.TestCase):
    def attach(self, failures):
        # hdiutil and sleep are shell functions here: nothing is mounted and nothing waits.
        script = """
source "$1"
waited=0
# A file: the helper runs hdiutil in a subshell.
hdiutil() { echo x >> "$CALLS"; (( $(wc -l < "$CALLS") > FAILURES )) || { echo "Resource temporarily unavailable"; return 1; }; }
sleep() { waited=$((waited + $1)); }
status=0
disk_image attach image.dmg || status=$?
echo $status $(wc -l < "$CALLS") $waited
"""
        with tempfile.TemporaryDirectory() as tmp:
            return subprocess.run(
                ["bash", "-c", script, "bash", str(ROOT / "rune/scripts/preview/disk-image.sh")],
                env={"PATH": "/usr/bin:/bin", "FAILURES": str(failures), "CALLS": f"{tmp}/calls"},
                capture_output=True, text=True, timeout=60,
            )

    def test_succeeds_after_three_temporary_failures(self):
        result = self.attach(failures=3)
        self.assertEqual(result.stdout.split(), ["0", "4", "12"], result.stderr)

    def test_stops_after_six_tries(self):
        result = self.attach(failures=99)
        self.assertEqual(result.stdout.split(), ["1", "6", "30"], result.stderr)
        self.assertIn("(try 6 of 6, exit 1): Resource temporarily unavailable", result.stderr)


if __name__ == "__main__":
    unittest.main()
