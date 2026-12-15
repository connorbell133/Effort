type JsonType = "array" | "boolean" | "integer" | "null" | "number" | "object" | "string";
type Ref = string | number;
export type Schema<R extends Ref> = boolean | {
  $ref?: R;
  type?: JsonType | readonly JsonType[];
  const?: unknown;
  enum?: readonly unknown[];
  oneOf?: readonly Schema<R>[];
  if?: Schema<R>;
  then?: Schema<R>;
  properties?: Readonly<Record<string, Schema<R>>>;
  required?: readonly string[];
  additionalProperties?: Schema<R>;
  items?: Schema<R>;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  minItems?: number;
  maxItems?: number;
  minProperties?: number;
  "x-effort-maxUtf16CodeUnits"?: number;
  "x-effort-uniqueBy"?: string;
};

type Resolver<R extends Ref, Context> = (ref: R, context: Context) => { schema: Schema<R>; context: Context };
const patterns = new Map<string, RegExp>();
function pattern(source: string): RegExp {
  const existing = patterns.get(source);
  if (existing) return existing;
  const regex = new RegExp(source, "u");
  patterns.set(source, regex);
  return regex;
}

function hasType(type: JsonType, actual: string, value: unknown) {
  return type === actual || type === "integer" && Number.isInteger(value);
}

/** Match the supported Draft 2020-12 subset. The resolver supplies local definitions. */
export function matchesSchema<R extends Ref, Context>(
  schema: Schema<R>, value: unknown, resolve: Resolver<R, Context>, context: Context,
): boolean {
  if (typeof schema === "boolean") return schema;
  if (schema.$ref !== undefined) {
    const target = resolve(schema.$ref, context);
    if (!matchesSchema(target.schema, value, resolve, target.context)) return false;
  }
  if (Object.hasOwn(schema, "const") && schema.const !== value) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (typeof schema.type === "string") {
    if (!hasType(schema.type, actual, value)) return false;
  } else if (schema.type && !schema.type.some(type => hasType(type, actual, value))) return false;
  if (schema.oneOf) {
    let matched = false;
    for (const branch of schema.oneOf) {
      if (!matchesSchema(branch, value, resolve, context)) continue;
      if (matched) return false;
      matched = true;
    }
    if (!matched) return false;
  }
  if (schema.if !== undefined && schema.then !== undefined
    && matchesSchema(schema.if, value, resolve, context) && !matchesSchema(schema.then, value, resolve, context)) return false;
  if (typeof value === "number")
    return value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  if (typeof value === "string") {
    if (schema.pattern !== undefined && !pattern(schema.pattern).test(value)) return false;
    if (schema.minLength === 1 ? !value.length : schema.minLength !== undefined && [...value].length < schema.minLength) return false;
    return value.length <= (schema["x-effort-maxUtf16CodeUnits"] ?? Infinity);
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) return false;
    const items = schema.items;
    if (items !== undefined && !value.every(item => matchesSchema(items, item, resolve, context))) return false;
    const key = schema["x-effort-uniqueBy"];
    return key === undefined || new Set(value.map(item => item?.[key])).size === value.length;
  }
  if (value !== null && typeof value === "object") {
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) return false;
    if (schema.required?.some(name => !Object.hasOwn(value, name))) return false;
    const record = value as Record<string, unknown>;
    const fields = schema.properties;
    if (fields) for (const [name, child] of Object.entries(fields)) {
      if (Object.hasOwn(record, name) && !matchesSchema(child, record[name], resolve, context)) return false;
    }
    const extra = schema.additionalProperties;
    if (extra !== undefined && extra !== true) for (const name of Object.keys(record)) {
      if ((!fields || !Object.hasOwn(fields, name)) && !matchesSchema(extra, record[name], resolve, context)) return false;
    }
  }
  return true;
}
