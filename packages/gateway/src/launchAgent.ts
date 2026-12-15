import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { effortHome as defaultEffortHome, stateDir } from "./paths.ts";

const label = "com.rex-effort.bridge";

type Host = {
  platform: string;
  home: string;
  uid: number;
  node: string;
  path: string;
  electron: boolean;
  credentialRunner: () => string;
  bootout: (target: string) => void;
  bootstrap: (target: string, file: string) => void;
};

const localHost = (): Host => ({
  platform: process.platform,
  home: homedir(),
  uid: process.getuid?.() ?? 0,
  node: process.execPath,
  path: process.env.PATH || "",
  electron: !!process.versions.electron,
  credentialRunner: () => execFileSync("/usr/bin/which", ["dev-env"], { encoding: "utf8" }).trim(),
  bootout: target => { spawnSync("launchctl", ["bootout", target], { stdio: "ignore" }); },
  bootstrap: (target, file) => { execFileSync("launchctl", ["bootstrap", target, file], { stdio: "pipe" }); },
});

export function requireMac(host: { platform: string } = process) {
  if (host.platform !== "darwin") throw Error("launchd requires macOS");
}

export function removeGatewayLogin(host = localHost()) {
  requireMac(host);
  const file = join(host.home, "Library", "LaunchAgents", label + ".plist");
  host.bootout(`gui/${host.uid}/${label}`);
  rmSync(file, { force: true });
  return "removed " + file;
}

type Install = { entry: string; args: string[]; effortHome?: string; state?: string };

export function installGatewayLogin(options: Install, host = localHost()) {
  requireMac(host);
  const { entry, args, effortHome = defaultEffortHome(), state = stateDir() } = options;
  const executable = realpathSync(entry);
  if (!lstatSync(executable).isFile()) throw Error("The installed gateway entry must be a file.");

  const command = [host.node, executable, ...args];
  if (existsSync(join(effortHome, ".env.onepass"))) command.unshift(host.credentialRunner(), "--");
  const environment: Record<string, string> = { PATH: host.path, REX_EFFORT_HOME: effortHome, REX_EFFORT_STATE: state };
  if (host.electron) environment.ELECTRON_RUN_AS_NODE = "1";

  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const element = (value: string) => "<string>" + escape(value) + "</string>";
  const pair = (key: string, value: string) => "<key>" + key + "</key>" + element(value);
  const log = join(state, "bridge.log");
  const file = join(host.home, "Library", "LaunchAgents", label + ".plist");
  const domain = "gui/" + host.uid;
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    pair("Label", label),
    "<key>ProgramArguments</key><array>" + command.map(element).join("") + "</array>",
    "<key>RunAtLoad</key><true/>",
    "<key>KeepAlive</key><true/>",
    "<key>EnvironmentVariables</key><dict>" + Object.entries(environment).map(([key, value]) => pair(key, value)).join("") + "</dict>",
    pair("StandardErrorPath", log),
    pair("StandardOutPath", log),
    pair("WorkingDirectory", effortHome),
    "</dict></plist>",
    "",
  ].join("\n");

  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(effortHome, { recursive: true });
  mkdirSync(state, { recursive: true });
  const stage = mkdtempSync(join(dirname(file), ".effort-bridge-"));
  try {
    const prepared = join(stage, label + ".plist");
    writeFileSync(prepared, plist, { mode: 0o600 });
    renameSync(prepared, file);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  host.bootout(domain + "/" + label);
  host.bootstrap(domain, file);
  return file + ": rex-effort serve --http runs now and at every login";
}
