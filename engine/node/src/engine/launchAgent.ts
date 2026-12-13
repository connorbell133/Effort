import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { effortHome, run, stateDir } from "./core.ts";
import { installedEngineExecutable } from "../node/installedEngine.ts";

const launchLabel = "com.rex-effort.serve";
const bridgeLabel = "com.rex-effort.bridge"; // serve --http: the bridge for browsers and other hosts
export function plist(argv: string[], pathEnv: string, workdir: string, logPath: string, electron = false, label = launchLabel) {
  const element = (s: string) =>
    "<string>" + s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</string>";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    "<key>Label</key>" + element(label),
    "<key>ProgramArguments</key><array>" + argv.map(element).join("") + "</array>",
    "<key>RunAtLoad</key><true/>",
    "<key>KeepAlive</key><true/>",
    "<key>EnvironmentVariables</key><dict><key>PATH</key>" +
      element(pathEnv) +
      (electron ? "<key>ELECTRON_RUN_AS_NODE</key><string>1</string>" : "") +
      "</dict>",
    "<key>StandardErrorPath</key>" + element(logPath),
    "<key>StandardOutPath</key>" + element(logPath),
    "<key>WorkingDirectory</key>" + element(workdir),
    "</dict></plist>",
    "",
  ].join("\n");
}

type LaunchAgentSystem = {
  platform: string;
  home: string;
  effortHome: string;
  stateDir: string;
  uid: number;
  runtime: string;
  electron: boolean;
  path: string;
  resolveExecutable: () => string;
  credentialRunner: () => string;
  bootout: (label: string) => void;
  bootstrap: (domain: string, file: string) => void;
};

const system = (): LaunchAgentSystem => ({
  platform: process.platform, home: homedir(), effortHome, stateDir, uid: process.getuid?.() ?? 0, runtime: process.execPath,
  electron: !!process.versions.electron, path: process.env.PATH || "",
  resolveExecutable: installedEngineExecutable,
  credentialRunner: () => run("/usr/bin/which", "dev-env").trim(),
  bootout: label => { spawnSync("launchctl", ["bootout", label], { stdio: "ignore" }); },
  bootstrap: (domain, file) => { run("launchctl", "bootstrap", domain, file); },
});

export function manageLaunchAgent(remove: boolean, http: boolean, clientEntry?: string, host = system()) {
  if (host.platform !== "darwin") throw Error("launchd requires macOS");
  const label = http ? bridgeLabel : launchLabel;
  const mode = http ? "--http" : "--daemon";
  const file = join(host.home, "Library", "LaunchAgents", label + ".plist");
  const domain = "gui/" + host.uid;
  if (remove) {
    host.bootout(domain + "/" + label);
    rmSync(file, { force: true });
    return "removed " + file;
  }

  // Confirm the replacement is usable before stopping an existing agent.
  const executable = clientEntry ?? host.resolveExecutable();
  const args = [host.runtime, executable, "serve", mode];
  if (existsSync(join(host.effortHome, ".env.onepass"))) args.unshift(host.credentialRunner(), "--");
  host.bootout(domain + "/" + label);
  const log = join(host.stateDir, http ? "bridge.log" : "serve.log");
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(host.effortHome, { recursive: true });
  mkdirSync(host.stateDir, { recursive: true });
  writeFileSync(file, plist(args, host.path, host.effortHome, log, host.electron, label), { mode: 0o600 });
  host.bootstrap(domain, file);
  return file + ": rex-effort serve " + mode + " runs now and at every login";
}
