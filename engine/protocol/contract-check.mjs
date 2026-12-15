import { checkKeywords } from "../../packages/client-ts/scripts/contract-schema.mjs";

const wireFile = "wire-v1.schema.json";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function matchesContract(contract, schema, value, document = wireFile) {
  if (typeof schema === "boolean") return schema;
  checkKeywords(schema);
  const matches = (child, item) => matchesContract(contract, child, item, document);
  if (schema.$ref) {
    const target = contract.resolve(schema.$ref, document);
    if (!matchesContract(contract, target.schema, value, target.document)) return false;
  }
  const typeOf = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (schema.type && ![schema.type].flat().some(type => type === typeOf || type === "integer" && Number.isInteger(value))) return false;
  if (Object.hasOwn(schema, "const") && schema.const !== value) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.oneOf && schema.oneOf.filter(branch => matches(branch, value)).length !== 1) return false;
  if (schema.if && matches(schema.if, value) && !matches(schema.then ?? true, value)) return false;
  if (typeof value === "number" && (value < schema.minimum || value > schema.maximum)) return false;
  if (typeof value === "string") {
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) return false;
    if ([...value].length < schema.minLength || value.length > schema["x-effort-maxUtf16CodeUnits"]) return false;
  }
  if (Array.isArray(value)) {
    if (value.length < schema.minItems || value.length > schema.maxItems) return false;
    if (schema.items !== undefined && !value.every(item => matches(schema.items, item))) return false;
    const uniqueKey = schema["x-effort-uniqueBy"];
    if (uniqueKey && new Set(value.map(item => item?.[uniqueKey])).size !== value.length) return false;
  }
  if (record(value)) {
    if (Object.keys(value).length < schema.minProperties) return false;
    if (schema.required?.some(key => !Object.hasOwn(value, key))) return false;
    const properties = schema.properties ?? {};
    for (const [key, item] of Object.entries(value)) {
      if (!matches(Object.hasOwn(properties, key) ? properties[key] : schema.additionalProperties ?? true, item)) return false;
    }
  }
  return true;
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
