//! How the relay to this Mac's engine is started, from a checkout or from the packaged app.

use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::channel;
use std::thread;
use std::time::Duration;

/// The packaged app's first argument when it runs itself to start the relay.
pub const RELAY_FLAG: &str = "--engine-relay";
const DESKTOP_ID: &str = "com.connorbell133.effort";
/// The desktop's limit for the same login-shell lookup.
const SHELL_LIMIT: Duration = Duration::from_secs(10);

/// Whether this executable runs from an app bundle, which is how the preview is installed.
pub fn bundled() -> bool {
    std::env::current_exe().is_ok_and(|exe| exe.to_string_lossy().contains(".app/Contents/MacOS/"))
}

/// Hosts besides `local` for a staged proof from a checkout: `EFFORT_RUNE_HOSTS` maps each name to
/// its relay's argv, `{"studio": ["/stage/engine-studio"]}`. The packaged app never reads it.
pub fn staged_hosts(raw: Option<String>) -> Vec<(String, Vec<String>)> {
    let Some(raw) = raw.filter(|_| !bundled()) else {
        return Vec::new();
    };
    match serde_json::from_str::<std::collections::BTreeMap<String, Vec<String>>>(&raw) {
        Ok(hosts) => hosts
            .into_iter()
            .filter(|(host, argv)| host != "local" && !argv.is_empty())
            .collect(),
        Err(error) => {
            eprintln!("EFFORT_RUNE_HOSTS is not a map of host to relay argv: {error}");
            Vec::new()
        }
    }
}

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/// The desktop's executable order: an explicit executable, an explicit Node entry, then PATH.
/// The packaged app looks for the installed Effort app's engine before PATH.
pub fn installed_relay() -> Vec<String> {
    let packaged = bundled()
        .then(|| std::env::current_exe().ok())
        .flatten()
        .map(|launcher| (launcher.to_string_lossy().into_owned(), desktop_folders()));
    relay_argv(
        var("REX_EFFORT_ENGINE_EXECUTABLE"),
        var("REX_EFFORT_ENGINE_ENTRY"),
        packaged
            .as_ref()
            .map(|(launcher, apps)| (launcher.as_str(), apps.as_slice())),
    )
}

/// The live terminal's helper (`scripts/terminal/bridge.mjs`). From a checkout Node runs it. The
/// packaged app runs its bundled copy, with Ghostty's wasm beside it (`Resources/terminal/`), with
/// the installed Effort app's runtime, as it runs host relays. `None` when either is missing.
pub fn terminal_helper() -> Option<Vec<String>> {
    if !bundled() {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/terminal/bridge.mjs");
        return Some(vec!["node".into(), script.to_string_lossy().into_owned()]);
    }
    let macos = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let helper = bundled_terminal(&macos.join("../Resources/terminal"), &desktop_folders());
    if helper.is_none() {
        eprintln!("This Effort install cannot attach to Rex terminals.");
    }
    helper
}

fn bundled_terminal(folder: &Path, apps: &[PathBuf]) -> Option<Vec<String>> {
    let files = ["bridge.mjs", "ghostty-vt.wasm", "ghostty-callbacks.wasm"];
    if !files.iter().all(|f| folder.join(f).is_file()) {
        return None;
    }
    bundled_node_helper(&folder.join("bridge.mjs"), apps)
}

/// Open in Rex uses a private one-shot helper and the same installed runtime as the terminal.
pub fn worker_actions_helper() -> Option<Vec<String>> {
    if !bundled() {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/worker-actions/main.ts");
        return script
            .is_file()
            .then(|| vec!["node".into(), script.to_string_lossy().into_owned()]);
    }
    let macos = std::env::current_exe().ok()?.parent()?.to_path_buf();
    bundled_node_helper(
        &macos.join("../Resources/worker-actions/bridge.mjs"),
        &desktop_folders(),
    )
}

fn bundled_node_helper(entry: &Path, apps: &[PathBuf]) -> Option<Vec<String>> {
    if !entry.is_file() {
        return None;
    }
    let mut runtime = apps
        .iter()
        .find_map(|apps| desktop_engine(&apps.join("Effort.app/Contents")))?;
    runtime.pop(); // the engine's entry: the same runtime runs the helper
    runtime.push(entry.to_string_lossy().into_owned());
    Some(runtime)
}

/// The `Contents` of the Effort app the packaged preview starts its engine from. `None` from a checkout,
/// or when the environment names another engine.
pub fn desktop_app() -> Option<PathBuf> {
    let named = ["REX_EFFORT_ENGINE_EXECUTABLE", "REX_EFFORT_ENGINE_ENTRY"];
    if !bundled() || named.iter().any(|name| var(name).is_some()) {
        return None;
    }
    desktop_folders()
        .into_iter()
        .map(|apps| apps.join("Effort.app/Contents"))
        .find(|contents| desktop_engine(contents).is_some())
}

/// Find the script and matching gateway used for peer relays.
pub fn host_relay() -> Option<HostRelay> {
    let home = var("HOME").unwrap_or_default();
    let launcher = std::env::current_exe().ok()?;
    let relay = if bundled() {
        launcher
            .parent()
            .map(|macos| macos.join("../Resources/host-relay.mjs"))
            .zip(
                app_folders(var("EFFORT_RUNE_APPS"), &home)
                    .iter()
                    .find_map(|apps| {
                        let contents = apps.join("Effort.app/Contents");
                        let mut node = desktop_engine(&contents)?;
                        let gateway = contents.join("Resources/node_modules/@effort/gateway");
                        if !reaches_hosts(&gateway) {
                            return None;
                        }
                        let version = plist_value(&contents, "CFBundleShortVersionString")?;
                        node.pop(); // the engine's entry: the same runtime runs the relay
                        Some((node, gateway, version))
                    }),
            )
            .map(|(script, (node, gateway, version))| {
                let launch = [launcher.to_string_lossy().into_owned(), RELAY_FLAG.into()];
                (
                    launch.into_iter().chain(node).collect(),
                    script,
                    gateway,
                    version,
                )
            })
    } else {
        let checkout = Path::new(env!("CARGO_MANIFEST_DIR"));
        Some((
            vec!["node".into()],
            checkout.join("relay/host-relay.mjs"),
            checkout.join("../packages/gateway"),
            String::new(),
        ))
    };
    let (node, script, gateway, version) = relay?;
    HostRelay::new(node, &script, &gateway, &version)
}

pub struct HostRelay {
    prefix: Vec<String>,
    version: String,
    committed_helper: bool,
}

impl HostRelay {
    fn new(mut node: Vec<String>, script: &Path, gateway: &Path, version: &str) -> Option<Self> {
        if !script.is_file() || !reaches_hosts(gateway) {
            return None;
        }
        node.extend([script, gateway].map(|path| path.to_string_lossy().into_owned()));
        Some(Self {
            prefix: node,
            version: version.into(),
            committed_helper: gateway.join("dist/committedConnections.js").is_file(),
        })
    }

    #[cfg(test)]
    pub(super) fn fixture(committed_helper: bool) -> Self {
        Self {
            prefix: vec![
                "/bin/sh".into(),
                "-c".into(),
                r#"printf '{"connectionStatus":{"state":"up"}}
'; exec /bin/cat"#
                    .into(),
                "test-peer".into(),
            ],
            version: "fixture".into(),
            committed_helper,
        }
    }

    pub(super) fn supports_committed(&self) -> bool {
        self.committed_helper
    }

    pub fn legacy_argv(&self, name: &str) -> Vec<String> {
        let mut argv = self.prefix.clone();
        argv.extend([name.to_owned(), self.version.clone()]);
        argv
    }

    pub fn committed_argv(
        &self,
        name: &str,
        selector: &super::connections::Selector,
    ) -> Option<Vec<String>> {
        if !self.committed_helper || selector.revision == 0 {
            return None;
        }
        let mut argv = self.legacy_argv(name);
        argv.extend([
            "--committed".into(),
            selector.owner_id.clone(),
            selector.revision.to_string(),
        ]);
        Some(argv)
    }
}

pub fn legacy_host_names() -> Vec<String> {
    let home = var("HOME").unwrap_or_default();
    host_names(&effort_home(var("REX_EFFORT_HOME"), &home))
}

/// The gateway options `host-relay.mjs` relies on: ids and replies forwarded as they are, and a reply
/// that may have been lost reported as uncertain. A gateway without them would ignore them silently.
const RELAY_OPTIONS: [&str; 3] = ["forwardArgs", "forwardResult", "preserveUncertainty"];

/// Whether an app's own gateway takes the relay's options. An older app keeps This Mac only. The app's
/// version cannot say: a build from `main` carries the last release's version until the next one.
fn reaches_hosts(gateway: &Path) -> bool {
    std::fs::read_to_string(gateway.join("dist/peers.js"))
        .is_ok_and(|code| RELAY_OPTIONS.iter().all(|option| code.contains(option)))
}

fn effort_home(only: Option<String>, home: &str) -> PathBuf {
    match only {
        Some(folder) => match folder.strip_prefix("~/") {
            Some(rest) => Path::new(home).join(rest),
            None => folder.into(),
        },
        None => Path::new(home).join(".rex-effort"),
    }
}

/// The connection names in `burst.json`, by the gateway's `validHostName`: they become UI ids.
/// The relay checks each address and reads the password itself; neither is read here.
fn host_names(effort_home: &Path) -> Vec<String> {
    if !matches!(
        std::fs::symlink_metadata(effort_home.join("host-connections.v1.json")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound
    ) {
        return vec![];
    }
    let Ok(raw) = std::fs::read(effort_home.join("burst.json")) else {
        return vec![];
    };
    let Ok(settings) = serde_json::from_slice::<serde_json::Value>(&raw) else {
        eprintln!("burst.json is not JSON; showing This Mac only.");
        return vec![];
    };
    let hosts = settings["hosts"].as_object();
    hosts.map_or(vec![], |hosts| {
        hosts
            .keys()
            .filter(|name| super::connections::valid_name(name))
            .cloned()
            .collect()
    })
}

/// The folders that may hold `Effort.app`, as the packaged app looks for its engine.
pub fn desktop_folders() -> Vec<PathBuf> {
    app_folders(var("EFFORT_RUNE_APPS"), &var("HOME").unwrap_or_default())
}

/// Whether an app's `Contents` is the Effort desktop app's own identity.
pub fn is_desktop(contents: &Path) -> bool {
    plist_value(contents, "CFBundleIdentifier").as_deref() == Some(DESKTOP_ID)
}

/// Where `Effort.app` is looked for. `EFFORT_RUNE_APPS` names the only folder instead, so a check
/// can point the preview at a controlled app without writing to anyone's Applications.
fn app_folders(only: Option<String>, home: &str) -> Vec<PathBuf> {
    match only {
        Some(folder) => vec![folder.into()],
        None => vec![Path::new(home).join("Applications"), "/Applications".into()],
    }
}

/// `packaged` is the app's own executable and the folders that may hold `Effort.app`.
fn relay_argv(
    executable: Option<String>,
    entry: Option<String>,
    packaged: Option<(&str, &[PathBuf])>,
) -> Vec<String> {
    let mut argv = match (executable, entry) {
        (Some(executable), _) => vec![executable],
        (None, Some(entry)) => vec!["node".into(), entry],
        (None, None) => packaged
            .into_iter()
            .flat_map(|(_, apps)| apps)
            .find_map(|apps| desktop_engine(&apps.join("Effort.app/Contents")))
            .unwrap_or_else(|| vec!["rex-effort-engine".into()]),
    };
    argv.extend(["serve", "--connect"].map(String::from));
    if let Some((launcher, _)) = packaged {
        argv.splice(0..0, [launcher, RELAY_FLAG].map(String::from));
    }
    argv
}

/// The engine bundled in the Effort desktop app, run by that app's own runtime, so no Node is
/// needed. An app of another identity is left alone.
fn desktop_engine(contents: &Path) -> Option<Vec<String>> {
    let runtime = contents.join("MacOS/Effort");
    let entry = contents.join("Resources/bin/rex-effort-engine");
    if !runtime.is_file() || !entry.is_file() {
        return None;
    }
    if !is_desktop(contents) {
        eprintln!("{}: not the Effort desktop app", contents.display());
        return None;
    }
    Some(vec![
        "/usr/bin/env".into(),
        "ELECTRON_RUN_AS_NODE=1".into(),
        runtime.to_string_lossy().into_owned(),
        entry.to_string_lossy().into_owned(),
    ])
}

fn plist_value(contents: &Path, key: &str) -> Option<String> {
    let out = Command::new("/usr/bin/plutil")
        .args(["-extract", key, "raw", "-o", "-"])
        .arg(contents.join("Info.plist"))
        .output()
        .ok()?;
    (out.status.success()).then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// Finder starts an app with launchd's bare PATH, and the owner the relay may start needs `rex`,
/// `gh` and `git`. So the relay runs under the login shell's PATH, as the desktop's does. This
/// replaces the process, so whoever stops it stops the relay.
pub fn run_relay(argv: Vec<OsString>) {
    let Some((program, args)) = argv.split_first() else {
        return;
    };
    let path = relay_path(
        &var("PATH").unwrap_or_default(),
        &var("HOME").unwrap_or_default(),
        var("SHELL").as_deref().unwrap_or("/bin/zsh").as_ref(),
        SHELL_LIMIT,
    );
    let error = Command::new(program).args(args).env("PATH", path).exec();
    eprintln!("could not start {}: {error}", program.to_string_lossy());
    std::process::exit(127);
}

/// The inherited PATH, then the login shell's, or the usual folders when the shell gives none.
fn relay_path(inherited: &str, home: &str, shell: &OsStr, limit: Duration) -> String {
    let login = login_path(shell, limit)
        .unwrap_or_else(|| format!("{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin"));
    let rex = format!(
        "{home}/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS"
    );
    let mut dirs: Vec<&str> = vec![];
    for dir in inherited.split(':').chain(login.split(':')).chain([&*rex]) {
        if dir.starts_with('/') && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs.join(":")
}

/// Waits for the answer, not for the shell: a startup script may never return or may leave a
/// process holding the pipe. Whatever is left of the shell's process group is then killed.
fn login_path(shell: &OsStr, limit: Duration) -> Option<String> {
    let mut child = Command::new(shell)
        .args(["-ilc", r#"printf '\n__PATH__%s\n' "$PATH""#])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .ok()?;
    let lines = BufReader::new(child.stdout.take()?).lines();
    let (send, answer) = channel();
    thread::spawn(move || {
        let found = lines
            .map_while(Result::ok)
            .find_map(|line| line.strip_prefix("__PATH__").map(String::from));
        let _ = send.send(found);
    });
    let path = answer.recv_timeout(limit).ok().flatten();
    let _ = Command::new("/bin/kill")
        .args(["-KILL", "--", &format!("-{}", child.id())])
        .stderr(Stdio::null())
        .status();
    let _ = child.wait();
    path
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::time::Instant;

    fn script(path: &Path, body: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn app(apps: &Path, id: &str) -> PathBuf {
        let contents = apps.join("Effort.app/Contents");
        script(&contents.join("MacOS/Effort"), "");
        script(&contents.join("Resources/bin/rex-effort-engine"), "");
        std::fs::write(
            contents.join("Info.plist"),
            format!("<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>{id}</string></dict></plist>"),
        )
        .unwrap();
        contents
    }

    fn scratch(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("rune-{name}-{}", std::process::id()))
    }

    #[test]
    fn a_staged_proof_adds_hosts_but_never_replaces_local() {
        let hosts = staged_hosts(Some(
            r#"{"studio": ["/s/engine"], "local": ["x"], "empty": []}"#.into(),
        ));
        assert_eq!(
            hosts,
            [("studio".to_string(), vec!["/s/engine".to_string()])]
        );
        assert!(staged_hosts(Some("not json".into())).is_empty());
        assert!(staged_hosts(None).is_empty());
    }

    #[test]
    fn the_packaged_terminal_helper_needs_its_files_and_the_desktop_runtime() {
        let root = scratch("terminal helper");
        let folder = root.join("Preview.app/Contents/Resources/terminal");
        app(&root.join("other"), "com.example.effort");
        let contents = app(&root.join("real"), DESKTOP_ID);
        std::fs::create_dir_all(&folder).unwrap();
        let apps = [root.join("other"), root.join("real")];
        let files = ["bridge.mjs", "ghostty-vt.wasm", "ghostty-callbacks.wasm"];
        for (i, file) in files.iter().enumerate() {
            assert_eq!(bundled_terminal(&folder, &apps), None, "{i} files");
            std::fs::write(folder.join(file), "").unwrap();
        }
        assert_eq!(
            bundled_terminal(&folder, &apps).unwrap(),
            [
                "/usr/bin/env",
                "ELECTRON_RUN_AS_NODE=1",
                &contents.join("MacOS/Effort").to_string_lossy(),
                &folder.join("bridge.mjs").to_string_lossy(),
            ]
        );
        // Another app's identity is never the runtime.
        assert_eq!(bundled_terminal(&folder, &apps[..1]), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn worker_actions_helper_requires_the_exact_packaged_entry_and_desktop_identity() {
        let root = scratch("worker actions helper");
        let folder = root.join("Preview.app/Contents/Resources/worker-actions");
        let entry = folder.join("bridge.mjs");
        app(&root.join("other"), "com.example.effort");
        let contents = app(&root.join("real"), DESKTOP_ID);
        let apps = [root.join("other"), root.join("real")];
        std::fs::create_dir_all(&folder).unwrap();
        assert!(bundled_node_helper(&entry, &apps).is_none());
        std::fs::write(&entry, "").unwrap();
        assert!(bundled_node_helper(&entry, &apps[..1]).is_none());
        assert_eq!(
            bundled_node_helper(&entry, &apps).unwrap(),
            [
                "/usr/bin/env",
                "ELECTRON_RUN_AS_NODE=1",
                &contents.join("MacOS/Effort").to_string_lossy(),
                &entry.to_string_lossy()
            ]
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_packaged_app_starts_only_the_real_desktop_engine() {
        let root = scratch("apps dir");
        app(&root.join("other"), "com.example.effort");
        let contents = app(&root.join("real"), DESKTOP_ID);
        let apps = [root.join("missing"), root.join("other"), root.join("real")];
        let relay = |executable: Option<String>, apps: &[PathBuf]| {
            relay_argv(executable, None, Some(("/rune", apps)))
        };

        assert_eq!(
            relay(None, &apps),
            [
                "/rune",
                RELAY_FLAG,
                "/usr/bin/env",
                "ELECTRON_RUN_AS_NODE=1",
                &contents.join("MacOS/Effort").to_string_lossy(),
                &contents
                    .join("Resources/bin/rex-effort-engine")
                    .to_string_lossy(),
                "serve",
                "--connect"
            ]
        );
        assert_eq!(
            relay(None, &apps[..2])[2..],
            ["rex-effort-engine", "serve", "--connect"]
        );
        assert_eq!(
            relay(Some("/x/engine".into()), &apps)[2..],
            ["/x/engine", "serve", "--connect"]
        );
        assert_eq!(
            relay_argv(None, None, None),
            ["rex-effort-engine", "serve", "--connect"]
        );
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(
            app_folders(None, "/h"),
            [PathBuf::from("/h/Applications"), "/Applications".into()]
        );
        assert_eq!(app_folders(Some("/x".into()), "/h"), [PathBuf::from("/x")]);
    }

    #[test]
    fn provisioned_owner_disables_legacy_host_discovery() {
        let home = scratch("private-connections");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(
            home.join("burst.json"),
            r#"{"hosts":{"studio":"https://s.ts.net"}}"#,
        )
        .unwrap();
        assert_eq!(host_names(&home), ["studio"]);
        std::fs::write(home.join("host-connections.v1.json"), "{}").unwrap();
        assert!(host_names(&home).is_empty());
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn configured_hosts_get_a_relay_only_over_an_install_that_has_the_gateway() {
        let root = scratch("connections");
        let home = effort_home(Some("~/effort".into()), &root.to_string_lossy());
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(
            home.join("burst.json"),
            r#"{"hosts":{"studio":"https://s.ts.net","local":"x","Bad Name":"x","-a":"x"}}"#,
        )
        .unwrap();
        assert_eq!(host_names(&home), ["studio"]);
        assert!(host_names(&root.join("none")).is_empty());

        let (script, gateway) = (root.join("relay.mjs"), root.join("gateway"));
        std::fs::write(&script, "").unwrap();
        let launcher = || HostRelay::new(vec!["node".into()], &script, &gateway, "0.1.4");
        assert!(launcher().is_none(), "an app from before the gateway");
        std::fs::create_dir_all(gateway.join("dist")).unwrap();
        // 0.1.3 and earlier: the gateway is there, but would drop what the relay asks of it.
        for old in ["", "this.opts.forwardArgs; this.opts.forwardResult"] {
            std::fs::write(gateway.join("dist/peers.js"), old).unwrap();
            assert!(launcher().is_none(), "{old:?}");
        }
        // The checkout's own gateway source: what the next app will carry, whatever its version says.
        let current = include_str!("../../../packages/gateway/src/peers.ts");
        std::fs::write(gateway.join("dist/peers.js"), current).unwrap();
        let legacy = launcher().unwrap();
        let argv = [
            "node".into(),
            script.to_string_lossy().into_owned(),
            gateway.to_string_lossy().into_owned(),
            "studio".into(),
            "0.1.4".into(),
        ];
        assert_eq!(legacy.legacy_argv("studio"), argv);
        let selector = super::super::connections::Selector {
            owner_id: "11111111-1111-4111-8111-111111111111".into(),
            revision: 7,
        };
        assert!(legacy.committed_argv("studio", &selector).is_none());
        std::fs::write(gateway.join("dist/committedConnections.js"), "").unwrap();
        let committed = launcher()
            .unwrap()
            .committed_argv("studio", &selector)
            .unwrap();
        assert_eq!(committed[..5], argv);
        assert_eq!(committed[5..], ["--committed", &selector.owner_id, "7"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_login_path_is_read_past_noise_and_a_held_shell_is_given_up_on() {
        let root = scratch("shells");
        let shell = root.join("shell");
        script(
            &shell,
            "echo noise; printf '\\n__PATH__/from/login:relative:/usr/bin\\n'; sleep 30",
        );
        let limit = Duration::from_secs(5);
        let started = Instant::now();
        let path = relay_path("/usr/bin", "/h", shell.as_os_str(), limit);
        assert!(
            path.starts_with("/usr/bin:/from/login:/h/Library/"),
            "{path}"
        );
        assert!(started.elapsed() < limit, "waited for the shell to exit");

        script(&shell, "sleep 30");
        let started = Instant::now();
        let limit = Duration::from_millis(300);
        let path = relay_path("/usr/bin", "/h", shell.as_os_str(), limit);
        assert!(
            path.starts_with("/usr/bin:/h/.local/bin:/opt/homebrew/bin:/usr/local/bin:/h/Library/"),
            "{path}"
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        std::fs::remove_dir_all(root).unwrap();
    }
}
