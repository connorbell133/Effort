#!/usr/bin/env python3
"""Deterministic alternate-screen workload for the disposable terminal comparison."""
import json
import os
import re
import select
import signal
import sys
import termios
import time
import tty


def write(text):
    os.write(1, text.encode())


def record(ledger, kind, value):
    # The decision driver reads which worker actually received each input.
    if ledger:
        ledger.write(json.dumps({"t": time.time(), "kind": kind, "value": value}) + "\n")
        ledger.flush()


def run(ledger=None):
    full = True
    resize = True
    counter = 0
    response = "Ready"
    pending = b""
    paste = False
    late_at = None
    late = 0
    bursts = 0

    def changed_size(*_):
        nonlocal resize
        resize = True

    def draw():
        cols, rows = os.get_terminal_size(1)
        write("\x1b[H\x1b[2J\x1b[32;1mRex full-screen fixture\x1b[0m\r\n"
              f"Copy target: Rune 雪 café e\u0301\r\nGrid {cols}x{rows}\r\n{response}\r\n"
              "x echo   Ctrl-C interrupt   q history   f reset\r\n"
              f"\x1b[{rows};{max(1, cols-6)}H\x1b[44m BOTTOM\x1b[0m\x1b[5;1H")

    signal.signal(signal.SIGWINCH, changed_size)
    for n in range(160):
        write(f"History {n:03} 雪 Café\r\n")
    write("\x1b[?1049h\x1b[?2004h")
    while True:
        if resize and full:
            draw()
        resize = False
        ready, _, _ = select.select([0], [], [], 0.05)
        if late_at is not None and time.monotonic() >= late_at:
            late += 1
            late_at, response, resize = None, f"LATE {late}", True
        if not ready:
            continue
        data = os.read(0, 65536)
        if not data:
            return
        pending += data
        while pending:
            if paste:
                end = pending.find(b"\x1b[201~")
                if end == -1:
                    break
                content, pending = pending[:end], pending[end + 6:]
                display = content.decode(errors="replace").replace("\r", "|").replace("\n", "|")
                response = "PASTE " + re.sub(r"[\x00-\x1f\x7f]", "?", display)[:160]
                record(ledger, "paste", response)
                paste = False
            elif pending.startswith(b"\x1b[200~"):
                paste = True
                pending = pending[6:]
            elif b"\x1b[200~".startswith(pending):
                break
            else:
                key, pending = pending[0], pending[1:]
                record(ledger, "key", key)
                if key == ord("q") and full:
                    write("\x1b[?2004l\x1b[?1049lHistory tail\r\n")
                    full = False
                elif key == ord("f"):
                    if not full:
                        write("\x1b[?1049h\x1b[?2004h")
                    full, counter, response = True, 0, "Ready"
                    late_at, late, bursts = None, 0, 0
                elif key == ord("x"):
                    counter += 1
                    response = f"ECHO {counter}"
                elif key == 3:
                    response = "INTERRUPT"
                elif key == ord("l"):
                    late_at = time.monotonic() + 1.5
                elif key == ord("b") and full:
                    bursts += 1
                    for n in range(2000):
                        write(f"Burst {bursts} line {n:04} 雪 café sustained output sample\r\n")
                    response = f"BURST DONE {bursts}"
        resize = True


if __name__ == "__main__":
    original = termios.tcgetattr(0)
    try:
        tty.setraw(0)
        if len(sys.argv) > 1:
            with open(sys.argv[1], "a", encoding="utf-8") as ledger:
                run(ledger)
        else:
            run()
    finally:
        termios.tcsetattr(0, termios.TCSANOW, original)
