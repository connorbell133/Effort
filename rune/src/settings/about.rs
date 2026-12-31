//! Settings → About, which the renderer does not have: the commit this preview was built from and
//! the Effort engine it is reading. Two builds of the preview look the same without it.

use rune::{El, LiveRegion, row, text};

use crate::Shell;
use crate::engine::identity::{PREVIEW_REVISION, short};
use crate::settings::view::{group, setting_row};
use crate::theme::{Palette, SM};

/// The page in `SettingsPageContainer`'s column.
pub fn page(s: &Shell, body: El, p: &Palette) -> El {
    body.child(preview(p)).child(engine(s, p))
}

fn preview(p: &Palette) -> El {
    let (commit, detail) = match PREVIEW_REVISION {
        Some(revision) if revision.ends_with("-dirty") => (
            revision.to_owned(),
            "Built with uncommitted changes, so this commit does not fully describe it.",
        ),
        Some(revision) => (
            revision.to_owned(),
            "The source this app was packaged from.",
        ),
        None => (
            "Not recorded".to_owned(),
            "A checkout's own build. Package it with rune/scripts/preview/package.sh to record its commit.",
        ),
    };
    group(
        "about-preview",
        "This preview",
        "Give this commit and the engine's when you report a problem.",
        vec![fact("about-preview-commit", "Commit", commit, detail, p)],
        p,
    )
}

fn engine(s: &Shell, p: &Palette) -> El {
    let client = s.live.as_ref().map(|live| &live.client);
    let owner = client.and_then(|client| client.owner());
    let found = client.and_then(|client| client.owner_found());
    let mut rows = vec![];
    match owner {
        None => rows.push(fact(
            "about-engine-status",
            "Status",
            "Not connected".into(),
            "No Effort engine on this Mac is answering this window.",
            p,
        )),
        Some(owner) => {
            let build = owner.build.clone().unwrap_or_default();
            let upgrade = client.and_then(|client| client.local_owner_upgrade());
            rows.push(fact(
                "about-engine-status",
                "Status",
                upgrade.map_or("Has everything this preview uses".into(), |u| u.message()),
                "",
                p,
            ));
            rows.push(fact(
                "about-engine-commit",
                "Commit",
                build.revision.unwrap_or("Not reported".into()),
                "What the running engine says it was built from. Released engines up to 0.1.4-rc.3 do not say.",
                p,
            ));
            rows.push(fact(
                "about-engine-version",
                "Version",
                build.release.unwrap_or("Not reported".into()),
                "",
                p,
            ));
            let path = found.and_then(|found| found.path.clone());
            rows.push(fact(
                "about-engine-path",
                "Running from",
                match (path, owner.pid) {
                    (Some(path), Some(pid)) => format!("{path} (process {pid})"),
                    _ => "Not known".into(),
                },
                "",
                p,
            ));
        }
    }
    // Only when it differs from what is running: the engine outlives the app it came from.
    let running = owner.and_then(|owner| owner.build.as_ref());
    if let Some((app, build)) = found.and_then(|found| found.installed.as_ref())
        && Some(build) != running
    {
        let name = match (&build.release, &build.revision) {
            (Some(release), Some(revision)) => format!("{release}, commit {}", short(revision)),
            (Some(release), None) => release.clone(),
            (None, Some(revision)) => format!("commit {}", short(revision)),
            (None, None) => "unknown build".into(),
        };
        rows.push(fact(
            "about-engine-installed",
            "Installed Effort",
            format!("{} ({name})", app.display()),
            "This preview starts its engine from here when none is running.",
            p,
        ));
    }
    group(
        "about-engine",
        "Effort engine on this Mac",
        "The running engine this window reads and writes through.",
        rows,
        p,
    )
}

/// A row whose value can be selected and copied, named in full for accessibility.
fn fact(key: &str, title: &str, value: String, detail: &str, p: &Palette) -> El {
    let shown = text(value.clone())
        .key(key.to_owned())
        .role("status")
        .label(format!("{title}: {value}"))
        .live_region(LiveRegion::Polite)
        .selectable(true)
        .wrap()
        .font(SM)
        .color(p.fg);
    setting_row(
        format!("{key}-row"),
        title,
        detail,
        Some(shown),
        row(),
        None,
        p,
    )
}
