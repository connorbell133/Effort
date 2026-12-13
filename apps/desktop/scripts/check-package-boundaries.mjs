import { parse } from "@babel/parser";
import { isBuiltin } from "node:module";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const sourcePattern = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const packageRoots = ["engine/node", "engine/protocol", "apps/desktop", "apps/web", "apps/cli", "packages/client-ts", "packages/gateway", "packages/ui"];
const ignoredDirectories = new Set(["node_modules", "dist", "out", "coverage"]);
const stateName = /(?:^|\/)(?:state\.json|actions(?:\.1)?\.jsonl|serve\.sock|engine\.lock|serve\.lock|burst-receipts)(?:\/|$)/;
const filesystemCalls = /^(?:access|appendFile|copyFile|createReadStream|createWriteStream|exists|mkdir|open|readFile|readdir|rename|rm|stat|unlink|watch|writeFile)(?:Sync)?$/;
const executionCalls = /^(?:cli|execFile|execFileSync|spawn|spawnSync|runLocal|runRemote)$/;

function belongs(path, root) {
  return path === root || path.startsWith(root + "/");
}

function owner(path) {
  return packageRoots.find(root => belongs(path, root));
}

function stringValue(node) {
  if (node?.type === "TSLiteralType") return stringValue(node.literal);
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0].value.cooked;
}

function name(node) {
  if (node?.type === "Identifier") return node.name;
  if (node?.type === "MemberExpression") return node.computed ? stringValue(node.property) : name(node.property);
}

function visit(node, action) {
  if (!node || typeof node.type !== "string") return;
  action(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "tokens" || key === "comments") continue;
    if (Array.isArray(value)) {
      for (const child of value) visit(child, action);
    } else visit(value, action);
  }
}

export function inspectImports(source, filename, report) {
  const jsx = /\.[jt]sx$/.test(filename);
  const plugins = [...(/\.[cm]?tsx?$/.test(filename) ? ["typescript"] : []), ...(jsx ? ["jsx"] : [])];
  const ast = parse(source, { sourceFilename: filename, sourceType: "unambiguous", plugins, createImportExpressions: true });
  function encounter(node, kind) {
    report(kind, stringValue(node) ?? "<computed>", node?.loc?.start.line);
  }

  visit(ast.program, node => {
    if (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
      if (node.source) encounter(node.source, "import");
    } else if (node.type === "TSExternalModuleReference" || node.type === "ImportExpression" || node.type === "TSImportType") {
      encounter(node.source ?? node.argument, "import");
    } else if (node.type === "CallExpression") {
      const call = name(node.callee);
      if (call === "require" || call === "resolve" && name(node.callee.object) === "require") {
        encounter(node.arguments[0], "import");
      } else if (executionCalls.test(call ?? "") && ["rex", "rex-effort", "git", "gh"].includes(stringValue(node.arguments[0]))) {
        encounter(node.arguments[0], "tool call");
      } else if (filesystemCalls.test(call ?? "")) {
        for (const arg of node.arguments.slice(0, call.startsWith("rename") || call.startsWith("copyFile") ? 2 : 1)) {
          visit(arg, part => {
            if (stateName.test(stringValue(part) ?? "")) encounter(part, "state path");
          });
        }
      }
    }
  });
}

function* sourceFiles(root) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ignoredDirectories.has(entry.name)) continue;
    const file = resolve(root, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(file);
    else if (entry.isSymbolicLink() || sourcePattern.test(entry.name)) yield file;
  }
}

function resolveLocal(repo, importer, specifier) {
  if (specifier.startsWith(".")) return resolve(repo, dirname(importer), specifier);
  const root = owner(importer);
  if (specifier.startsWith("~/") && (root === "apps/web" || root === "apps/desktop")) {
    // Both renderer configurations resolve "~" to this directory.
    return resolve(repo, "apps/web/src", specifier.slice(2));
  }
  if (isAbsolute(specifier)) return specifier;
}

function packageName(specifier) {
  return specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
}

function packageManifests(repo) {
  const manifests = new Map();
  for (const root of packageRoots) {
    const file = resolve(repo, root, "package.json");
    if (existsSync(file)) manifests.set(root, JSON.parse(readFileSync(file, "utf8")));
  }
  return manifests;
}

export function scan(repo) {
  const manifests = packageManifests(repo);
  const knownPackages = new Map([...manifests].map(([root, pkg]) => [pkg.name, root]));
  const violations = new Map();
  for (const root of packageRoots) {
    const manifest = manifests.get(root);
    const declared = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap(field => Object.keys(manifest?.[field] ?? {})));
    for (const file of sourceFiles(resolve(repo, root))) {
      const importer = relative(repo, file).split(sep).join("/");
      const real = realpathSync(file);
      const localPath = relative(repo, real).split(sep).join("/");
      if (localPath !== importer && owner(localPath) !== root) throw Error(importer + " is a symlink outside its package");
      if (!sourcePattern.test(file)) continue;
      inspectImports(readFileSync(file, "utf8"), importer, (kind, specifier, line = 1) => {
        let reason;
        if (kind !== "import") {
          if (root.startsWith("apps/") || root.startsWith("packages/")) reason = kind;
        } else if (specifier === "<computed>") {
          reason = "computed import";
        } else {
          const target = resolveLocal(repo, importer, specifier);
          if (target) {
            const resolved = existsSync(target) ? realpathSync(target) : target;
            const destination = relative(repo, resolved).split(sep).join("/");
            if (owner(destination) !== root) reason = "outside package";
          } else if (specifier.startsWith("#")) {
            reason = "package import alias";
          } else if (!isBuiltin(specifier)) {
            const imported = packageName(specifier);
            const importedRoot = knownPackages.get(imported);
            if (importedRoot === "engine/node" && root !== "engine/node") reason = "engine implementation package";
            else if (importedRoot && importedRoot !== root && (root === "engine/node" || importedRoot.startsWith("apps/"))) reason = "private workspace package";
            else if (!declared.has(imported) && imported !== manifest?.name) reason = "undeclared dependency";
          }
        }

        if (reason) {
          const key = [importer, reason, specifier].join(" | ");
          const previous = violations.get(key);
          violations.set(key, { count: (previous?.count ?? 0) + 1, locations: [...(previous?.locations ?? []), line] });
        }
      });
    }
  }
  return violations;
}

export function baseline(violations) {
  return Object.fromEntries([...violations].sort(([a], [b]) => a.localeCompare(b, "en")).map(([key, detail]) => [key, detail.count]));
}

export function differences(violations, allowed) {
  const errors = [];
  for (const [key, detail] of violations) {
    const count = allowed[key] ?? 0;
    if (detail.count > count) errors.push(key + " at line(s) " + detail.locations.join(", ") + " [" + detail.count + " observed, " + count + " allowed]");
  }
  for (const [key, count] of Object.entries(allowed)) {
    const actual = violations.get(key)?.count ?? 0;
    if (actual < count) errors.push(key + " has a stale allowance [" + actual + " observed, " + count + " allowed]");
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  const seen = scan(repo);
  if (process.argv.includes("--print")) console.log(JSON.stringify(baseline(seen), null, 2));
  else {
    const allowed = JSON.parse(readFileSync(new URL("package-boundary-baseline.json", import.meta.url), "utf8"));
    const errors = differences(seen, allowed);
    if (errors.length) {
      console.error(errors.join("\n"));
      process.exitCode = 1;
    } else console.log("Effort package boundaries passed");
  }
}
