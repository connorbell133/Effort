#!/usr/bin/env python3
"""Deterministic alternate-screen workload for the disposable terminal comparison."""
import os
import re
import select
import signal
import termios
import tty


def write(text):
    os.write(1, text.encode())


def run():
    full = True
    resize = True
    counter = 0
    response = "Ready"
    pending = b""
    paste = False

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
                paste = False
            elif pending.startswith(b"\x1b[200~"):
                paste = True
                pending = pending[6:]
            elif b"\x1b[200~".startswith(pending):
                break
            else:
                key, pending = pending[0], pending[1:]
                if key == ord("q") and full:
                    write("\x1b[?2004l\x1b[?1049lHistory tail\r\n")
                    full = False
                elif key == ord("f"):
                    if not full:
                        write("\x1b[?1049h\x1b[?2004h")
                    full, counter, response = True, 0, "Ready"
                elif key == ord("x"):
                    counter += 1
                    response = f"ECHO {counter}"
                elif key == 3:
                    response = "INTERRUPT"
        resize = True


if __name__ == "__main__":
    original = termios.tcgetattr(0)
    try:
        tty.setraw(0)
        run()
    finally:
        termios.tcsetattr(0, termios.TCSANOW, original)
