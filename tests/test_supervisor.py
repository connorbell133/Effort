"""Real terminal job control, without Rex or a harness installed."""
import json
import os
import pty
import subprocess
import sys
import select
import tempfile
import time
import unittest
import uuid
from pathlib import Path

from rex_effort import supervisor


class SupervisorTest(unittest.TestCase):
    def setUp(self):
        bid = "block:" + str(uuid.uuid4())
        # The suite's thread pool may already be running. Acquire the controlling tty in a fresh interpreter.
        self.tty, slave = pty.openpty()
        attach = "import fcntl,os,sys,termios; fcntl.ioctl(0,termios.TIOCSCTTY,0); os.execv(sys.argv[1],sys.argv[1:])"
        cmd = supervisor.command(["/bin/sleep", "60"])
        try:
            self.proc = subprocess.Popen([sys.executable, "-c", attach, *cmd], start_new_session=True,
                                         stdin=slave, stdout=slave, stderr=slave, env={**os.environ, "REX_BLOCK": bid})
        finally:
            os.close(slave)
        self.bid, self.pid = bid, self.proc.pid
        self.addCleanup(self.close_supervisor)
        self.wait(lambda: supervisor.running(bid))

    def close_supervisor(self):
        self.proc.terminate()
        os.close(self.tty)
        self.proc.wait(timeout=5)

    def wait(self, check):
        end = time.monotonic() + 5
        while not check():
            self.assertLess(time.monotonic(), end, "supervisor timed out")
            time.sleep(.01)

    def test_replace_rollback_interrupt_and_restart(self):
        bid, pid, tty = self.bid, self.pid, self.tty

        def read_until(needle):
            data = b""
            end = time.monotonic() + 5
            while needle not in data:
                self.assertTrue(select.select([tty], [], [], max(0, end - time.monotonic()))[0], data)
                data += os.read(tty, 4096)
            return data

        old = os.tcgetpgrp(tty)
        self.assertNotEqual(old, pid)
        with self.assertRaises(RuntimeError):
            supervisor.replace(bid, ["/does/not/exist"], lambda: True)
        self.assertEqual(os.tcgetpgrp(tty), old)
        with self.assertRaisesRegex(RuntimeError, "failed its startup check"):
            supervisor.replace(bid, ["/bin/sleep", "10"], lambda: False)
        self.assertEqual(os.tcgetpgrp(tty), old)

        # Losing the CLI after the candidate starts must release the old agent without another client command.
        with supervisor.connect(bid) as f:
            supervisor.send(f, [sys.executable, "-c", "import time; time.sleep(30)"])
            self.assertTrue(supervisor.receive(f)["started"])
        end = time.monotonic() + 5
        while os.tcgetpgrp(tty) != old and time.monotonic() < end:
            time.sleep(.01)
        self.assertEqual(os.tcgetpgrp(tty), old)

        def verified():
            self.assertTrue(supervisor.running(bid))
            return os.tcgetpgrp(tty) not in (old, pid)

        supervisor.replace(bid, ["/bin/sleep", "20"], verified)
        with self.assertRaises(ProcessLookupError):
            os.kill(old, 0)
        sleep_pid = os.tcgetpgrp(tty)
        os.write(tty, b"\x1a")
        read_until(b"resume")
        os.write(tty, b"\n")
        end = time.monotonic() + 5
        while os.tcgetpgrp(tty) != sleep_pid and time.monotonic() < end:
            time.sleep(.01)
        self.assertEqual(os.tcgetpgrp(tty), sleep_pid)
        os.write(tty, b"\x03")
        read_until(b"restart")
        self.assertFalse(supervisor.running(bid))
        os.write(tty, b"\n")
        end = time.monotonic() + 5
        while not supervisor.running(bid) and time.monotonic() < end:
            time.sleep(.01)
        self.assertTrue(supervisor.running(bid))
        self.assertNotIn(os.tcgetpgrp(tty), (pid, sleep_pid))

    def test_durable_commit_and_failed_write(self):
        bid, tty = self.bid, self.tty
        old = os.tcgetpgrp(tty)
        with tempfile.TemporaryDirectory() as folder:
            path = str(Path(folder) / "state.json")
            decision = (path, "next")
            def failed():
                raise OSError("disk full")
            with self.assertRaisesRegex(OSError, "disk full"):
                supervisor.replace(bid, ["/bin/sleep", "30"], lambda: True, failed, decision)
            self.assertEqual(os.tcgetpgrp(tty), old)
            def persist():
                os.kill(old, 0)  # still alive at the durable commit
                Path(path).write_text(json.dumps({"generation": {bid: "next"}}))
            supervisor.replace(bid, ["/bin/sleep", "30"], lambda: True, persist, decision)
            self.assertNotEqual(os.tcgetpgrp(tty), old)
            with self.assertRaises(ProcessLookupError):
                os.kill(old, 0)

    def test_disconnect_after_prepare_follows_persisted_decision(self):
        bid, tty = self.bid, self.tty
        old = os.tcgetpgrp(tty)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "state.json"
            for persist in (False, True):
                with supervisor.connect(bid) as conn:
                    supervisor.send(conn, {"argv": ["/bin/sleep", "30"], "decision": [str(path), "next"]})
                    self.assertTrue(supervisor.receive(conn)["started"])
                    candidate = os.tcgetpgrp(tty)
                    supervisor.send(conn, "prepare")
                    self.assertTrue(supervisor.receive(conn)["prepared"])
                    if persist:
                        path.write_text(json.dumps({"generation": {bid: "next"}}))
                if persist:
                    def old_gone():
                        try:
                            os.kill(old, 0)
                            return False
                        except ProcessLookupError:
                            return True
                    self.wait(old_gone)
                    self.wait(lambda: os.tcgetpgrp(tty) == candidate)
                else:
                    self.wait(lambda: os.tcgetpgrp(tty) == old)
