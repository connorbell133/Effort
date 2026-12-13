// Hosted delivery can start repository hooks and helpers, even from git status or a configured check.
// Let them find installed tools and normal on-disk configuration without forwarding daemon credentials.
const allowed = [
  "HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "XDG_CONFIG_HOME",
  "LANG", "LANGUAGE", "LC_ALL", "LC_ADDRESS", "LC_COLLATE", "LC_CTYPE", "LC_IDENTIFICATION",
  "LC_MEASUREMENT", "LC_MESSAGES", "LC_MONETARY", "LC_NAME", "LC_NUMERIC", "LC_PAPER", "LC_TELEPHONE", "LC_TIME",
  // The worker must resolve the same registered effort and acquire the same locks as the daemon.
  "REX_EFFORT_HOME", "REX_EFFORT_STATE",
] as const;

export function finishWorkerEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(allowed.flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]]));
}
