---
name: setup-effort
description: Check this Mac for Effort or guide an explicitly requested first run through a real worker report.
disable-model-invocation: true
---

# Set up Effort on this Mac

## Choose the outcome

Offer a read-only readiness check or help creating or resuming a first effort. For a first run, ask for an existing local project directory, one harness, the account and model the user wants to use, and a task. Default to a researcher reading the README and setup files in place and reporting a setup gap with file and line evidence, or what works. Offer GitHub PR tracking, Linear, remote access, and a persistent engine service individually when relevant.

## Check current readiness

- Verify macOS, Node 24.x, pnpm, Git, and the project directory. Find the Effort source checkout, its `bin/rex-effort`, and the local app dependencies. Use the [source quickstart](https://github.com/connorbell133/Effort#quickstart) for the foreground launch. If you need the private source, verify GitHub read access to `connorbell133/Effort` before cloning.
- Check `rex version` and query the server without auto-starting it (`rex --autostart=false session list --json`). If the app is open, check **Settings → Setup → Check again** for the live Effort link. Record server reachability and the app link separately.
- Check the chosen harness with `claude --version` and `claude auth status --json`, or `codex --version` and `codex login status`. Setup checks the global default harness. For a custom wrapper, ask how to verify it before executing it. Account and model access can remain unknown after a version or sign-in check.
- Check the requested integrations only. For PRs, verify GitHub identity and access to the selected project repository. Setup counts GitHub toward overall readiness. A local report uses the report finish check and can proceed without GitHub PR access or Linear.
- Report what's verified, the gaps for the chosen path, and the next action. Keep a failed or timed-out probe visible as failed or unknown. In check-only mode, stop after this report.

## Apply approved changes

Before installing, cloning, linking skills, editing PATH or settings, enabling a plugin, opening a service or the app, creating a worktree, or starting an agent, show the exact action, destination and effect. Ask whether to run it, show instructions, or skip. An approval can cover an exact batch. If skipped, continue with the steps that still apply. Choose the agent's permissions with the user before launch. The starter Claude and Codex commands bypass approval prompts, and the starter Codex thread has full filesystem access.

The native Setup actions preview their commands in a terminal and wait for Enter. **Connect Rex** installs a persistent engine service. The standard foreground app connects automatically. Install the Claude plugin before starting a Claude block when recorded chat is part of the exercise.

Direct the user to `claude auth login`, `codex login`, or `gh auth login` in their own terminal or browser. For optional Linear access, use the native password form in **Settings → Setup** and **Save key**. Verify the identity result with credential values redacted. Keep secrets out of commands, prompts, logs, reports, URLs, and configuration. If Keychain access is denied or the engine refresh is pending, describe that state and preserve the saved key.

## Resume and verify

Recheck tools, skill links, and the portfolio each run. Preserve healthy installs and inspect conflicting links. Reuse an active effort after verifying its name, host, and checkout. Ask before creating another if the name is claimed by different work or the session has stopped. Follow an existing matching worker or open its existing report instead of duplicating it.

For an approved first run, open the live orchestrator and send the chosen task. Use the `researcher` profile, the existing directory, and the `report` finish mode for the README exercise. Follow the worker by its full Rex block ID on the Board and open its report from the Inbox. Record the effort, checkout, harness, worker, and one file-and-line finding or evidence the setup path works. Mark the result pending if the report is missing. Completion requires the actual report from the selected checkout.
