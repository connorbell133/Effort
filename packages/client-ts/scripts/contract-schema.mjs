import { readFileSync } from "node:fs";
import { join } from "node:path";

const schemaName = /^[a-z0-9-]+\.schema\.json$/;
const keywords = new Set([
  "$schema", "$defs", "$ref", "title", "description", "type", "oneOf", "const", "enum",
  "properties", "required", "additionalProperties", "items", "if", "then",
  "minimum", "maximum", "pattern", "minLength", "minItems", "maxItems", "minProperties",
  "x-effort-maxUtf16CodeUnits", "x-effort-uniqueBy",
]);

export function openContract(directory) {
  const documents = new Map();
  function read(file) {
    if (!documents.has(file)) documents.set(file, JSON.parse(readFileSync(join(directory, file), "utf8")));
    return documents.get(file);
  }

  function resolve(ref, current = "wire-v1.schema.json") {
    const [file, fragment, extra] = ref.split("#");
    const document = file || current;
    if (extra !== undefined || !schemaName.test(document) || !fragment?.startsWith("/$defs/")) {
      throw Error("Expected a local schema definition: " + ref);
    }
    const path = fragment.slice(1).split("/").map(key => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    let schema = read(document);
    for (const key of path) {
      if (!schema || !Object.hasOwn(schema, key)) throw Error("Missing schema definition: " + document + "#" + fragment);
      schema = schema[key];
    }
    return { document, path, schema };
  }

  const manifest = read("operations-v1.json");
  const wire = read("wire-v1.schema.json").$defs;
  return { read, resolve, manifest, wire };
}

export function checkKeywords(schema) {
  if (typeof schema === "boolean") return;
  for (const key of Object.keys(schema)) {
    if (!keywords.has(key)) throw Error("Unsupported contract schema keyword: " + key);
  }
}
