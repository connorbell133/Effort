import { parse } from "@babel/parser";
import { isBuiltin } from "node:module";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const sourcePattern = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const testPattern = /\.(?:test|spec)\.(?:[cm]?[jt]s|tsx|jsx)$/;
const packages = {
  "bin": ["rex-effort", "rex-effort-read", "rex-effort-engine"],
  "engine/node": ["src", "bin", "scripts/build.mjs"],
  "apps/desktop": ["src", "electron.vite.config.ts", "scripts/build-engine.mjs", "scripts/build-gateway.mjs", "scripts/build-isolated.mjs", "scripts/build-watch.mjs",
    "scripts/stage-artifact.mjs", "scripts/desktop-release.mjs", "scripts/retain-engine-paths.cjs", "scripts/headlessEntry.mjs"],
  // The independently installed web artifact is the Vite output. Its host is the gateway package.
  "apps/web": ["src", "server", "vite.config.ts", "scripts/build-isolated.mjs"],
  "apps/cli": ["src", "bin", "scripts/build.mjs"],
  "packages/client-ts": ["src"],
  "packages/gateway": ["src", "index.ts", "node.ts", "bin", "scripts/build.mjs"],
  "packages/ui": ["src", "public"],
};
const packageRoots = Object.keys(packages);
// Repository and extension shims address the same public commands in checkout and installed layouts.
const stableEntrypoints = new Map([
  ["bin/rex-effort", new Set(["apps/cli/src/main.ts", "cli/src/main.ts", "engine/node/bin/rex-effort-engine",
    "packages/gateway/bin/rex-effort-gateway.mjs", "node_modules/@effort/gateway/bin/rex-effort-gateway.mjs"])],
  ["bin/rex-effort-read", new Set(["apps/cli/src/read.ts", "cli/src/read.ts"])],
  ["bin/rex-effort-engine", new Set(["engine/node/bin/rex-effort-engine"])],
]);
const publicRoots = new Set(["packages/client-ts", "packages/gateway", "packages/ui"]);
const ignoredDirectories = new Set(["node_modules", "dist", "out", "coverage", "test", "tests", "fixtures"]);
const stateName = /(?:^|\/)(?:state\.json|actions(?:\.1)?\.jsonl|engine\.lock|serve\.lock|burst-receipts|operations|operation-receipts)(?:\/|$)/;
const filesystemWriters = /^(?:appendFile|copyFile|cp|createWriteStream|link|mkdir|mkdtemp|rename|rm|rmdir|symlink|truncate|unlink|writeFile)(?:Sync)?$/;
const filesystemReads = /^(?:access|exists|fstat|lstat|readFile|readdir|realpath|stat|watch|createReadStream)(?:Sync)?$/;

function belongs(path, root) {
  return path === root || path.startsWith(root + "/");
}

function owner(path) {
  return packageRoots.find(root => belongs(path, root));
}

function stringValue(node) {
  if (node?.type === "TSLiteralType") return stringValue(node.literal);
  if (node?.type === "StringLiteral" || node?.type === "TemplateElement") return node.value?.cooked ?? node.value;
  if (node?.type === "BinaryExpression" && node.operator === "+") {
    const left = stringValue(node.left), right = stringValue(node.right);
    if (typeof left === "string" && typeof right === "string") return left + right;
  }
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0].value.cooked;
}

function name(node) {
  if (node?.type === "Identifier") return node.name;
  if (node?.type === "MemberExpression") return node.computed ? stringValue(node.property) : name(node.property);
}

function importMetaUrl(node) {
  return node?.type === "MemberExpression" && name(node) === "url" && node.object?.type === "MetaProperty"
    && node.object.meta.name === "import" && node.object.property.name === "meta";
}

function localUrl(node) {
  return node?.type === "NewExpression" && name(node.callee) === "URL" && importMetaUrl(node.arguments[1])
    ? stringValue(node.arguments[0]) : undefined;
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
  const writers = new Map();
  const paths = new Map();
  const literalPaths = node => {
    const found = new Set();
    const seen = new Set();
    const collect = part => {
      const value = stringValue(part);
      if (stateName.test(value ?? "")) found.add(value);
      if (part.type === "Identifier" && paths.has(part.name) && !seen.has(part.name)) {
        seen.add(part.name);
        visit(paths.get(part.name), collect);
      }
    };
    visit(node, collect);
    return found;
  };
  for (const statement of ast.program.body) {
    if (statement.type === "ImportDeclaration" && /^(?:node:)?fs(?:\/promises)?$/.test(statement.source.value))
      for (const item of statement.specifiers)
        if (item.type === "ImportSpecifier") writers.set(item.local.name, name(item.imported));
  }
  visit(ast.program, node => {
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.init)
      paths.set(node.id.name, node.init);
  });
  function targets(node) {
    if (node?.type === "ConditionalExpression") return [...targets(node.consequent), ...targets(node.alternate)];
    if (node?.type === "MemberExpression" && name(node) === "href") {
      const reference = node.object.type === "Identifier" ? paths.get(node.object.name) : node.object;
      const url = localUrl(reference);
      if (url) return [url];
    }
    const value = stringValue(node);
    return [typeof value === "string" ? value : "<computed>"];
  }

  function encounter(node, kind) {
    for (const value of new Set(targets(node))) report(kind, value, node?.loc?.start.line);
  }

  visit(ast.program, node => {
    if (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
      if (node.source) encounter(node.source, "import");
    } else if (node.type === "TSExternalModuleReference" || node.type === "ImportExpression" || node.type === "TSImportType") {
      encounter(node.source ?? node.argument, "import");
    } else if (node.type === "CallExpression") {
      const local = name(node.callee);
      const call = writers.get(local) ?? local ?? "";
      const object = name(node.callee.object);
      if (call === "require" || (call === "resolve" && object === "require") || (call === "resolve" && node.callee.object?.type === "MetaProperty" && stringValue(node.arguments[0]) !== undefined)) {
        encounter(node.arguments[0], "import");
      } else if (filesystemWriters.test(call) || filesystemReads.test(call) || /^open(?:Sync)?$/.test(call)) {
        const mode = stringValue(node.arguments[1]);
        const writable = filesystemWriters.test(call) || /^open(?:Sync)?$/.test(call) && mode !== "r" && node.arguments.length > 1;
        const paths = /^(?:cp|copyFile|link|rename|symlink)/.test(call) ? node.arguments.slice(0, 2) : node.arguments.slice(0, 1);
        for (const path of new Set(paths.flatMap(arg => [...literalPaths(arg)])))
          report(writable ? "state write" : "state read", path, node.loc?.start.line);
      }
    }
  });
}

function* sourceFiles(root) {
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    yield root;
    return;
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ignoredDirectories.has(entry.name)) continue;
    const file = resolve(root, entry.name);
    if (entry.isDirectory() || entry.isSymbolicLink() || !testPattern.test(entry.name))
      yield* sourceFiles(file);
  }
}

function resolveLocal(repo, importer, specifier) {
  if (specifier.startsWith(".")) return resolve(repo, dirname(importer), specifier);
  if (specifier.startsWith("~/")) return resolve(repo, "apps/web/src", specifier.slice(2));
  if (specifier.startsWith("file:")) return fileURLToPath(specifier);
  if (isAbsolute(specifier)) return specifier;
}

function packageName(specifier) {
  return specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
}

function exportsSubpath(manifest, subpath) {
  const exports = manifest?.exports;
  if (!exports) return subpath === ".";
  if (typeof exports === "string" || Array.isArray(exports) || !Object.keys(exports).some(key => key.startsWith(".")))
    return subpath === ".";
  return Object.entries(exports).some(([key, value]) => value !== null && (
    key === subpath || key.includes("*") && subpath.startsWith(key.split("*")[0]) && subpath.endsWith(key.split("*")[1])
  ));
}

function packageManifests(repo) {
  const manifests = new Map();
  for (const root of packageRoots) {
    const file = resolve(repo, root, "package.json");
    if (existsSync(file)) manifests.set(root, JSON.parse(readFileSync(file, "utf8")));
  }
  return manifests;
}

export function scan(checkout) {
  // Inputs are compared by real path, so a checkout reached through a symlink must be resolved too.
  const repo = realpathSync(checkout);
  const manifests = packageManifests(repo);
  const knownPackages = new Map([...manifests].map(([root, pkg]) => [pkg.name, root]));
  const violations = new Map();
  for (const root of packageRoots) {
    const manifest = manifests.get(root);
    const declared = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap(field => Object.keys(manifest?.[field] ?? {})));
    for (const [dependency, specifier] of Object.entries({ ...manifest?.dependencies, ...manifest?.optionalDependencies, ...manifest?.peerDependencies })) {
      const target = knownPackages.get(dependency);
      const linked = typeof specifier === "string" && /^(?:file:|link:)/.test(specifier)
        ? relative(repo, resolve(repo, root, specifier.slice(5))).split(sep).join("/") : undefined;
      if (target && target !== root && (root === "engine/node" || !publicRoots.has(target)))
        violations.set(root + "/package.json | private workspace dependency | " + dependency, { count: 1, locations: [] });
      else if (linked && linked !== target)
        violations.set(root + "/package.json | undeclared local package path | " + specifier, { count: 1, locations: [] });
    }
    for (const input of packages[root]) for (const file of sourceFiles(resolve(repo, root, input))) {
      const importer = relative(repo, file).split(sep).join("/");
      let real;
      try { real = realpathSync(file); } catch { throw Error(importer + " is a broken package input"); }
      const localPath = relative(repo, real).split(sep).join("/");
      if (localPath !== importer && owner(localPath) !== root) throw Error(importer + " is a symlink outside its package");
      if (testPattern.test(file)) continue;
      if (!sourcePattern.test(file) && !belongs(input, "bin") && root !== "bin") continue;
      const source = readFileSync(file, "utf8");
      if (!sourcePattern.test(file) && !/^#![^\n]*\bnode(?:\s|$)/.test(source)) {
        violations.set(importer + " | unsupported launcher | expected a Node entry point", { count: 1, locations: [1] });
        continue;
      }
      inspectImports(source, importer, (kind, specifier, line = 1) => {
        let reason;
        if (kind !== "import") {
          if (root === "bin" || root.startsWith("apps/") || root.startsWith("packages/")) reason = kind;
        } else if (specifier === "<computed>") {
          reason = "computed import";
        } else {
          const target = resolveLocal(repo, importer, specifier);
          if (target) {
            const resolved = existsSync(target) ? realpathSync(target) : target;
            const destination = relative(repo, resolved).split(sep).join("/");
            if (owner(destination) !== root && !stableEntrypoints.get(importer)?.has(destination)) reason = "outside package";
            else {
              const local = relative(resolve(repo, root), resolved).split(sep);
              if (!lstatSync(resolved, { throwIfNoEntry: false })?.isDirectory()) local.pop();
              if (testPattern.test(destination) || local.some(part => part === "test" || part === "tests" || part === "fixtures"))
                reason = "test fixture source";
            }
          } else if (specifier.startsWith("#")) {
            reason = "package import alias";
          } else if (!isBuiltin(specifier)) {
            const imported = packageName(specifier);
            const importedRoot = knownPackages.get(imported);
            if (importedRoot && importedRoot !== root && (root === "engine/node" || !publicRoots.has(importedRoot)))
              reason = "private workspace package";
            else if (!declared.has(imported) && imported !== manifest?.name)
              reason = "undeclared dependency";
            else if (importedRoot && !exportsSubpath(manifests.get(importedRoot), specifier === imported ? "." : "." + specifier.slice(imported.length)))
              reason = "unexported package subpath";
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

export const boundaryErrors = violations => [...violations].map(([edge, detail]) =>
  detail.locations.length ? edge + " at line(s) " + detail.locations.join(", ") : edge);

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkout = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../../../", import.meta.url));
  const errors = boundaryErrors(scan(checkout));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("Effort package boundaries passed");
}
