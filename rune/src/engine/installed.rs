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
        .map(|launcher| {
            (
                launcher.to_string_lossy().into_owned(),
                app_folders(var("EFFORT_RUNE_APPS"), &var("HOME").unwrap_or_default()),
            )
        });
    relay_argv(
        var("REX_EFFORT_ENGINE_EXECUTABLE"),
        var("REX_EFFORT_ENGINE_ENTRY"),
        packaged
            .as_ref()
            .map(|(launcher, apps)| (launcher.as_str(), apps.as_slice())),
    )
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
    let id = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(contents.join("Info.plist"))
        .output()
        .ok()?;
    if !id.status.success() || String::from_utf8_lossy(&id.stdout).trim() != DESKTOP_ID {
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
