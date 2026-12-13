"""Fixture-only v1 JSONL client and substitute host. Python standard library only."""
import argparse
import json
import socket
from collections import Counter
from pathlib import Path


OPS = ("board", "burst.check", "burst.create", "operation.lookup")


def require(condition, message):
    if not condition:
        raise AssertionError(message)


class Contract:
    def __init__(self, directory):
        self.directory = directory
        self.operations = self.read("operations-v1.json")
        self.wire = self.read("wire-v1.fixtures.json")
        self.stream = self.read("board-stream-v1.fixtures.json")

    def read(self, name):
        return json.loads((self.directory / name).read_text(encoding="utf-8"))

    def example(self, op):
        return self.read(self.operations[op]["fixtures"])["accepted"][0]

    def greeting(self, state):
        return next(message for message in self.stream["linkAndRex"] if message.get("link") == state)


class Wire:
    def __init__(self, peer):
        self.peer = peer
        self.peer.settimeout(15)
        self.lines = peer.makefile("rb")

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.lines.close()
        self.peer.close()

    def read(self):
        line = self.lines.readline(1_048_576)
        if not line:
            return None
        require(line.endswith(b"\n"), "Incomplete or oversized JSONL frame")
        frame = json.loads(line)
        require(isinstance(frame, dict), "Expected an object frame")
        return frame

    def send(self, value):
        self.peer.sendall(json.dumps(value, ensure_ascii=False).encode("utf-8") + b"\n")


class Client:
    def __init__(self, wire, contract):
        self.wire = wire
        self.contract = contract
        self.next_id = 1
        self.patches = []
        while True:
            greeting = wire.read()
            require(greeting is not None, "Host closed before link discovery")
            if "link" in greeting:
                require(greeting == contract.greeting(greeting["link"]), "Incompatible link greeting")
                if greeting["link"] == "up":
                    break
        ping = dict(contract.wire["discovery"][0], id=self.allocate_id())
        wire.send(ping)
        info = self.receive(ping["id"])["result"]
        dialect = contract.wire["discovery"][1]["result"]
        require(info["runtime"] == dialect["runtime"], "Incompatible ping runtime")
        capabilities = info["protocol"]
        require(capabilities["version"] == dialect["protocol"]["version"], "Unsupported protocol version")
        self.version = capabilities["version"]
        self.operations = capabilities["operations"]
        require(all(op in self.operations for op in OPS), "Missing core operation in discovery")

    def allocate_id(self):
        result = self.next_id
        self.next_id += 1
        return result

    def request(self, op, params, advertised=True):
        if advertised:
            require(op in self.operations, "Cannot dispatch an unadvertised operation")
        request_id = self.allocate_id()
        self.wire.send({"id": request_id, "version": self.version, "op": op, "params": params})
        return request_id

    def receive(self, request_id):
        while True:
            response = self.wire.read()
            if response is None:
                raise EOFError("Connection lost after dispatch")
            if "patch" in response:
                self.patches.append(response["patch"])
            if response.get("id") == request_id:
                return response

    def result(self, op, params):
        request_id = self.request(op, params)
        response = self.receive(request_id)
        require(response.keys() == {"version", "id", "result"} and response["version"] == self.version,
                op + " did not return a versioned result")
        return response["result"]


def node_client(args, contract):
    effort, lead, launched = args.effort, args.lead, args.block
    lookup = dict(contract.example("operation.lookup")["request"]["params"], effort=effort)
    with Wire(socket.socket(socket.AF_UNIX)) as wire:
        wire.peer.connect(args.socket)
        client = Client(wire, contract)
        board = client.result("board", {"effort": effort})
        require(board["name"] == effort and board["orchestrator"] == lead, "Wrong initial Board identity")
        require(any(row["id"] == lead for row in board["blocks"]), "Board omitted the existing block")
        revision = board["revision"]
        require(revision["host"] == board["host"] and type(revision["sequence"]) is int, "Invalid Board revision")
        preflight = client.result("burst.check", {"effort": effort, "profile": "fixture", "repo": args.repo, "name": "Launch"})
        require(preflight["agent"] == "fixture" and preflight["kind"] == "opencode" and isinstance(preflight["skills"], list),
                "Unexpected launch preflight result")
        unsupported = next(example for example in contract.wire["rejectedRequests"]
                           if example["code"] == "unsupported_operation")
        request = unsupported["request"]
        rejected = client.receive(client.request(request["op"], request["params"], advertised=False))
        require(rejected["version"] == client.version and rejected["code"] == unsupported["code"],
                "Host did not report the unsupported operation")
        params = dict(contract.example("burst.create")["request"]["params"],
                      effort=effort, requestId=lookup["requestId"], profile="fixture", repo=args.repo, name="Launch")
        launch_id = client.request("burst.create", params)
        try:
            client.receive(launch_id)
        except EOFError:
            pass
        else:
            raise AssertionError("Launch reply reached the client")
        matching = [patch for patch in client.patches if patch.get("effort") == effort
                    and (patch.get("revision") or {}).get("epoch") == revision["epoch"]
                    and (patch.get("revision") or {}).get("host") == revision["host"]
                    and patch["revision"]["sequence"] > revision["sequence"]]
        require(matching, "Expected a later patch on the Board revision stream")

    with Wire(socket.socket(socket.AF_UNIX)) as wire:
        wire.peer.connect(args.socket)
        recovered = Client(wire, contract)
        receipt = recovered.result("operation.lookup", lookup)
        result = receipt["result"]
        require(receipt["operation"] == "burst.create" and result["requestId"] == lookup["requestId"]
                and result["effort"] == effort and result["phase"] == "started" and result["block"] == launched,
                "Recovered receipt changed the durable launch identity")
        updated = recovered.result("board", {"effort": effort})
        require(any(row["id"] == launched for row in updated["blocks"]), "Refreshed Board omitted the recovered block")
    print(json.dumps({"boardPatch": True, "lostReply": True, "receiptPhase": result["phase"], "unsupported": rejected["code"], "requestId": result["requestId"]}))


def serve(args, contract):
    expected = (
        ("board", "burst.check", "burst.create"),
        ("operation.lookup",),
    )
    counts = Counter()
    board = contract.stream["snapshots"][0]
    patch = next(event["message"] for event in contract.stream["events"] if event["outcome"] == "apply" and "message" in event)
    preflight = contract.example("burst.check")["reply"]["result"]
    launch = contract.example("burst.create")
    receipt = contract.example("operation.lookup")["reply"]["result"]
    durable_id = launch["request"]["params"]["requestId"]
    with socket.socket(socket.AF_UNIX) as listener:
        listener.settimeout(15)
        listener.bind(args.socket)
        listener.listen(2)
        print("ready", flush=True)
        for phase, operations in enumerate(expected):
            with Wire(listener.accept()[0]) as wire:
                wire.send(contract.greeting("down" if phase else "up"))
                next_op = iter(operations)
                while (request := wire.read()) is not None:
                    request_id, op = request["id"], request["op"]
                    counts[op] += 1
                    if op == "ping":
                        require(request.keys() == {"id", "op"}, "Expected unversioned discovery")
                        template = contract.wire["discovery"][1]["result"]
                        wire.send({"id": request_id, "result": {
                            **template, "protocol": {**template["protocol"], "operations": list(OPS)},
                        }})
                        continue
                    require(request["version"] == 1 and op == next(next_op, None), "Unexpected or replayed dispatch: " + op)
                    params = request["params"]
                    if op == "board":
                        require(params == {"effort": board["name"]}, "Incorrect Board parameters")
                        payload = {**board, "name": 5} if args.tamper else board
                    elif op == "burst.check":
                        require(params == contract.example(op)["request"]["params"], "Incorrect preflight parameters")
                        payload = preflight
                    elif op == "burst.create":
                        require(params == launch["request"]["params"], "Incorrect launch parameters")
                        # The mutation has been seen exactly once. Close before any reply can be returned.
                        break
                    else:
                        require(params == contract.example(op)["request"]["params"] and params["requestId"] == durable_id,
                                "Recovery used a different durable request")
                        payload = receipt
                    wire.send({"id": request_id, "version": 1, "result": payload})
                    if op == "board" and not args.tamper:
                        wire.send(patch)
                if args.tamper:
                    require(counts == {"ping": 1, "board": 1}, "The client continued beyond invalid Board data")
                    return
                require(next(next_op, None) is None, "The client omitted an operation")
    require(counts == {"ping": 2, **dict.fromkeys(OPS, 1)}, "Expected fresh discovery and a single launch dispatch")
    print(json.dumps({"substituteHost": True, "messages": counts}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--contract", type=Path, required=True)
    commands = parser.add_subparsers(dest="command", required=True)
    client = commands.add_parser("node-client")
    for option in ("socket", "effort", "lead", "block", "repo"):
        client.add_argument("--" + option, required=True)
    server = commands.add_parser("server")
    server.add_argument("--socket", required=True)
    server.add_argument("--tamper", action="store_true")
    args = parser.parse_args()
    (node_client if args.command == "node-client" else serve)(args, Contract(args.contract))


if __name__ == "__main__":
    main()
