//! Which source this preview was built from, and which Effort engine it is reading.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value;

/// The commit `scripts/preview/package.sh` built this binary from, `-dirty` when tracked files had
/// uncommitted changes. `None` for a checkout's own `cargo` build, which does not record it.
pub const PREVIEW_REVISION: Option<&str> = option_env!("EFFORT_SOURCE_REVISION");

/// What an engine was built from: `ping`'s `build`, or its `engine-artifact.json`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Build {
    /// The desktop release it was packaged for.
    pub release: Option<String>,
    pub revision: Option<String>,
}

impl Build {
    fn new(release: &Value, revision: &Value) -> Self {
        let plain = |value: &Value, more: &str| {
            value
                .as_str()
                .filter(|v| (1..=64).contains(&v.len()))
                .filter(|v| {
                    v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || more.contains(b as char))
                })
                .map(str::to_owned)
        };
        Self {
            release: plain(release, ".-+"),
            revision: plain(revision, "-"),
        }
    }
}

/// The local owner this window is connected to, from its discovery reply.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Owner {
    pub pid: Option<u32>,
    /// `None` from an engine released before engines reported it.
    pub build: Option<Build>,
}

impl Owner {
    pub(super) fn reported(ping: &Value) -> Self {
        let build = &ping["build"];
        Self {
            pid: ping["pid"].as_u64().and_then(|pid| pid.try_into().ok()),
            build: build
                .is_object()
                .then(|| Build::new(&build["release"], &build["revision"])),
        }
    }
}

/// What this Mac says about the owner, read off the window's thread for each connection, and again while
/// the owner needs an upgrade: the installed app is what changes then.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Found {
    /// The app the owner runs from, else its command.
    pub path: Option<String>,
    /// The Effort app this preview starts its engine from, and that engine's build on disk.
    pub installed: Option<(PathBuf, Build)>,
}

impl Found {
    pub(super) fn read(pid: Option<u32>, desktop: Option<PathBuf>) -> Self {
        Self {
            path: pid.and_then(command).map(|command| app_path(&command)),
            installed: desktop.map(|contents| {
                let build = installed_build(&contents);
                let app = contents.parent().map(Path::to_path_buf).unwrap_or(contents);
                (app, build)
            }),
        }
    }
}

fn command(pid: u32) -> Option<String> {
    let out = Command::new("ps")
        .args(["-ww", "-o", "command=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    let line = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (out.status.success() && !line.is_empty()).then_some(line)
}

/// `/Applications/Effort.app` from an engine run by that app's own runtime.
fn app_path(command: &str) -> String {
    match command.split_once(".app/Contents/MacOS/") {
        Some((app, _)) => format!("{app}.app"),
        None => command.to_owned(),
    }
}

fn installed_build(contents: &Path) -> Build {
    std::fs::read(contents.join("Resources/engine/node/engine-artifact.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .map(|m| Build::new(&m["desktopRelease"], &m["sourceRevision"]))
        .unwrap_or_default()
}

/// What to do about an engine that lacks what this preview needs.
#[derive(Clone, Debug, PartialEq)]
pub enum Upgrade {
    /// Which Effort is installed is not known yet, so neither is the fix.
    Unknown,
    /// The installed Effort has another, recorded build: only the running engine is old.
    StopOld(Option<u32>),
    /// The installed Effort is itself too old, or was not found.
    Install,
}

impl Upgrade {
    pub(super) fn new(owner: &Owner, found: Option<&Found>) -> Self {
        let Some(found) = found else {
            return Self::Unknown;
        };
        // An app without a recorded commit is from before the engines this preview needs.
        let installed = found
            .installed
            .as_ref()
            .and_then(|(_, build)| build.revision.as_ref());
        let running = owner.build.as_ref().and_then(|b| b.revision.as_ref());
        match installed {
            Some(revision) if Some(revision) != running => Self::StopOld(owner.pid),
            _ => Self::Install,
        }
    }

    /// What is wrong and what fixes it.
    pub fn message(&self) -> String {
        match self {
            Self::Unknown => "The running Effort engine is too old for the preview.".into(),
            Self::StopOld(pid) => format!(
                "An older Effort engine is still running. Stop it{} so the installed Effort can start its own.",
                pid.map_or(String::new(), |pid| format!(" (process {pid})"))
            ),
            Self::Install => format!(
                "This Effort is too old for the preview. Install the Effort build {}.",
                matching_build()
            ),
        }
    }
}

/// Which Effort build goes with this preview, after "the Effort build".
pub fn matching_build() -> String {
    match PREVIEW_REVISION {
        Some(revision) => format!("from commit {}", short(revision)),
        None => "from the same commit as this preview".into(),
    }
}

/// A commit as people quote it, still saying when it is not exactly that commit.
pub fn short(revision: &str) -> String {
    match revision.split_once('-') {
        Some((commit, rest)) => format!("{}-{rest}", &commit[..commit.len().min(12)]),
        None => revision[..revision.len().min(12)].to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn found(revision: Option<&str>) -> Found {
        Found {
            path: None,
            installed: Some((
                "/Applications/Effort.app".into(),
                Build::new(&json!("0.1.3"), &json!(revision)),
            )),
        }
    }

    #[test]
    fn an_owner_is_what_its_discovery_reply_says() {
        let owner =
            Owner::reported(&json!({"pid": 42, "build": {"release": "0.1.3", "revision": A}}));
        assert_eq!(owner.pid, Some(42));
        let build = owner.build.unwrap();
        assert_eq!(build.release.as_deref(), Some("0.1.3"));
        assert_eq!(build.revision.as_deref(), Some(A));
        // rc.3 reports no build; an engine run from source reports an empty one.
        assert_eq!(Owner::reported(&json!({"pid": 42})).build, None);
        assert_eq!(
            Owner::reported(&json!({"build": {}})).build,
            Some(Build::default())
        );
        let odd = Owner::reported(&json!({"pid": -1, "build": {"release": "x\ny", "revision": 5}}));
        assert_eq!((odd.pid, odd.build), (None, Some(Build::default())));
    }

    #[test]
    fn an_old_engine_names_the_fix_that_would_work() {
        let old = Owner {
            pid: Some(42),
            build: None,
        };
        // rc.3 installed and running: another restart changes nothing.
        assert_eq!(Upgrade::new(&old, Some(&found(None))), Upgrade::Install);
        assert_eq!(
            Upgrade::new(&old, Some(&Found::default())),
            Upgrade::Install
        );
        // Before this Mac was asked, no fix is named.
        assert_eq!(Upgrade::new(&old, None), Upgrade::Unknown);
        assert!(!Upgrade::Unknown.message().contains("nstall"));
        assert!(
            Upgrade::Install
                .message()
                .contains("Install the Effort build")
        );
        // A newer Effort was installed over a running engine.
        let stop = Upgrade::new(&old, Some(&found(Some(A))));
        assert_eq!(stop, Upgrade::StopOld(Some(42)));
        assert!(
            stop.message().contains("(process 42)"),
            "{}",
            stop.message()
        );
        // The installed engine itself runs and still lacks something.
        let same = Owner::reported(&json!({"build": {"revision": A}}));
        assert_eq!(Upgrade::new(&same, Some(&found(Some(A)))), Upgrade::Install);
        assert_eq!(
            Upgrade::new(&same, Some(&found(Some(B)))),
            Upgrade::StopOld(None)
        );
    }

    #[test]
    fn a_running_engine_is_named_by_its_app() {
        assert_eq!(
            app_path(
                "/Users/a b/Applications/Effort.app/Contents/MacOS/Effort /Users/a b/Applications/Effort.app/Contents/Resources/bin/rex-effort-engine serve --daemon"
            ),
            "/Users/a b/Applications/Effort.app"
        );
        assert_eq!(app_path("node /src/engine serve"), "node /src/engine serve");
        let this = Found::read(Some(std::process::id()), None);
        assert!(this.path.is_some_and(|path| !path.is_empty()));
        assert_eq!(Found::read(None, None), Found::default());
    }

    #[test]
    fn the_installed_build_is_read_from_its_manifest() {
        let app =
            std::env::temp_dir().join(format!("rune-identity-{}/Effort.app", std::process::id()));
        let engine = app.join("Contents/Resources/engine/node");
        std::fs::create_dir_all(&engine).unwrap();
        let read = || {
            Found::read(None, Some(app.join("Contents")))
                .installed
                .unwrap()
        };
        assert_eq!(read(), (app.clone(), Build::default()));
        let manifest = json!({"desktopRelease": "0.1.3", "sourceRevision": format!("{A}-dirty")});
        std::fs::write(engine.join("engine-artifact.json"), manifest.to_string()).unwrap();
        assert_eq!(read().1.revision, Some(format!("{A}-dirty")));
        std::fs::remove_dir_all(app.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_short_commit_keeps_its_dirty_mark() {
        assert_eq!(short(A), "aaaaaaaaaaaa");
        assert_eq!(short(&format!("{A}-dirty")), "aaaaaaaaaaaa-dirty");
        assert_eq!(short("abc"), "abc");
    }
}
