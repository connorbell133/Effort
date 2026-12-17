#!/usr/bin/env python3
# A proof worker: writes a synthetic Claude Code transcript whose replies hold fenced code blocks,
# binds it to this Rex block through the stage engine's SessionStart hook, then idles. Nothing in
# the transcript is run, and no real session is read.
#   worker.py STAGE NAME
import json, os, subprocess, sys, time

stage, name = sys.argv[1], sys.argv[2]
env = dict(line.split("=", 1) for line in subprocess.run(
    ["bash", "-c", f'source "{stage}/env.sh" && env'], capture_output=True, text=True, check=True).stdout.splitlines() if "=" in line)
env["REX_BLOCK"] = os.environ["REX_BLOCK"]
REPLIES = {
    "A": [
        "Check the build before you push.",
        "Run this from `rune/`:\n\n```sh\ncargo test --locked code_block && bash scripts/headless-smoke.sh --a-long-synthetic-flag-that-wraps-past-the-lane\n```\n\nThen the long line:\n\n```rust\nfn main() { println!(\"a synthetic line long enough to scroll sideways once wrapping is off, well past the frame\"); }\n```\n\nBoth are examples only.",
    ],
    "B": [
        "What does the tree look like?",
        "An unnamed fence is plain text:\n\n```\nrune/\n  src/\n    code_block/\n      mod.rs\n      view.rs\n```",
    ],
}[name]
path = os.path.join(stage, f"transcript-{name}.jsonl")
session = f"00000000-0000-4000-8000-00000000000{ord(name) - 64}"
with open(path, "w") as f:
    for i, text in enumerate(REPLIES):
        role = "user" if i % 2 == 0 else "assistant"
        content = text if role == "user" else [{"type": "text", "text": text}]
        f.write(json.dumps({"type": role, "uuid": f"{name}-{i}", "sessionId": session, "cwd": stage,
                            "timestamp": f"2026-01-01T00:00:0{i}.000Z", "message": {"role": role, "content": content}}) + "\n")
hook = json.dumps({"session_id": session, "transcript_path": path, "cwd": stage, "hook_event_name": "SessionStart"})
subprocess.run([env["REX_EFFORT_ENGINE_EXECUTABLE"], "transcript", "--effort", env["CODE_EFFORT"]],
               input=hook, text=True, env=env, check=False)
print(f"Worker {name} ready.", flush=True)
time.sleep(7200)
