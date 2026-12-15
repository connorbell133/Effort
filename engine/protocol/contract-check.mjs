import { checkKeywords } from "../../packages/client-ts/scripts/contract-schema.mjs";
import { matchesSchema } from "../../packages/client-ts/src/schemaValidation.ts";

const wireFile = "wire-v1.schema.json";

function checkSchema(schema) {
  if (typeof schema === "boolean") return;
  checkKeywords(schema);
  for (const child of Object.values(schema.properties ?? {})) checkSchema(child);
  for (const child of schema.oneOf ?? []) checkSchema(child);
  for (const key of ["items", "additionalProperties", "if", "then"]) {
    if (Object.hasOwn(schema, key)) checkSchema(schema[key]);
  }
}

export function matchesContract(contract, schema, value, document = wireFile) {
  checkSchema(schema);
  return matchesSchema(schema, value, (ref, from) => {
    const target = contract.resolve(ref, from);
    checkSchema(target.schema);
    return { schema: target.schema, context: target.document };
  }, document);
}

export function classifyRequest(contract, frame) {
  const { request, version } = contract.wire;
  if (!matchesContract(contract, version, frame.version)) return "unsupported_version";
  const envelope = { ...request, properties: { ...request.properties, op: { type: "string" } } };
  if (!matchesContract(contract, envelope, frame)) return "invalid_request";
  if (!Object.hasOwn(contract.manifest, frame.op)) return "unsupported_operation";
  const { params } = contract.manifest[frame.op];
  return matchesContract(contract, { $ref: params }, frame.params) ? null : "invalid_request";
}
