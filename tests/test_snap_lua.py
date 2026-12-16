"""rex_effort/snap.lua against a fake Rex: a session that is gone answers with no blocks, not a Lua error (EFT-52).

Runs where the `lupa` package (Lua for Python) is installed: `uv run --with lupa python -m unittest tests.test_snap_lua`.
"""
import pathlib
import unittest

try:
    import lupa
except ImportError:  # pragma: no cover
    lupa = None

SNAP = (pathlib.Path(__file__).resolve().parent.parent / "rex_effort" / "snap.lua").read_text()


def snap(mode, args):
    lua = lupa.LuaRuntime()
    lua.execute(
        """
        rex = { args = {}, call = function(method, a)
          if method == "session.list_blocks" then
            if MODE == "nil" then return nil end
            if MODE == "raise" then error("no such session") end
            return { blocks = { { creator_name = "com.superlogical.terminal", block_id = "b1" } } }
          end
          if method == "session.view" then return { windows = {} } end
          if method == "session.list" then return { sessions = { { session_id = "session:a", label = "renamed" } } } end
          if method == "target.resolve" then
            if MODE == "nil" then return nil end
            return { results = { { target = { session_id = "session:here" } } } }
          end
          return {}
        end }
        """.replace("MODE", repr(mode))
    )
    return lua.execute("return load(...)('lib')", SNAP)(lua.table_from(args))


@unittest.skipUnless(lupa, "needs lupa: uv run --with lupa python -m unittest tests.test_snap_lua")
class SnapLua(unittest.TestCase):
    def test_a_session_that_is_gone_has_no_blocks(self):
        for mode in ("nil", "raise"):
            r = snap(mode, {"sid": "session:gone"})
            self.assertTrue(r["gone"], mode)
            self.assertEqual(len(list(r["blocks"].values())), 0, mode)
        self.assertTrue(snap("ok", {})["gone"], "no sid")

    def test_a_live_session_lists_its_terminals(self):
        r = snap("ok", {"sid": "session:live"})
        self.assertIsNone(r["gone"])
        self.assertEqual(len(list(r["blocks"].values())), 1)

    def test_an_unknown_block_names_no_session(self):
        # A link to a block Rex does not know (EFT-263): no session, not "attempt to index a nil value".
        self.assertIsNone(snap("nil", {"name": "block:xyz", "block": "block:xyz"})["sid"])
        self.assertEqual(snap("ok", {"name": "block:b1", "block": "block:b1"})["sid"], "session:here")

    def test_a_session_id_names_its_session_after_a_rename_and_not_after_it_is_gone(self):
        # EFT-299: an effort keeps its session's id. The label can change; the id only goes when the session does.
        self.assertEqual(snap("ok", {"name": "session:a"})["sid"], "session:a")
        self.assertEqual(snap("ok", {"name": "session:a"})["label"], "renamed")
        self.assertEqual(snap("ok", {"name": "renamed"})["sid"], "session:a")
        self.assertIsNone(snap("ok", {"name": "session:gone"})["sid"])
        self.assertIsNone(snap("ok", {"name": "old-label"})["sid"])


if __name__ == "__main__":
    unittest.main()
