import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { IMAGE_MAX } from "../../../../engine/node/src/adapters/transcriptImages.ts";
import { parseTranscript, readToolImage, transcriptParser } from "../../../../engine/node/src/adapters/harness/claudeTranscript.ts";
import { readTranscript, sliceOf } from "../../../../engine/node/src/adapters/transcript.ts";
import { recordedScreen, recordedTranscript } from "../../../../engine/node/src/adapters/transcriptHistory.ts";

const sample = readFileSync(new URL("./fixtures/claude-code.jsonl", import.meta.url), "utf8");

test("a Claude Code transcript becomes chat, tool calls paired with their results", () => {
  const msgs = parseTranscript(sample);
  assert.deepEqual(
    msgs.map((m) => [m.role, m.tool ? `${m.tool.name}→${m.tool.output}` : m.text.slice(0, 30)]),
    [
      ["user", "Read the sample file."],
      ["assistant", "Reading the sample."],
      ["tool", "Bash→Sample text"],
      ["tool", "Read→1\tconst a = 1;"],
      ["user", "/model"],
      ["raw", '{"type":"image","source":{"typ'],
      ["user", "Sample image?"],
      ["raw", '{"tool_use_id":"toolu_missing"'],
      ["raw", '{"type":"user","message":{"rol'],
    ],
  );
  const bash = msgs[2]!;
  assert.equal(bash.at, "2000-01-01T12:00:02.000Z");
  assert.deepEqual(JSON.parse(bash.tool!.input), { command: "cat sample.txt" });
  assert.equal(new Set(msgs.map((m) => m.id)).size, msgs.length, "ids are unique");
});

test("a message sent mid-turn (a queued_command attachment) is a user message; task notifications are not", () => {
  const line = (attachment: object) => JSON.stringify({ type: "attachment", uuid: "q", timestamp: "t", attachment });
  const msgs = parseTranscript(
    [
      line({ type: "queued_command", prompt: "also check dark mode", commandMode: "prompt", humanTurn: true }),
      line({ type: "queued_command", prompt: [{ type: "text", text: "from a list" }], commandMode: "prompt" }),
      line({ type: "queued_command", prompt: "<task-notification>done</task-notification>", commandMode: "task-notification" }),
      line({ type: "queued_command", prompt: "", humanTurn: true }),
      line({ type: "something_new", prompt: "x", humanTurn: true }),
    ].join("\n"),
  );
  assert.deepEqual(
    msgs.map((m) => [m.role, m.text, m.at]),
    [
      ["user", "also check dark mode", "t"],
      ["user", "from a list", "t"],
    ],
  );
});

test("a slash command the human sent reads as typed", () => {
  const user = (content: string) => JSON.stringify({ type: "user", uuid: "c", message: { role: "user", content } });
  const msgs = parseTranscript(
    [
      user("<command-message>re:effort-status</command-message>\n<command-name>/re:effort-status</command-name>"),
      user("<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the PR</command-args>"),
      user("plain <b>text</b>"),
    ].join("\n"),
  );
  assert.deepEqual(msgs.map((m) => m.text), ["/re:effort-status", "/compact keep the PR", "plain <b>text</b>"]);
});

test("never throws on junk", () => {
  for (const junk of ["", "\n\n", "null", "42", '"str"', "[1,2]", '{"type":"assistant","message":null}', '{"type":"user"}'])
    assert.doesNotThrow(() => parseTranscript(junk));
  assert.deepEqual(parseTranscript('{"type":"assistant","message":{"content":[null]}}').map((m) => m.role), ["raw"]);
});

test("an image a tool read (an uploaded screenshot) shows as [image], not its base64", () => {
  const jsonl = [
    { type: "assistant", uuid: "a", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/x.png" } }] } },
    { type: "user", uuid: "u", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source: { type: "base64", data: "iVBORw0KGgo" } }] }] } },
  ].map((l) => JSON.stringify(l)).join("\n");
  assert.equal(parseTranscript(jsonl)[0]!.tool!.output, "[image]");
});

test("a local command (/context) reads as typed, its output as a command output block without tags or colors", () => {
  const sys = (content: string) => JSON.stringify({ type: "system", subtype: "local_command", uuid: content.slice(0, 20), content });
  const msgs = parseTranscript(
    [
      JSON.stringify({ type: "user", uuid: "cv", isMeta: true, message: { role: "user", content: "<local-command-caveat>Caveat</local-command-caveat>" } }),
      sys("<command-name>/context</command-name>\n            <command-message>context</command-message>\n            <command-args></command-args>"),
      sys("<local-command-stdout> \u001b[1mContext usage\u001b[22m\n\u001b[38;2;153;153;153m19.4k/400k tokens\u001b[39m\n</local-command-stdout>"),
      JSON.stringify({ type: "user", uuid: "o", message: { role: "user", content: "<local-command-stdout>Compacted</local-command-stdout>" } }),
      sys("<local-command-stderr>no such skill</local-command-stderr>"),
    ].join("\n"),
  );
  assert.deepEqual(
    msgs.map((m) => [m.role, m.text]),
    [
      ["user", "/context"],
      ["output", " Context usage\n19.4k/400k tokens"],
      ["output", "Compacted"],
      ["output", "no such skill"],
    ],
  );
});

test("thinking summaries show as narration; empty and redacted ones do not", () => {
  const line = (content: unknown[]) => JSON.stringify({ type: "assistant", uuid: "u", timestamp: "2026-12-07T00:00:00Z", message: { content } });
  const out = parseTranscript(
    [
      line([{ type: "thinking", thinking: "Still measuring: a first board run took 2.0 s.", signature: "x" }, { type: "tool_use", id: "t", name: "Bash", input: {} }]),
      line([{ type: "thinking", thinking: "", signature: "x" }, { type: "redacted_thinking", data: "x" }]),
    ].join("\n"),
  );
  assert.deepEqual(out.map((m) => [m.role, m.text]), [["thinking", "Still measuring: a first board run took 2.0 s."], ["tool", "Bash"]]);
});

test("a tool result is its call's output and the time its run ended; nothing is read out of the output", () => {
  const ln = (type: string, content: unknown[], uuid: string, t = "00") =>
    JSON.stringify({ type, uuid, timestamp: `2026-12-07T00:00:${t}Z`, message: { content } });
  const act = '@rex-effort {"action":"send","effort":"e","block":"block:1","name":"a","text":"go"}'; // an old CLI's line
  const out = parseTranscript(
    [
      ln("assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "rex-effort send a go" } }], "a1"),
      ln("assistant", [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "ls" } }], "a2"),
      ln("user", [{ type: "tool_result", tool_use_id: "t2", content: "x.py" }], "u2", "02"), // results may come in any order
      ln("user", [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: `sent to a\n${act}` }] }], "u1", "05"),
    ].join("\n"),
  );
  assert.equal(out[0]!.tool!.actions, undefined);
  assert.equal(out[0]!.tool!.output, `sent to a\n${act}`); // the raw output stays
  assert.equal(out[0]!.tool!.done, "2026-12-07T00:00:05Z");
  assert.deepEqual(out[1]!.tool, { name: "Bash", input: '{\n  "command": "ls"\n}', output: "x.py", done: "2026-12-07T00:00:02Z" });
});

test("fed in pieces of whole lines, the parser reads as one whole parse does and names the calls a result changed", () => {
  const lines = sample.split("\n").filter(Boolean).map((l) => `${l}\n`);
  const p = transcriptParser();
  const changed: number[] = [];
  for (const l of lines) changed.push(...p.feed(l));
  assert.deepEqual(p.out, parseTranscript(sample));
  assert.deepEqual(changed, [2, 3], "the Bash and Read calls got their results");
});

test("the reader reads only what was appended, sends only new and changed messages, and starts over on a new file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "transcript-"));
  const path = join(dir, "t.jsonl");
  const user = (uuid: string, text: string) => `${JSON.stringify({ type: "user", uuid, message: { role: "user", content: text } })}\n`;
  const call = (uuid: string, id: string) =>
    `${JSON.stringify({ type: "assistant", uuid, message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] } })}\n`;
  const result = (uuid: string, id: string) =>
    `${JSON.stringify({ type: "user", uuid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "out" }] } })}\n`;
  writeFileSync(path, user("u1", "one") + call("a1", "t1") + user("u2", "two"));

  let log = await readTranscript(path, transcriptParser);
  const tail = sliceOf(log, { limit: 2 });
  assert.deepEqual([tail.start, tail.total, tail.messages.map((m) => m.id)], [1, 3, ["a1:0", "u2"]]);
  assert.deepEqual(sliceOf(log, { log: tail.log, before: 1 }).messages.map((m) => m.id), ["u1"], "earlier");
  const first = log.parser.out[0];

  // An append and half a line: only the whole line is read; the call's result comes as a changed message.
  appendFileSync(path, result("r1", "t1") + user("u3", "three") + '{"type":"user","uuid":"u4"');
  log = await readTranscript(path, transcriptParser);
  assert.equal(log.parser.out[0], first, "earlier messages are not parsed again");
  const delta = sliceOf(log, { log: tail.log, rev: tail.rev });
  assert.deepEqual([delta.start, delta.messages.map((m) => m.id)], [3, ["u3"]]);
  assert.deepEqual(delta.changed.map(([i, m]) => [i, m.tool?.output]), [[1, "out"]]);
  assert.deepEqual(sliceOf(log, { log: tail.log, rev: delta.rev }).messages, [], "nothing new since");

  appendFileSync(path, ',"message":{"role":"user","content":"four"}}\n');
  log = await readTranscript(path, transcriptParser);
  assert.deepEqual(sliceOf(log, { log: tail.log, rev: delta.rev }).messages.map((m) => m.text), ["four"], "the line, once whole");

  // Replaced under its path (another inode): a new read from the top, the tail again.
  writeFileSync(join(dir, "new.jsonl"), user("n1", "fresh"));
  renameSync(join(dir, "new.jsonl"), path);
  log = await readTranscript(path, transcriptParser);
  const again = sliceOf(log, { log: tail.log, rev: delta.rev });
  assert.notEqual(again.log, tail.log);
  assert.deepEqual([again.start, again.messages.map((m) => m.text)], [0, ["fresh"]]);
});

test("parser retention is limited by source bytes even below the entry limit", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "transcript-budget-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = Array.from({ length: 4 }, (_, i) => join(root, i + ".jsonl"));
  const bytes = Buffer.alloc(9 * 1024 * 1024, 32);
  bytes[bytes.length - 1] = 10;
  const parse = () => ({ out: [], feed: () => [] });
  for (const path of paths) writeFileSync(path, bytes);
  const first = await readTranscript(paths[0]!, parse);
  for (const path of paths.slice(1)) await readTranscript(path, parse);
  assert.notEqual((await readTranscript(paths[0]!, parse)).id, first.id);
});

test("the most recent multi-file chat has extra room with a hard entry limit", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "transcript-group-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = Array.from({ length: 33 }, (_, i) => join(root, i + ".jsonl"));
  const parse = () => ({ out: [], feed: () => [] });
  const read = (path: string) => readTranscript(path, parse, path, root);
  const first = await read(paths[0]!);
  const second = await read(paths[1]!);
  for (const path of paths.slice(2, 10)) await read(path);
  assert.equal((await read(paths[0]!)).id, first.id, "keep more than eight files for one chat");
  for (const path of paths.slice(10)) await read(path);
  assert.notEqual((await read(paths[1]!)).id, second.id, "the group cannot keep more than 32 entries");
});

test("a block's transcript, from the effort state its SessionStart hook wrote, live or archived", async () => {
  const dir = mkdtempSync(join(tmpdir(), "state-"));
  mkdirSync(join(dir, "A"));
  mkdirSync(join(dir, "B"));
  mkdirSync(join(dir, "empty"));
  writeFileSync(join(dir, "A/state.json"), JSON.stringify({ transcripts: { "block:1": { session_id: "s", transcript_path: "/t/1.jsonl" } } }));
  writeFileSync(join(dir, "B/state.json"), JSON.stringify({ transcripts: {}, archived: { "block:2": { transcript: "/t/2.jsonl", screen: "/s/2.txt" } } }));
  assert.equal(await recordedTranscript(dir, "block:1"), "/t/1.jsonl");
  assert.equal(await recordedTranscript(dir, "block:2"), "/t/2.jsonl");
  assert.equal(await recordedTranscript(dir, "block:3"), null);
  assert.equal(await recordedTranscript(join(dir, "missing"), "block:1"), null);
  assert.equal(await recordedScreen(dir, "block:2"), "/s/2.txt"); // a closed block's saved scrollback
  assert.equal(await recordedScreen(dir, "block:1"), null); // a live one has none: its screen is asked of Rex
});

test("an image a tool result carries is a reference on the call; toolImage reads its bytes out of the file by tool id", async () => {
  const png = "iVBORw0KGgo=";
  const img = (media: string, data = png) => ({ type: "image", source: { type: "base64", media_type: media, data } });
  const ln = (type: string, content: unknown[], uuid: string) => JSON.stringify({ type, uuid, message: { content } });
  const jsonl = [
    ln("assistant", [{ type: "tool_use", id: "toolu_a", name: "Read", input: { file_path: "/x/shot.png" } }], "a1"),
    ln("user", [{ type: "tool_result", tool_use_id: "toolu_a", content: [img("image/png")] }], "u1"),
    ln("assistant", [{ type: "tool_use", id: "toolu_b", name: "mcp__x__screenshot", input: {} }], "a2"),
    ln("user", [{ type: "tool_result", tool_use_id: "toolu_b", content: [{ type: "text", text: "shot" }, img("image/svg+xml")] }], "u2"),
  ].join("\n");
  const out = parseTranscript(jsonl);
  assert.deepEqual(out[0]!.tool!.images, [{ tool: "toolu_a", index: 0, media: "image/png", bytes: 9 }]);
  assert.equal(out[0]!.tool!.output, "[image]"); // no base64 in the chat
  assert.equal(out[1]!.tool!.images, undefined); // svg is not served: no reference
  assert.ok(!JSON.stringify(out).includes(png));

  const path = join(mkdtempSync(join(tmpdir(), "img-")), "t.jsonl");
  writeFileSync(path, jsonl.replaceAll('"tool_use_id":', '"tool_use_id": ') + "\n");
  assert.equal(await readToolImage(path, "toolu_a", 0), `data:image/png;base64,${png}`);
  for (const [tool, index, why] of [
    ["toolu_b", 1, /not an image/], // svg
    ["toolu_b", 0, /not an image/], // text
    ["toolu_zz", 0, /no such tool result/],
    ['toolu_a","x', 0, /bad tool id/],
    ["toolu_a", -1, /bad image index/],
    ["toolu_a", 1.5, /bad image index/],
  ] as const)
    await assert.rejects(readToolImage(path, tool, index), why, `${tool} ${index}`);
  writeFileSync(path, `${ln("user", [{ type: "tool_result", tool_use_id: "toolu_big", content: [img("image/png", "A".repeat(IMAGE_MAX * 2))] }], "u")}\n`);
  await assert.rejects(readToolImage(path, "toolu_big", 0), /too large/);
});
