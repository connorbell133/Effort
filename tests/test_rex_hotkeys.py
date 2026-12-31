import pathlib
import shutil
import tempfile
import unittest

try:
    import lupa
except ImportError:  # pragma: no cover
    lupa = None

HOTKEYS = pathlib.Path(__file__).resolve().parents[1] / "rex" / "effort.lua"


@unittest.skipUnless(lupa, "needs lupa: uv run --with lupa python -m unittest tests.test_rex_hotkeys")
class RexHotkeys(unittest.TestCase):
    def read_inbox(self, root, *, path="/custom/bin", override=""):
        rex_dir = root / "rex"
        rex_dir.mkdir(parents=True)
        script = rex_dir / "effort.lua"
        shutil.copyfile(HOTKEYS, script)
        lua = lupa.LuaRuntime()
        return lua.execute(
            """
            local script, path, override = ...
            local env = { HOME = '/fixture/home', PATH = path, REX_EFFORT_BIN = override }
            os.getenv = function(name) return env[name] end
            local actions, command, args
            actions = {}
            rex = {
              action = function(spec) actions[spec.name] = spec.run end,
              bind = function() end,
              exec = function(argv, options)
                command, args = argv, options.env
                return { ok = true, stdout = 'fixture' }
              end,
              json = { decode = function() return { { id = 'block:worker' } } end },
              ui = { pick = function() return nil end },
            }
            dofile(script)
            actions.effort_inbox({ session_id = 'session:fixture' })
            return command[1], command[2], command[3], command[4], args.PATH
            """,
            str(script), path, override,
        )

    def install_entry(self, root):
        entry = root / "bin" / "rex-effort"
        entry.parent.mkdir(parents=True)
        entry.write_text("#!/bin/sh\nexit 0\n")
        entry.chmod(0o755)
        return entry

    def test_source_wrapper_and_explicit_override(self):
        with tempfile.TemporaryDirectory() as temp:
            source = pathlib.Path(temp) / "source"
            entry = self.install_entry(source)
            self.assertEqual(self.read_inbox(source)[:4], (str(entry), "-e", "session:fixture", "inbox"))
            override_root = pathlib.Path(temp) / "override"
            self.install_entry(override_root)
            self.assertEqual(self.read_inbox(override_root, override="/chosen/effort")[0], "/chosen/effort")

    def test_installed_engine_finds_the_public_cli_beside_it(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp).resolve()
            engine = root / "engine" / "node"
            engine.mkdir(parents=True)
            (engine / "engine-artifact.json").write_text("{}")
            entry = self.install_entry(root / "cli")
            (root / "cli" / "cli-artifact.json").write_text("{}")
            self.assertEqual(pathlib.Path(self.read_inbox(engine)[0]).resolve(), entry)

    def test_desktop_hotkeys_prefer_the_bundled_public_cli(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            self.install_entry(root)
            bundled = self.install_entry(root / "cli")
            self.assertEqual(self.read_inbox(root)[0], str(bundled))

    def test_engine_only_install_uses_the_inherited_path(self):
        with tempfile.TemporaryDirectory() as temp:
            engine = pathlib.Path(temp) / "engine"
            engine.mkdir()
            (engine / "engine-artifact.json").write_text("{}")
            command, _, _, _, path = self.read_inbox(engine, path="/installed/effort/bin")
            self.assertEqual(command, "rex-effort")
            self.assertEqual(path.split(":")[0], "/installed/effort/bin")
            self.assertIn("/usr/bin", path.split(":"))
