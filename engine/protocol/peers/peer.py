"""Fixture-only v1 JSONL client and substitute host. Python standard library only."""
import argparse
import json
import re
import socket
import socketserver
import threading
from pathlib import Path
from uuid import uuid4


OPS = (
    "portfolio", "board", "caller.resolve", "archived", "terminal.history", "terminal.capture",
    "burst.check", "burst.create", "operation.lookup", "checkout.touched",
)
HOOK_SESSION = "fixture-thread"


def require(condition, message):
    if not condition:
        raise AssertionError(message)


class Contract:
    def __init__(self, directory):
        self.directory = directory
        self.operations = self.read("operations-v1.json")
        self.wire = self.read("wire-v1.fixtures.json")
        self.stream = self.read("board-stream-v1.fixtures.json")
        self.documents = {}

    def read(self, name):
        return json.loads((self.directory / name).read_text(encoding="utf-8"))

    def example(self, op):
        return self.read(self.operations[op]["fixtures"])["accepted"][0]

    def greeting(self, state):
        return next(message for message in self.stream["linkAndRex"] if message.get("link") == state)

    def accepts(self, op, params):
        return self.matches({"$ref": self.operations[op]["params"]}, params)

    def matches(self, schema, value, document=None):
        # The selected parameter schemas use this Draft 2020-12 subset.
        # Fail on new keywords until the independent validator knows their meaning.
        supported = {
            "$ref", "type", "pattern", "properties", "required", "additionalProperties",
            "items", "maxItems", "minimum", "maximum", "x-effort-maxUtf16CodeUnits",
        }
        require(schema.keys() <= supported, "Unsupported parameter schema keywords: " + str(schema.keys() - supported))
        if "$ref" in schema:
            filename, pointer = schema["$ref"].split("#/")
            document = filename or document
            if document not in self.documents:
                self.documents[document] = self.read(document)
            target = self.documents[document]
            for part in pointer.split("/"):
                target = target[part.replace("~1", "/").replace("~0", "~")]
            if not self.matches(target, value, document):
                return False
        types = {"object": dict, "array": list, "string": str, "integer": int, "boolean": bool, "null": type(None)}
        allowed = schema.get("type")
        if isinstance(allowed, str):
            allowed = [allowed]
        if allowed and type(value) not in [types[kind] for kind in allowed]:
            return False
        if isinstance(value, dict):
            properties = schema.get("properties", {})
            return (value.keys() >= set(schema.get("required", ()))
                    and (schema.get("additionalProperties") is not False or value.keys() <= properties.keys())
                    and all(self.matches(properties[key], item, document) for key, item in value.items() if key in properties))
        if isinstance(value, list):
            return len(value) <= schema.get("maxItems", len(value)) and all(
                self.matches(schema.get("items", {}), item, document) for item in value)
        if isinstance(value, str):
            units = len(value.encode("utf-16-le", errors="surrogatepass")) // 2
            return (units <= schema.get("x-effort-maxUtf16CodeUnits", units)
                    and ("pattern" not in schema or re.search(schema["pattern"], value) is not None))
        if type(value) is int:
            return schema.get("minimum", value) <= value <= schema.get("maximum", value)
        return True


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
        self.events = []
        self.links = []
        while True:
            greeting = wire.read()
            require(greeting is not None, "Host closed before link discovery")
            if "link" in greeting:
                require(greeting == contract.greeting(greeting["link"]), "Incompatible link greeting")
                self.links.append(greeting["link"])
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

    def request(self, op, params):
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
            if "event" in response:
                self.events.append(response["event"])
            if "link" in response:
                self.links.append(response["link"])
            if response.get("id") == request_id:
                return response

    def result(self, op, params):
        request_id = self.request(op, params)
        response = self.receive(request_id)
        require(response.keys() == {"version", "id", "result"} and response["version"] == self.version,
                op + " did not return a versioned result: " + str(response))
        return response["result"]

    def rejection(self, request, code):
        request_id = self.allocate_id()
        self.wire.send(dict(request, id=request_id))
        response = self.receive(request_id)
        require(response.keys() == {"version", "id", "error", "code"} and response["version"] == self.version
                and response["code"] == code and isinstance(response["error"], str),
                "Wrong refusal for " + request["op"] + ": " + str(response))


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
        portfolio = client.result("portfolio", {})
        require(any(row["name"] == effort and row["host"] == board["host"] for row in portfolio),
                "Portfolio omitted the scoped Board")
        require(client.result("caller.resolve", {"effort": effort, "block": lead}) == {"effort": effort, "block": lead},
                "Fresh caller resolution did not find the live block")
        archived_id = contract.example("archived")["reply"]["result"][0]["id"]
        archive = client.result("archived", {"effort": effort})
        require(any(row["id"] == archived_id for row in archive), "Archive omitted the saved block")
        history = client.result("terminal.history", {"effort": effort, "block": lead, "query": {"limit": 20}})
        require(isinstance(history["log"], str) and isinstance(history["messages"], list), "Wrong live history shape")
        capture = client.result("terminal.capture", {"effort": effort, "block": archived_id, "lines": 60})
        require(capture == {"block": archived_id, "text": "Fixture output"}, "Wrong saved screen")
        touch = dict(contract.example("checkout.touched")["request"]["params"],
                     block=lead, files=[args.repo + "/outside-guard"])
        require(client.result("checkout.touched", touch) == {"status": "use-local"},
                "Unregistered checkout did not safely refuse host handling")
        preflight = client.result("burst.check", {"effort": effort, "profile": "fixture", "repo": args.repo, "name": "Launch"})
        require(preflight["agent"] == "fixture" and preflight["kind"] == "opencode" and isinstance(preflight["skills"], list),
                "Unexpected launch preflight result")
        for code in ("unsupported_operation", "unsupported_version", "invalid_request"):
            example = next(example for example in contract.wire["rejectedRequests"] if example["code"] == code
                           and (code != "invalid_request" or example["request"]["op"] == "board" and example["request"]["id"] > 0))
            client.rejection(example["request"], code)
        client.rejection({"version": 1, "op": "terminal.capture",
                          "params": {"effort": effort, "block": "block:wrong-scope", "lines": 60}}, "operation_failed")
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
        require(any(event.get("block") == launched and event.get("session") == args.session for event in client.events),
                "Missing scoped Rex event for the launched block")

    with Wire(socket.socket(socket.AF_UNIX)) as wire:
        wire.peer.connect(args.socket)
        recovered = Client(wire, contract)
        receipt = recovered.result("operation.lookup", lookup)
        result = receipt["result"]
        require(receipt["operation"] == "burst.create" and result["requestId"] == lookup["requestId"]
                and result["effort"] == effort and result["phase"] == "started" and result["block"] == launched,
                "Recovered receipt changed the durable launch identity")
        require(recovered.result("operation.lookup", dict(lookup, effort="Other")) is None,
                "Receipt lookup disclosed another effort's receipt")
        updated = recovered.result("board", {"effort": effort})
        require(any(row["id"] == launched for row in updated["blocks"]), "Refreshed Board omitted the recovered block")
    print(json.dumps({
        "boardPatch": True, "rexEvent": True, "lostReply": True, "receiptPhase": result["phase"],
        "capabilities": client.operations, "selectedCapabilities": list(OPS),
        "refusals": ["unsupported_operation", "unsupported_version", "invalid_request", "operation_failed"],
        "requestId": result["requestId"],
    }))


class Refusal(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class FixtureHost:
    def __init__(self, args, contract):
        self.contract = contract
        self.args = args
        self.lock = threading.Lock()
        self.clients = set()
        steps = contract.stream["events"]
        seed = next(step["snapshot"] for step in steps if step.get("snapshot", {}).get("blocks"))
        self.board = dict(seed, revision=dict(seed["revision"], epoch=str(uuid4())))
        change = next(step["message"] for step in steps if step["outcome"] == "apply"
                      and step.get("message", {}).get("patch", {}).get("block") == self.board["orchestrator"])
        patch = change["patch"]
        self.change = dict(change, patch=dict(patch, revision=dict(patch["revision"], epoch=self.board["revision"]["epoch"])))
        self.summary = dict(contract.example("portfolio")["reply"]["result"][0],
                            name=self.board["name"], session=self.board["session"],
                            orchestrator=self.board["orchestrator"])
        self.archived = contract.example("archived")["reply"]["result"]
        self.session = contract.example("caller.resolve")["request"]["params"]["session"]
        event = next(frame for frame in contract.stream["linkAndRex"] if "event" in frame)
        self.event = dict(event, event=dict(event["event"], session=self.session, block=self.board["orchestrator"]))
        self.link = "down" if args.start_down else "up"
        self.journal = json.loads(args.state.read_text(encoding="utf-8")) if args.state.exists() else {}
        self.published = args.start_down or bool(self.journal)
        if self.published:
            self.add_launched_block()

    def add_launched_block(self):
        for saved in self.journal.values():
            result = saved["receipt"]["result"]
            row = dict(self.board["blocks"][0], id=result["block"], name=result["name"], role="agent")
            self.board = dict(self.board, blocks=[*self.board["blocks"], row])

    def broadcast(self, frame):
        for wire in list(self.clients):
            try:
                wire.send(frame)
            except OSError:
                self.clients.discard(wire)

    def watermark(self):
        return {"version": 1, "patch": {"summary": self.summary, "boardRevision": self.board["revision"]}}

    def publish(self):
        if self.published or self.args.tamper:
            return
        self.published = True
        patch = self.change["patch"]
        self.board = dict(self.board, revision=patch["revision"], blocks=[
            dict(row, **patch["fields"]) if row["id"] == patch["block"] else row for row in self.board["blocks"]
        ])
        for frame in (self.change, self.watermark(), self.event):
            self.broadcast(frame)

    def note(self, request, disposition):
        if self.args.audit:
            with self.args.audit.open("a", encoding="utf-8") as audit:
                audit.write(json.dumps({"request": request, "disposition": disposition}) + "\n")

    def dispatch(self, op, params):
        effort = self.board["name"]
        if op == "operation.lookup":
            saved = self.journal.get(params["requestId"])
            return saved["receipt"] if saved and params["effort"] == effort else None
        if op == "portfolio":
            return [self.summary]
        if op == "caller.resolve":
            if not params:
                raise Refusal("operation_failed", "Select an effort or a Rex caller.")
            if params.get("effort", effort) != effort or params.get("session", self.session) != self.session:
                return None
            block = params.get("block")
            if block is None:
                return {"effort": effort}
            return {"effort": effort, "block": block} if any(row["id"] == block for row in self.board["blocks"]) else None
        if op == "checkout.touched":
            root = Path(self.board["blocks"][0]["cwd"])
            block = params.get("block")
            paths = [Path(path) for path in params["files"]]
            if (not params["check"] or params["failed"] or block != self.board["orchestrator"] or not paths
                    or params.get("session", HOOK_SESSION) != HOOK_SESSION
                    or any(path.parent != root / "src" or ".." in path.parts for path in paths)):
                raise Refusal("operation_failed", "Fixture checkout policy refused this edit.")
            allowed = self.contract.example(op)["reply"]["result"]
            if root / "src" / "denied" in paths:
                return dict(allowed, output=json.dumps({"hookSpecificOutput": {
                    "hookEventName": "PreToolUse", "permissionDecision": "deny",
                    "permissionDecisionReason": "Fixture checkout policy denied this edit.",
                }}))
            if self.args.ambiguous_touch:
                return {"status": "unknown"}
            return allowed
        if params["effort"] != effort:
            raise Refusal("operation_failed", "This effort is not available on the fixture host.")
        if op == "board":
            return dict(self.board, name=5) if self.args.tamper else self.board
        if op == "archived":
            return self.archived
        if op in ("terminal.history", "terminal.capture"):
            block = params["block"]
            if not any(row["id"] == block for row in self.board["blocks"] + self.archived):
                raise Refusal("operation_failed", "This block does not belong to the selected effort.")
            result = self.contract.example(op)["reply"]["result"]
            return (dict(result, block=block, text=result["text"] + " (" + block + ")") if op == "terminal.capture"
                    else dict(result, log=result["log"] + "/" + block))
        if op == "burst.check":
            return self.contract.example(op)["reply"]["result"]
        require(op == "burst.create", "Unexpected supported operation " + op)
        request_id = params["requestId"]
        saved = self.journal.get(request_id)
        if saved:
            if saved["params"] != params:
                raise Refusal("invalid_request", "This request ID identifies different burst inputs.")
            return saved["receipt"]["result"]
        if self.journal or params.get("after"):
            raise Refusal("operation_failed", "The fixture host supports one immediate burst.")
        result = dict(self.contract.example(op)["reply"]["result"], effort=effort, requestId=request_id)
        receipt = dict(self.contract.example("operation.lookup")["reply"]["result"], result=result)
        receipt.pop("evidence", None)
        self.journal[request_id] = {"params": params, "receipt": receipt}
        staged = self.args.state.with_suffix(".next")
        staged.write_text(json.dumps(self.journal), encoding="utf-8")
        staged.replace(self.args.state)
        self.publish()
        self.add_launched_block()
        previous = self.board["revision"]
        revision = dict(previous, sequence=previous["sequence"] + 1)
        self.board = dict(self.board, revision=revision)
        self.broadcast({"version": 1, "patch": {"effort": effort, "home": self.board, "revision": revision}})
        return result

    def respond(self, wire, request):
        request_id, op = request.get("id"), request.get("op")
        valid_id = type(request_id) is int and 0 < request_id <= 2**53 - 1
        if valid_id and op == "ping" and request.keys() == {"id", "op"}:
            template = self.contract.wire["discovery"][1]["result"]
            wire.send({"id": request_id, "result": {
                **template, "implementation": "effort-python-peer",
                "protocol": {"version": template["protocol"]["version"], "operations": list(OPS)},
            }})
            self.note(request, "discovery")
            return True
        envelope = {"id": request_id if valid_id else None, "version": 1}
        try:
            if request.get("version") != 1 or type(request.get("version")) is not int:
                raise Refusal("unsupported_version", "Unsupported engine protocol version.")
            if (not valid_id or not isinstance(op, str) or not isinstance(request.get("params"), dict)
                    or request.keys() - {"id", "version", "op", "params", "traceparent"}):
                raise Refusal("invalid_request", "Expected an engine request ID, operation and parameter object.")
            if op not in OPS:
                raise Refusal("unsupported_operation", "This operation is not advertised by the fixture host.")
            params = request["params"]
            if not self.contract.accepts(op, params):
                raise Refusal("invalid_request", "Invalid engine operation parameters.")
            if self.link == "down" and self.contract.operations[op]["needsRex"]:
                raise Refusal("operation_failed", "Rex is not currently linked.")
            new_burst = op == "burst.create" and not self.journal
            result = self.dispatch(op, params)
        except Refusal as refusal:
            self.note(request, refusal.code)
            wire.send(dict(envelope, code=refusal.code, error=str(refusal)))
            return True
        if new_burst:
            self.note(request, "committed_without_reply")
            return False
        self.note(request, "result")
        wire.send(dict(envelope, result=result))
        if op == "board":
            self.publish()
        elif op == "operation.lookup" and result and self.link == "down":
            self.link = "up"
            for frame in (self.contract.greeting("up"), self.watermark(), self.event):
                self.broadcast(frame)
        return True


def serve(args, contract):
    host = FixtureHost(args, contract)

    class Connection(socketserver.BaseRequestHandler):
        def handle(self):
            with Wire(self.request) as wire:
                wire.peer.settimeout(None)
                with host.lock:
                    host.clients.add(wire)
                    wire.send(contract.greeting(host.link))
                try:
                    while (request := wire.read()) is not None:
                        with host.lock:
                            if not host.respond(wire, request):
                                break
                except (ConnectionError, ValueError):
                    # Close on invalid framing and peer disconnects. Never dispatch a partial frame.
                    pass
                finally:
                    with host.lock:
                        host.clients.discard(wire)

    with socketserver.ThreadingUnixStreamServer(args.socket, Connection) as listener:
        listener.daemon_threads = True
        print("ready", flush=True)
        listener.serve_forever()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--contract", type=Path, required=True)
    commands = parser.add_subparsers(dest="command", required=True)
    client = commands.add_parser("node-client")
    for option in ("socket", "effort", "lead", "block", "repo", "session"):
        client.add_argument("--" + option, required=True)
    server = commands.add_parser("server")
    server.add_argument("--socket", required=True)
    server.add_argument("--state", type=Path, required=True)
    server.add_argument("--audit", type=Path)
    server.add_argument("--start-down", action="store_true")
    server.add_argument("--ambiguous-touch", action="store_true")
    server.add_argument("--tamper", action="store_true")
    args = parser.parse_args()
    (node_client if args.command == "node-client" else serve)(args, Contract(args.contract))


if __name__ == "__main__":
    main()
