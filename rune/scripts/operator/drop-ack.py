"""Relay proxy: forwards Rune's lines to the real relay and back, but drops the engine's reply
to the first block.send and then ends the relay, as a connection lost after the engine accepted
the write. Later relays (the marker exists) pass everything through. Logs ids and ops only."""
import json, os, subprocess, sys, threading

marker, log, argv = sys.argv[1], sys.argv[2], sys.argv[3:]
child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
sends = set()

def note(**fields):
    with open(log, "a") as out:
        out.write(json.dumps(fields) + "\n")

def upstream():
    for line in sys.stdin:
        try:
            frame = json.loads(line)
            if frame.get("op") == "block.send":
                sends.add(frame["id"])
                note(event="request", op="block.send", id=frame["id"], block=frame["params"]["block"])
        except (ValueError, KeyError, TypeError):
            pass
        child.stdin.write(line)
        child.stdin.flush()
    child.stdin.close()

threading.Thread(target=upstream, daemon=True).start()
for line in child.stdout:
    try:
        frame = json.loads(line)
    except ValueError:
        frame = {}
    if isinstance(frame, dict) and frame.get("id") in sends:
        note(event="reply", id=frame["id"], result=frame.get("result"), code=frame.get("code"))
        if not os.path.exists(marker):
            open(marker, "w").close()
            note(event="dropped-reply-and-closed-relay", id=frame["id"])
            child.kill()
            os._exit(0)
    sys.stdout.write(line)
    sys.stdout.flush()
