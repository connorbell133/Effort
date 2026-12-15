import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  ENGINE_PROTOCOL_VERSION, engineOperationNeedsRex, legacyOperations, operations, recoveryClassFor, rejections,
} from "../dist/index.js";
import {
  wireVersion, wireOperations, wireLegacyOperations, wireRejections, wireOperationMetadata,
} from "../dist/contract.generated.js";
import { generateContract } from "../scripts/contract-generate.mjs";
import { openContract } from "../scripts/contract-schema.mjs";

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const protocolDir = path("../../../engine/protocol/");
const contract = openContract(protocolDir);
const dist = path("../dist/");

test("the generated contract is current and SDK metadata matches every operation", () => {
  assert.ok(readFileSync(path("../src/contract.generated.ts"), "utf8") === generateContract(protocolDir),
    "Regenerate the SDK contract with node packages/client-ts/scripts/contract-generate.mjs");
  assert.equal(ENGINE_PROTOCOL_VERSION, wireVersion);
  assert.deepEqual(operations, [...wireOperations]);
  assert.deepEqual(legacyOperations, [...wireLegacyOperations]);
  assert.deepEqual(rejections, [...wireRejections]);
  assert.deepEqual(wireOperationMetadata, contract.manifest);
  for (const op of operations) {
    const metadata = wireOperationMetadata[op];
    assert.equal(engineOperationNeedsRex(op), metadata.needsRex, op);
    assert.equal(recoveryClassFor(op), metadata.recovery, op);
  }
});

function typeProof(declarations) {
  const sdk = JSON.stringify(join(declarations, "index.js"));
  const wire = JSON.stringify(join(declarations, "contract.generated.js"));
  const { pushes } = contract.read("wire-v1.fixtures.json");
  const { events, linkAndRex } = contract.read("board-stream-v1.fixtures.json");
  const pushesProof = [...pushes, ...linkAndRex, ...events.flatMap(step => step.message ? [step.message] : [])]
    .map(frame => `(${JSON.stringify(frame)} satisfies WirePush);`);
  const checks = Object.entries(wireOperationMetadata).flatMap(([op, metadata]) => {
    const key = JSON.stringify(op);
    const { accepted } = contract.read(metadata.fixtures);
    return [
      `true satisfies Match<"SDK params ${op}", EngineParams<${key}>, WireParams<${key}>>;`,
      `true satisfies Match<"SDK result ${op}", EngineResult<${key}>, CompatibleResult<${key}>>;`,
      ...accepted.flatMap(({ request, reply }) => [
        `(${JSON.stringify(request)} satisfies WireRequest<${key}>);`,
        `(${JSON.stringify(reply)} satisfies WireReply<${key}>);`,
      ]),
    ];
  });
  return `
    import type { EngineParams, EngineResult, Patch, RexEvent, WireObject } from ${sdk};
    import type { WireOperation, WireParams, WireResult, WireRequest, WireReply, WireRexEvent, WireBoardPatch, WirePush } from ${wire};

    // Map named members recursively. Index signatures on open objects express
    // future extensions, while a pure dictionary's value type is part of its shape.
    type Named<T> = { [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K] };
    type Shape<T> =
      0 extends (1 & T) ? { untyped: true } :
      T extends unknown[] ? number extends T["length"] ? [Shape<T[number]>] : { [K in keyof T]: Shape<T[K]> } :
      T extends object ? {
        properties: { [K in keyof Named<T>]: Shape<T[K]> };
        index: keyof Named<T> extends never ? string extends keyof T ? T[string] : never : never;
      } : T;
    type Match<Label, A, B> = [Shape<A>] extends [Shape<B>] ? [Shape<B>] extends [Shape<A>] ? true : Label : Label;

    // Legacy callers consume history as indexed message replacements. The wire
    // schema accepts arrays, while the SDK projection carries the tuple shape.
    type HistoryView = Omit<WireResult<"terminal.history">, "changed"> & { changed: [number, WireObject][] };
    // Older owners can omit warnings. The live host's switch result handed to the
    // desktop has a warnings list. Keep that existing view refinement explicit.
    type SwitchView = Required<Pick<WireResult<"switch.harness">, "warnings">> & Omit<WireResult<"switch.harness">, "warnings">;
    type CompatibleResult<K extends WireOperation> =
      K extends "terminal.history" ? HistoryView :
      K extends "switch.harness" ? SwitchView :
      WireResult<K>;

    ${checks.join("\n")}
    ${pushesProof.join("\n")}
    true satisfies Match<"SDK Board patch", Patch, WireBoardPatch["patch"]>;
    true satisfies Match<"SDK Rex event", RexEvent, WireRexEvent["event"]>;

    // @ts-expect-error The owner rejects waiting for checks inside this request.
    ({ effort: "Fixture", wait: true } satisfies EngineParams<"pr.checks">);
  `;
}

function compile(cwd, source) {
  const file = join(cwd, "consumer.mts");
  writeFileSync(file, source);
  return spawnSync(path("../node_modules/.bin/tsc"), [
    "--noEmit", "--strict", "--pretty", "false", "--target", "ES2022", "--module", "NodeNext", file,
  ], { cwd, encoding: "utf8" });
}

test("the SDK's named wire fields agree with generated types and portable examples", t => {
  const cwd = mkdtempSync(join(tmpdir(), "effort-contract-types-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const result = compile(cwd, typeProof(dist));
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("the type gate fails when a handwritten SDK block identity drifts", t => {
  const cwd = mkdtempSync(join(tmpdir(), "effort-contract-drift-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const copy = join(cwd, "dist");
  cpSync(dist, copy, { recursive: true });
  const declarations = join(copy, "protocol.d.ts");
  const original = readFileSync(declarations, "utf8");
  const changed = original.replace(/(export interface BoardBlock extends WireObject \{[^]*?\bid: )string;/, "$1number;");
  assert.notEqual(original, changed, "The mutation must reach the public SDK BoardBlock declaration.");
  writeFileSync(declarations, changed);
  const result = compile(cwd, typeProof(copy));
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /SDK result board"/);
  assert.match(result.stdout, /SDK Board patch"/);
});
