// Hosted delivery can start repository hooks and helpers, even from git status or a configured check.
// Let them find installed tools and normal on-disk configuration without forwarding daemon credentials.
const deliveryKeys = [
  "HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "XDG_CONFIG_HOME",
  "LANG", "LANGUAGE", "LC_ALL", "LC_ADDRESS", "LC_COLLATE", "LC_CTYPE", "LC_IDENTIFICATION",
  "LC_MEASUREMENT", "LC_MESSAGES", "LC_MONETARY", "LC_NAME", "LC_NUMERIC", "LC_PAPER", "LC_TELEPHONE", "LC_TIME",
  // The worker must ask the same Rex server, resolve the same registered effort and acquire the same locks as the daemon.
  "REX_SERVER", "REX_EFFORT_HOME", "REX_EFFORT_STATE",
] as const;

const workerKeys = [...deliveryKeys, "SHELL", "TERM", "TZ", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "OPENCODE_DISABLE_CLAUDE_CODE",
  "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", "ELECTRON_RUN_AS_NODE", "REX_EFFORT_NODE"] as const;

function select(keys: readonly string[]): NodeJS.ProcessEnv {
  return Object.fromEntries(keys.flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]]));
}

export function finishWorkerEnvironment(): NodeJS.ProcessEnv {
  return select(deliveryKeys);
}

/** Keep host tool discovery and effort identity without handing checkout code the daemon's ambient credentials. */
export function workflowEnvironment(): NodeJS.ProcessEnv {
  return select(workerKeys);
}

/** Explicit Git tooling and credentials belong to the invoking CLI process. */
export function hasCallerGitEnvironment(): boolean {
  return Object.keys(process.env).some(key => /^(?:GH_|GITHUB_|GIT_|SSH_|XDG_CONFIG_HOME$)/.test(key));
}
