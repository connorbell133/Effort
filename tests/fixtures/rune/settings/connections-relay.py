"""Private host relay for the native Settings regression, with no sockets or user configuration."""

import json
import sys

before, after = sys.argv[1:]


def publish(state):
    print(json.dumps({"connectionStatus": {
        "state": state,
        "url": "http://127.0.0.1:4000",
        "version": "0.1.4",
        "efforts": 1,
    }}), flush=True)


publish(before)
for line in sys.stdin:
    assert json.loads(line) == {"connectionCheck": True}
    publish(after)
