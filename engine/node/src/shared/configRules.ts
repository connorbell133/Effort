// The content rules of burst settings: a name that becomes a config key (a profile, `burst.profiles.NAME`, or a harness,
// `burst.agents.NAME`) and the profile and checkout policy fields whose text can't work (a prompt path, a relative
// folder, a list with repeats). The engine refuses a value that breaks one on every write; the renderer reads the same
// rules to say why at the field, before the engine is asked. packages/ui/src/shared/configRules.ts is the renderer's copy, kept in step by
// apps/desktop configRulesParity.test.ts.

/** The longest profile or harness name: it is shown in lists, block labels and `--profile`. */
export const CONFIG_NAME_MAX = 64;

/** Names JavaScript objects already own: a config key with one of them would write to the object's prototype. */
export const UNSAFE_CONFIG_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

/** Project profiles the effort itself owns: the orchestrator's and the project lead's launch settings. */
export const RESERVED_PROJECT_PROFILES: readonly string[] = ["orchestrator", "project_lead"];

/**
 * Why `name` can't name a new profile or harness; null when it can. `taken` lists the names that already exist. They
 * are compared ignoring case: config keys are exact, but `UI` beside `ui` reads as one profile in every list and
 * command, so a new name must differ by more than case. `project`: a project profile, which may not take a reserved name.
 */
export function configNameProblem(
  name: string,
  options: { noun?: "profile" | "harness"; taken?: readonly string[]; project?: boolean } = {},
): string | null {
  const noun = options.noun ?? "profile";
  if (!name) return `Name the ${noun}.`;
  if (name.length > CONFIG_NAME_MAX) return `${CONFIG_NAME_MAX} characters at most.`;
  if (!/^[\w-]+$/.test(name)) {
    const bad = [...new Set(name.replace(/[\w-]/g, ""))].map(c => /\s/.test(c) ? "spaces" : `“${c}”`);
    return `Letters, digits, - and _ only: ${noun} names can't contain ${[...new Set(bad)].join(" or ")}.`;
  }
  if (UNSAFE_CONFIG_KEYS.includes(name)) return `${name} is a reserved name.`;
  if (options.project && RESERVED_PROJECT_PROFILES.includes(name)) return `${name} is reserved for the effort's own ${name === "orchestrator" ? "orchestrator" : "project lead"}.`;
  const same = options.taken?.find(taken => taken.toLowerCase() === name.toLowerCase());
  if (same !== undefined) return `A ${noun} named ${same} already exists${same === name ? "" : "; names must differ by more than case"}.`;
  return null;
}

/**
 * Why a profile's `prompt` can't be saved; null when it can. A prompt is a file name in the prompts folders
 * (~/.rex-effort/prompts, then the built-in ones), the same rule `rex-effort prompt` reads and writes by. A path would
 * read any file on the host into an agent's first message, and `..` would leave the prompts folder (EFT-308).
 */
export function promptNameProblem(name: string): string | null {
  if (!name) return null;
  if (/[/\\]/.test(name) || name === ".." || name === ".") return "A file name in the prompts folder, such as ui.md: not a path.";
  if (/^[.~-]/.test(name)) return "A file name can't start with “.”, “~” or “-”.";
  if (/[\u0000-\u001f]/.test(name)) return "A file name can't hold control characters.";
  return null;
}

/**
 * Why a profile's `dir` can't be saved; null when it can. It is where a burst runs when it names no folder, made if
 * missing, so it must say where without a working directory to resolve against: absolute, or under ~/ (EFT-308).
 */
export function profileDirProblem(dir: string): string | null {
  if (!dir) return null;
  if (dir.startsWith("/") || dir.startsWith("~/")) return /(^|\/)\.\.(\/|$)/.test(dir) ? "Without “..”: name the folder itself." : null;
  return "An absolute folder, starting with / or ~/.";
}

/** Why a list setting (a profile's skills, the pinned or protected checkouts) can't be saved; null when it can. */
export function listProblem(items: readonly unknown[]): string | null {
  if (items.some(item => typeof item !== "string")) return "Expected a list of text items.";
  if (items.some(item => !(item as string).trim())) return "An item is empty.";
  const seen = new Set<string>(), twice = new Set<string>();
  for (const item of items as string[]) (seen.has(item) ? twice : seen).add(item);
  return twice.size ? `Listed more than once: ${[...twice].join(", ")}.` : null;
}

/** Why `value` can't be a profile's `field`; null when it can (or the field has no content rule here). */
export function profileFieldProblem(field: string, value: unknown): string | null {
  if (field === "prompt" && typeof value === "string") return promptNameProblem(value);
  if (field === "dir" && typeof value === "string") return profileDirProblem(value);
  if (field === "skills" && Array.isArray(value)) return listProblem(value);
  return null;
}

/** Why `value` can't be the checkout policy's `field`; null when it can. */
export function checkoutPolicyFieldProblem(field: string, value: unknown): string | null {
  return (field === "pinned" || field === "protected") && Array.isArray(value) ? listProblem(value) : null;
}

/**
 * Why writing `value` at the burst-relative key path `keys` (["profiles", "ui", "dir"], ["checkout_policy"], …) breaks
 * a rule above; null when it doesn't. A whole profile or policy object is checked field by field.
 */
export function burstValueProblem(keys: readonly string[], value: unknown): string | null {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const fields = (v: unknown, check: (field: string, value: unknown) => string | null, label: (field: string) => string) => {
    if (!object(v)) return null;
    for (const [field, entry] of Object.entries(v)) {
      const problem = check(field, entry);
      if (problem) return `${label(field)}: ${problem}`;
    }
    return null;
  };
  const [group, name, field] = keys;
  if (group === "profiles") {
    if (name === undefined) {
      if (!object(value)) return null;
      for (const [n, profile] of Object.entries(value)) {
        const problem = burstValueProblem(["profiles", n], profile);
        if (problem) return problem;
      }
      return null;
    }
    if (field === undefined) return fields(value, profileFieldProblem, f => `Profile ${name} ${f}`);
    const problem = keys.length === 3 ? profileFieldProblem(field, value) : null;
    return problem && `Profile ${name} ${field}: ${problem}`;
  }
  if (group === "checkout_policy") {
    if (name === undefined) return fields(value, checkoutPolicyFieldProblem, f => `Checkout policy ${f}`);
    const problem = keys.length === 2 ? checkoutPolicyFieldProblem(name, value) : null;
    return problem && `Checkout policy ${name}: ${problem}`;
  }
  return null;
}
