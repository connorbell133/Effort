import json
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
T3_NOTICE = Path("mac-app/src/renderer/src/components/ui/LICENSE-t3code")


class ProjectLicense(unittest.TestCase):
    def test_effort_declares_mit_and_preserves_the_t3_notice(self):
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertTrue(license_text.startswith("MIT License\n\nCopyright (c) "))
        package = json.loads((ROOT / "mac-app/package.json").read_text(encoding="utf-8"))
        self.assertEqual(package["license"], "MIT")
        for document in ("README.md", "CONTRIBUTING.md"):
            with self.subTest(document=document):
                self.assertIn("[MIT License](LICENSE)", (ROOT / document).read_text(encoding="utf-8"))
        self.assertIn("Copyright (c) 2026 T3 Tools Inc.", (ROOT / T3_NOTICE).read_text(encoding="utf-8"))
