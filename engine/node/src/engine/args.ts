import commands from "./commands.json" with { type: "json" };
import type { Bag } from "./core.ts";

type Arg = {
  key: string;
  flags?: string[];
  count?: string | number;
  boolean?: boolean;
  /** A flag whose value is optional: bare it is true, `--flag=VALUE` gives the value. */
  optional?: boolean;
  repeat?: boolean;
  type?: string;
  choices?: string[];
  default?: unknown;
  help?: string;
};
export const schema: Record<string, { description: string; args: Arg[] }> = commands;

export function splitLocalScope(args: string[]) {
  if (args[0] !== "--effort") return { effort: "", raw: args };
  if (!args[1]) throw Error("--effort needs an effort name or config path");
  return { effort: args[1], raw: args.slice(2) };
}

export function help(cmd?: string) {
  if (!cmd)
    return (
      "usage: rex-effort [-e NAME|PATH] COMMAND ...\n\n" +
      Object.entries(schema)
        .map(([k, v]) => k.padEnd(15) + v.description)
        .join("\n")
    );
  const def = schema[cmd]!;
  return (
    "usage: rex-effort " +
    cmd +
    " " +
    def.args
      .map((a) =>
        a.flags
          ? "[" + a.flags.at(-1) + (a.boolean ? "" : a.optional ? "[=" + a.key.toUpperCase() + "]" : " " + a.key.toUpperCase()) + "]"
          : a.key.toUpperCase(),
      )
      .join(" ") +
    "\n\n" +
    def.description +
    "\n" +
    def.args.map((a) => (a.flags?.join(", ") || a.key).padEnd(20) + (a.help || "")).join("\n")
  );
}
export function parse(cmd: string, raw: string[]): Bag {
  if (!Object.hasOwn(schema, cmd)) throw Error("unknown command: " + cmd);
  const specs = schema[cmd]!.args;
  const out: Bag = Object.create(null);
  const positional: string[] = [];
  for (const a of specs) out[a.key] = a.default ?? (a.repeat ? [] : a.boolean ? false : undefined);
  const assign = (a: Arg, s: string) => {
    if (a.choices && !a.choices.includes(s)) throw Error(a.key + ": expected " + a.choices.join(" | "));
    if (a.type === "integer" && !/^-?\d+$/.test(s)) throw Error(a.key + ": expected an integer");
    if (a.repeat) out[a.key] = [...out[a.key], s];
    else out[a.key] = a.type === "integer" ? Number(s) : s;
  };
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i]!;
    if (s === "--") {
      positional.push(...raw.slice(i + 1));
      break;
    }
    if (specs[0]?.count === "...") {
      positional.push(...raw.slice(i));
      break;
    }
    if (!s.startsWith("-") || s === "-" || /^-\d+$/.test(s)) {
      positional.push(s);
      continue;
    }
    const eq = s.indexOf("=");
    const flag = eq < 0 ? s : s.slice(0, eq);
    const a = specs.find((a) => a.flags?.includes(flag));
    // Dash-led text with a space in it ("- no server") is text here too, as it is for an option's value.
    if (!a && /\s/.test(flag)) {
      positional.push(s);
      continue;
    }
    if (!a) throw Error("unknown option: " + flag);
    if (a.boolean) {
      if (eq >= 0) throw Error(flag + " does not take a value");
      out[a.key] = true;
    } else if (a.optional && eq < 0) {
      out[a.key] = true;
    } else {
      const val = eq < 0 ? raw[++i] : s.slice(eq + 1);
      // A dash-led word is the next option, not a value; dash-led text with a space in it (a markdown list) is a value.
      if (val === undefined || (eq < 0 && /^--?[^0-9\s]\S*$/.test(val))) throw Error(flag + " requires a value");
      if (a.optional && !val) throw Error(flag + "= needs a value");
      assign(a, val);
    }
  }
  for (const a of specs.filter((a) => !a.flags)) {
    if (["*", "+", "..."].includes(String(a.count))) {
      if (a.count === "+" && !positional.length) throw Error("missing " + a.key);
      out[a.key] = positional.splice(0);
    } else if (positional.length) assign(a, positional.shift()!);
    else if (a.count !== "?") throw Error("missing " + a.key);
  }
  if (positional.length) throw Error("unexpected argument: " + positional[0]);
  return out;
}
