//! Settings → Archived: when the page counts as loaded, the renderer's date and monogram colour,
//! then the page in the window against stand-in hosts (`tests/fixtures/rune/settings/
//! archived-relay.py`), driven by accessibility ID as an agent would.

use rune::Runtime;
use rune::a11y::Action;
use serde_json::Value;

use super::view::{effort_icon_color, format_local, icon_color, when};
use super::*;
use crate::model::{Selection, Target};
use crate::settings::HEADING;
use crate::tests::{act, has_state, node, pump, read, rect, tree, window_sized};

fn listing(host: &str, name: &str, effort: bool) -> Listing {
    Listing {
        host: host.into(),
        name: name.into(),
        label: name.into(),
        effort,
        project: None,
        project_name: None,
        last_activity: None,
        project_lead: false,
        project_lead_generation: 0,
        signals: Default::default(),
        live: true,
    }
}

fn block(id: &str) -> ArchivedBlock {
    ArchivedBlock {
        id: id.into(),
        name: id.into(),
        role: "agent".into(),
        profile: None,
        task: String::new(),
        report: None,
        prs: vec![],
        closed_at: "2026-12-13T10:00:00Z".into(),
        transcript: false,
        screen: false,
    }
}

/// The renderer loads every effort's archive before it shows one, leaves plain sessions out,
/// drops empty archives and keeps each host's portfolio order, local first then the configured
/// inventory, regardless of the order in which hosts replied.
#[test]
fn the_page_shows_archives_once_every_effort_has_answered() {
    let efforts = [
        listing("studio", "Atlas", true),
        listing("zeta", "Atlas", true),
        listing("local", "scratch", false),
        listing("local", "Atlas", true),
        listing("local", "Other", true),
        listing("local", "Beacon", true),
    ];
    let hosts = [
        ("local".into(), HostState::Available),
        ("zeta".into(), HostState::Available),
        ("studio".into(), HostState::Available),
    ];
    let mut page = Page::default();
    assert!(
        page.groups(&efforts, &hosts).is_none(),
        "nothing answered yet"
    );
    page.answered("local", "Atlas", vec![block("b")]);
    page.answered("local", "Other", vec![block("b")]);
    page.answered("local", "Beacon", vec![]);
    page.answered("zeta", "Atlas", vec![block("b")]);
    assert!(
        page.groups(&efforts, &hosts).is_none(),
        "studio's Atlas has not answered"
    );
    page.answered("studio", "Atlas", vec![block("b")]);
    let groups = page.groups(&efforts, &hosts).unwrap();
    let shown: Vec<_> = groups
        .iter()
        .map(|(e, b)| (e.host.as_str(), e.name.as_str(), b.len()))
        .collect();
    assert_eq!(
        shown,
        [
            ("local", "Atlas", 1),
            ("local", "Other", 1),
            ("zeta", "Atlas", 1),
            ("studio", "Atlas", 1)
        ]
    );
    assert_eq!(
        Page::default().groups(&[], &hosts).unwrap().len(),
        0,
        "no effort: empty"
    );

    // A host that comes back is read again, and loads until it answers.
    page.forget("studio");
    assert!(page.groups(&efforts, &hosts).is_none());
}

/// `toLocaleString([], { dateStyle: "medium", timeStyle: "short" })` in en-US.
#[test]
fn closed_times_read_as_the_renderer_writes_them() {
    let at = |iso: &str, offset: i32| {
        format_local(rune::LocalTime::at_offset(
            crate::operator::iso_ms(iso).unwrap() as i64,
            offset,
        ))
    };
    assert_eq!(at("2026-12-13T10:00:00Z", 0), "Dec 13, 2026, 10:00 AM");
    assert_eq!(at("2026-12-13T00:05:00Z", 0), "Dec 13, 2026, 12:05 AM");
    assert_eq!(at("2026-12-13T12:30:00Z", 0), "Dec 13, 2026, 12:30 PM");
    // On a Mac eight hours behind UTC it is the evening before.
    assert_eq!(
        at("2026-12-13T05:07:00Z", -8 * 3600),
        "Dec 12, 2026, 9:07 PM"
    );
    assert_eq!(when("yesterday"), "yesterday", "unreadable: as sent");
}

/// `effortIconColor`, against values the renderer's function gives for these names.
#[test]
fn an_effort_takes_the_renderers_monogram_colour() {
    let green = (
        rune::oklch(0.627, 0.194, 149.214),
        rune::oklch(0.792, 0.209, 151.711),
    );
    let orange = (
        rune::oklch(0.646, 0.222, 41.116),
        rune::oklch(0.75, 0.183, 55.934),
    );
    let yellow = rune::oklch(0.681, 0.162, 75.834);
    assert_eq!(
        (icon_color("Atlas", false), icon_color("Atlas", true)),
        green
    );
    assert_eq!(
        (icon_color("Beacon", false), icon_color("Beacon", true)),
        orange
    );
    // A character outside the BMP hashes by its lead surrogate, as `charCodeAt(0)` does.
    assert_eq!(icon_color("😀x", false), yellow);
    let local = listing("local", "Atlas", true);
    let studio = listing("studio", "Atlas", true);
    let sky = (
        rune::oklch(0.588, 0.158, 241.966),
        rune::oklch(0.746, 0.16, 232.661),
    );
    assert_eq!(
        (
            effort_icon_color(&local, false),
            effort_icon_color(&local, true)
        ),
        green
    );
    assert_eq!(
        (
            effort_icon_color(&studio, false),
            effort_icon_color(&studio, true)
        ),
        sky
    );
}

// ---- The window --------------------------------------------------------------------------

const RELAY: &str = include_str!("../../../../tests/fixtures/rune/settings/archived-relay.py");

fn log(name: &str) -> std::path::PathBuf {
    let log = std::env::temp_dir().join(format!("rune-archived-{name}-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    log
}

fn requests(log: &std::path::Path) -> Vec<(String, String, Value)> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .map(|line| {
            let mut parts = line.splitn(3, ' ');
            let (host, op) = (parts.next().unwrap(), parts.next().unwrap());
            (
                host.into(),
                op.into(),
                serde_json::from_str(parts.next().unwrap()).unwrap(),
            )
        })
        .collect()
}

/// A window on two hosts, each a relay in `modes`, once both list their efforts.
fn connected(log: &std::path::Path, modes: [&str; 2]) -> Runtime<Shell> {
    let relay = |host: &str, mode: &str| {
        ["python3", "-c", RELAY, log.to_str().unwrap(), host, mode]
            .map(String::from)
            .to_vec()
    };
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![
                ("local".into(), relay("local", modes[0])),
                ("studio".into(), relay("studio", modes[1])),
            ],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    pump(&mut rt, "both namesakes", |n| {
        node(n, &Target::session("local", "Atlas").key("session")).is_some()
            && node(n, &Target::session("studio", "Atlas").key("session")).is_some()
    });
    rt
}

fn description(nodes: &[Value], key: &str) -> String {
    node(nodes, key).expect(key)["description"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

/// Each effort's archive is read from its own host, plain sessions never; the page groups the
/// blocks by effort with namesakes apart, says which effort's session is gone, and each row's
/// controls are keyed by host, effort and block, named and described. Nothing is written and
/// the conversation's selection is untouched; Escape returns to it.
#[test]
fn every_effort_archive_is_read_from_its_own_host_and_grouped() {
    let log = log("full");
    let release = log.with_extension("release");
    let _ = std::fs::remove_file(&release);
    let mut rt = connected(&log, ["held", "full"]);
    let selected = read(&mut rt, |s| s.nav.selection.clone());
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-archived", Action::Click);
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, HEADING).unwrap()["name"], "Archived");
    let nav = node(&nodes, "settings-section-archived").unwrap();
    assert!(has_state(&nav, "focused") && !has_state(&nav, "disabled"));
    // Asked, not answered yet.
    let loading = node(&nodes, "archived-loading").expect("the loading row");
    assert_eq!(loading["role"], "status");
    assert_eq!(loading["name"], "Loading archived blocks");
    std::fs::write(&release, "release").unwrap();

    let atlas = Target::session("local", "Atlas");
    let beacon = Target::session("local", "Beacon");
    let studio = Target::session("studio", "Atlas");
    pump(&mut rt, "the archives", |n| {
        node(n, &atlas.key("archived-effort")).is_some()
    });
    let mut asked: Vec<_> = requests(&log)
        .into_iter()
        .filter(|(_, op, _)| op == "archived")
        .map(|(host, _, params)| (host, params["effort"].as_str().unwrap().to_owned()))
        .collect();
    asked.sort();
    let pair = |h: &str, e: &str| (h.to_owned(), e.to_owned());
    assert_eq!(
        asked,
        [
            pair("local", "Atlas"),
            pair("local", "Beacon"),
            pair("studio", "Atlas")
        ],
        "once each, on its own host, and never the plain session"
    );
    assert!(
        requests(&log)
            .iter()
            .all(|(_, op, _)| ["ping", "portfolio", "board", "archived"].contains(&op.as_str())),
        "the page only reads"
    );

    let nodes = tree(&rt);
    assert!(node(&nodes, "archived-loading").is_none());
    for (group, name) in [
        (&atlas, "Atlas lead"),
        (&studio, "Atlas lead"),
        (&beacon, "Beacon (closed)"),
    ] {
        let n = node(&nodes, &group.key("archived-effort")).unwrap();
        assert_eq!(
            (n["role"].as_str(), n["name"].as_str()),
            (Some("group"), Some(name))
        );
    }

    // The same block ID in two namesake efforts: two rows, each its own host's.
    let helper = Target::worker("local", "Atlas", "block:helper");
    let twin = Target::worker("studio", "Atlas", "block:helper");
    let shell = Target::worker("local", "Atlas", "block:shell");
    assert_eq!(
        node(&nodes, &helper.key("archived-meta")).unwrap()["name"],
        format!(
            "ui · Closed {} · Port the archive page",
            when("2026-12-13T10:00:00Z")
        )
    );
    assert_eq!(
        node(&nodes, &twin.key("archived-meta")).unwrap()["name"],
        format!("agent · Closed {}", when("2026-12-13T10:00:00Z")),
        "no profile: its role, and no task"
    );
    assert_eq!(
        node(&nodes, &shell.key("archived-meta")).unwrap()["name"],
        format!("shell · Closed {}", when("2026-12-12T21:05:00Z"))
    );

    let report = node(&nodes, &helper.key("archived-report")).unwrap();
    assert_eq!(
        (report["role"].as_str(), report["name"].as_str()),
        (Some("link"), Some("Report of helper"))
    );
    assert!(
        description(&nodes, &helper.key("archived-report"))
            .contains("helper in effort Atlas on host local")
    );
    assert!(node(&nodes, &twin.key("archived-report")).is_none());

    // The PRs are keyed by repository and number: #12 in two repositories is two links, each
    // named and described as its own, and the same PR listed twice is one.
    let pr_on = |target: &Target, repo: &str, n: u64| {
        super::view::pr_key(
            target,
            &crate::engine::ArchivedPr {
                repo: repo.into(),
                n,
                url: String::new(),
                state: String::new(),
            },
        )
    };
    let pr = |repo: &str, n: u64| pr_on(&helper, repo, n);
    let (atlas12, beacon12) = (pr("o/atlas", 12), pr("o/beacon", 12));
    assert_eq!(
        atlas12,
        "archived-pr:local:Atlas:block%3Ahelper:o%2Fatlas#12"
    );
    assert_ne!(atlas12, beacon12);
    for (key, name, help) in [
        (
            &atlas12,
            "PR #12 MERGED",
            "Opens pull request #12 of helper in o/atlas, MERGED, for effort Atlas on host local, in the browser.",
        ),
        (
            &beacon12,
            "PR #12 OPEN",
            "Opens pull request #12 of helper in o/beacon, OPEN, for effort Atlas on host local, in the browser.",
        ),
    ] {
        let link = node(&nodes, key).expect(key);
        assert_eq!(
            (link["role"].as_str(), link["name"].as_str()),
            (Some("link"), Some(name))
        );
        assert_eq!(description(&nodes, key), help);
    }
    assert!(node(&nodes, &pr("o/atlas", 13)).is_some());
    let links = nodes
        .iter()
        .filter(|n| {
            n["key"]
                .as_str()
                .is_some_and(|k| k.starts_with("archived-pr:local:Atlas:block%3Ahelper:"))
        })
        .count();
    assert_eq!(links, 3, "four listed, one a duplicate");
    let studio12 = pr_on(&twin, "o/atlas", 12);
    assert_ne!(atlas12, studio12);
    assert_eq!(node(&nodes, &studio12).unwrap()["name"], "PR #12 MERGED");
    assert_eq!(
        description(&nodes, &studio12),
        "Opens pull request #12 of helper in o/atlas, MERGED, for effort Atlas on host studio, in the browser."
    );
    assert_ne!(
        description(&nodes, &studio12),
        description(&nodes, &atlas12)
    );

    for (b, name) in [(&helper, "helper"), (&twin, "helper")] {
        let key = b.key("archived-open");
        let open = node(&nodes, &key).unwrap();
        assert_eq!(
            (open["role"].as_str(), open["name"].as_str()),
            (Some("button"), Some("Open"))
        );
        assert!(!has_state(&open, "disabled"), "{key}");
        assert_eq!(
            description(&nodes, &key),
            format!(
                "Opens {name}'s archived chat in effort {} on host {}, read-only.",
                b.session, b.host
            )
        );
    }

    // `SettingsPageContainer` (`max-w-4xl px-6`) in the `lg:p-10` modal at 1280 × 800, as the
    // Agents page: the card spans the column, `SettingsRow` is `py-3 px-4` inside its border,
    // the `size="sm"` Open is 28 points high and ends at the row's `px-4`.
    let [x, _, w, _] = rect(&rt, &format!("{}-group", atlas.key("archived-effort")));
    let [_, atlas_y, _, _] = rect(&rt, &atlas.key("archived-effort"));
    let [_, beacon_y, _, _] = rect(&rt, &beacon.key("archived-effort"));
    let [_, studio_y, _, _] = rect(&rt, &studio.key("archived-effort"));
    assert!(
        atlas_y < beacon_y && beacon_y < studio_y,
        "local portfolio precedes studio"
    );
    assert_eq!((x, w), (281.0 + (958.0 - 896.0) / 2.0 + 24.0, 896.0 - 48.0));
    let [rx, _, rw, _] = rect(&rt, &helper.key("archived-block"));
    assert_eq!((rx, rw), (x + 1.0, w - 2.0));
    let [ox, _, ow, oh] = rect(&rt, &helper.key("archived-open"));
    assert_eq!(oh, 28.0);
    assert_eq!(ox + ow, rx + rw - 16.0);

    let draft_target = Target::worker("local", "Atlas", "block:live");
    rt.update(|s, _| {
        s.drafts.entry(draft_target.clone()).or_default().text = "unsent draft".into();
    });
    for (target, text) in [
        (&helper, "local archived message"),
        (&twin, "studio archived message"),
    ] {
        act(&mut rt, &target.key("archived-open"), Action::Focus);
        assert!(
            has_state(
                &node(&tree(&rt), &target.key("archived-open")).unwrap(),
                "focused"
            ),
            "focus failed"
        );
        crate::tests::press(&mut rt, rune::Key::Enter);
        assert!(
            read(&mut rt, |s| s.archived_chat.current().is_some()),
            "keyboard Open did not activate: {}; settings={:?}; focused={:?}",
            target.key("archived-open"),
            read(&mut rt, |s| s.settings.is_some()),
            tree(&rt)
                .iter()
                .filter(|n| has_state(n, "focused"))
                .map(|n| n["key"].clone())
                .collect::<Vec<_>>()
        );
        assert!(
            matches!(
                read(&mut rt, |s| s
                    .archived_chat
                    .current()
                    .unwrap()
                    .state
                    .clone()),
                crate::archived_chat::LoadState::Loading
                    | crate::archived_chat::LoadState::Ready(_)
            ),
            "archive did not read: {:?}",
            read(&mut rt, |s| s
                .archived_chat
                .current()
                .unwrap()
                .state
                .clone())
        );
        pump(&mut rt, "archive transcript from the exact host", |n| {
            node(n, &target.key("archived-transcript")).is_some()
        });
        let nodes = tree(&rt);
        assert!(node(&nodes, &target.key("archived-back")).is_some());
        assert!(nodes.iter().any(|n| n["name"] == text));
        assert!(node(&nodes, "settings-page").is_none());
        // The archived transcript owns the conversation while the sidebar remains interactive.
        act(&mut rt, "project-scope", Action::Click);
        assert!(node(&tree(&rt), "project-scope-popup").is_some());
        crate::tests::press(&mut rt, rune::Key::Escape);
        assert!(node(&tree(&rt), "project-scope-popup").is_none());
        act(&mut rt, "setup-guide", Action::Click);
        assert!(node(&tree(&rt), "setup-guide-popup").is_some());
        crate::tests::press(&mut rt, rune::Key::Escape);
        assert!(node(&tree(&rt), "setup-guide-popup").is_none());
        assert!(node(&tree(&rt), &target.key("archived-transcript")).is_some());
        assert!(
            !nodes
                .iter()
                .any(|n| n["name"] == "Send" || n["name"] == "Terminal")
        );
        assert_eq!(read(&mut rt, |s| s.nav.selection.clone()), selected);
        assert_eq!(
            read(&mut rt, |s| s.drafts[&draft_target].text.clone()),
            "unsent draft"
        );
        crate::tests::press(&mut rt, rune::Key::Escape);
        assert!(node(&tree(&rt), "settings-page").is_some());
        assert!(has_state(
            &node(&tree(&rt), &target.key("archived-open")).unwrap(),
            "focused"
        ));
    }
    let transcript_reads: Vec<_> = requests(&log)
        .into_iter()
        .filter(|(_, op, _)| op == "transcript.slice")
        .collect();
    assert_eq!(transcript_reads.len(), 2);
    assert_eq!(transcript_reads[0].0, "local");
    assert_eq!(transcript_reads[1].0, "studio");
    for (_, _, params) in &transcript_reads {
        assert_eq!(
            params,
            &serde_json::json!({"effort":"Atlas","block":"block:helper","query":{"limit":100}})
        );
    }
    act(&mut rt, &shell.key("archived-open"), Action::Click);
    assert!(
        node(&tree(&rt), &shell.key("archived-chat-status")).unwrap()["name"]
            .as_str()
            .unwrap()
            .contains("Saved terminal screen only")
    );
    assert_eq!(
        requests(&log)
            .iter()
            .filter(|(_, op, _)| op == "transcript.slice")
            .count(),
        2
    );
    assert!(requests(&log).iter().all(|(_, op, _)| {
        ["ping", "portfolio", "board", "archived", "transcript.slice"].contains(&op.as_str())
    }));
    crate::tests::press(&mut rt, rune::Key::Escape);
    assert_eq!(read(&mut rt, |s| s.nav.selection.clone()), selected);
    crate::tests::press(&mut rt, rune::Key::Escape);
    let nodes = tree(&rt);
    assert!(
        node(&nodes, "settings-page").is_none(),
        "Escape closes Settings"
    );
    assert_eq!(read(&mut rt, |s| s.nav.selection.clone()), selected);
    assert!(!matches!(selected, Selection::Unresolved(..)));
    let _ = std::fs::remove_file(&release);
    let _ = std::fs::remove_file(&log);
}

/// No archived block anywhere, or a host that does not offer `archived`: the page says so once
/// every effort has answered, instead of loading for ever.
#[test]
fn no_archive_anywhere_says_so() {
    let log = log("empty");
    let mut rt = connected(&log, ["empty", "none"]);
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-archived", Action::Click);
    pump(&mut rt, "the empty archive", |n| {
        node(n, "archived-empty").is_some()
    });
    let nodes = tree(&rt);
    let empty = node(&nodes, "archived-empty").unwrap();
    assert_eq!(
        (empty["role"].as_str(), empty["name"].as_str()),
        (Some("status"), Some("No archived blocks"))
    );
    assert_eq!(
        description(&nodes, "archived-empty"),
        "Blocks an effort closes (retire, sweep, close effort) appear here, their chats still readable."
    );
    assert!(
        !requests(&log)
            .iter()
            .any(|(host, op, _)| host == "studio" && op == "archived"),
        "a host without the read is not asked"
    );
    let _ = std::fs::remove_file(&log);
}

/// The reference fixture reads no engine, and says so.
#[test]
fn the_fixture_window_reads_no_archive() {
    let mut rt = window_sized((1280.0, 800.0));
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-archived", Action::Click);
    assert!(node(&tree(&rt), "archived-offline").is_some());
}

#[test]
fn archive_history_empty_unsupported_and_absent_are_distinct_read_only_states() {
    let log = log("history-states");
    let mut rt = connected(&log, ["history-empty", "unsupported"]);
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-archived", Action::Click);
    let local = Target::worker("local", "Atlas", "block:helper");
    let studio = Target::worker("studio", "Atlas", "block:helper");
    let missing = Target::worker("local", "Atlas", "block:missing");
    pump(&mut rt, "both archive groups", |n| {
        node(n, &studio.key("archived-open")).is_some()
    });
    for (target, expected) in [
        (&local, "No messages were recorded in this chat."),
        (
            &studio,
            "This host does not support reading this effort's archived chat.",
        ),
        (&missing, "No chat history was recorded for this block."),
    ] {
        act(&mut rt, &target.key("archived-open"), Action::Click);
        pump(&mut rt, expected, |nodes| {
            node(nodes, &target.key("archived-chat-status")).is_some_and(|n| n["name"] == expected)
        });
        let nodes = tree(&rt);
        assert!(node(&nodes, &target.key("archived-transcript")).is_none());
        assert!(
            !nodes
                .iter()
                .any(|n| n["name"] == "Send" || n["name"] == "Terminal")
        );
        act(&mut rt, &target.key("archived-back"), Action::Click);
    }
    let reads: Vec<_> = requests(&log)
        .into_iter()
        .filter(|(_, op, _)| op == "transcript.slice")
        .collect();
    assert_eq!(reads.len(), 1);
    assert_eq!(reads[0].0, "local");
    let _ = std::fs::remove_file(&log);
}

#[test]
fn archived_report_opens_the_exact_owner_file_and_closes_independently_of_chat() {
    let log = log("owner-report");
    let release = log.with_extension("report-release");
    let _ = std::fs::remove_file(&release);
    let mut rt = connected(&log, ["full", "report"]);
    let local = Target::worker("local", "Atlas", "block:helper");
    let studio = Target::worker("studio", "Atlas", "block:helper");
    let selected = read(&mut rt, |s| s.nav.selection.clone());
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-archived", Action::Click);
    pump(&mut rt, "both reports listed", |nodes| {
        node(nodes, &studio.key("archived-report")).is_some()
            && node(nodes, &local.key("archived-report")).is_some()
    });

    act(&mut rt, &local.key("archived-report"), Action::Click);
    assert_eq!(
        node(&tree(&rt), &local.key("file-status")).unwrap()["name"],
        "File preview unavailable"
    );
    assert!(
        requests(&log)
            .iter()
            .all(|(_, op, _)| op != "archived.report")
    );
    act(&mut rt, &local.key("archived-back"), Action::Click);
    assert!(has_state(
        &node(&tree(&rt), &local.key("archived-report")).unwrap(),
        "focused"
    ));

    act(&mut rt, &studio.key("archived-report"), Action::Focus);
    crate::tests::press(&mut rt, rune::Key::Enter);
    assert_eq!(
        node(&tree(&rt), &studio.key("file-status")).unwrap()["name"],
        "Loading file"
    );
    assert!(node(&tree(&rt), &local.key("file-region")).is_none());
    std::fs::write(&release, "").unwrap();
    pump(&mut rt, "studio report headings render", |nodes| {
        nodes.iter().any(|n| n["name"] == "studio synthetic report")
    });
    let [_, _, width, _] = rect(&rt, &studio.key("archived-report-panel"));
    assert_eq!(width, 380.0);
    let [_, file_y, _, _] = rect(&rt, &studio.key("file-header"));
    assert_eq!(file_y, 52.0);

    let nodes = tree(&rt);
    let actions = nodes
        .iter()
        .find(|n| n["role"] == "toolbar" && n["name"] == "Code block actions")
        .expect("File Markdown fences use the shared code block frame");
    let actions_key = actions["key"].as_str().unwrap();
    let base = actions_key.strip_suffix(":actions").unwrap();
    let rendered_fill = rt
        .elements()
        .into_iter()
        .find(|el| el.key.as_deref() == Some(base))
        .unwrap()
        .fill;
    let wrap = format!("{base}:wrap");
    let copy = format!("{base}:copy");
    assert_eq!(node(&nodes, &wrap).unwrap()["name"], "Disable line wrap");
    assert_eq!(node(&nodes, &copy).unwrap()["name"], "Copy code");
    assert!(
        !nodes
            .iter()
            .any(|n| n["name"] == "Run in a new shell block")
    );
    act(&mut rt, &wrap, Action::Click);
    assert_eq!(node(&tree(&rt), &wrap).unwrap()["name"], "Wrap lines");
    act(&mut rt, &copy, Action::Click);
    assert_eq!(
        clipboard.text().map(|value| value.to_string()).as_deref(),
        Some("printf fixture")
    );

    act(&mut rt, &studio.key("file-source"), Action::Click);
    let source_key = studio.key("file-source-code");
    let viewport = rect(&rt, &studio.key("file-content"));
    let source = rect(&rt, &source_key);
    // The actual Electron File source uses ChatMarkdown px-3/py-1, the shared
    // code frame's 1pt border and 30pt header, then pre's 14.4pt/12.8pt inset.
    assert!(
        (source[0] - viewport[0] - 27.4).abs() < 0.2,
        "source x: {source:?}"
    );
    assert!(
        (source[1] - viewport[1] - 47.8).abs() < 0.2,
        "source y: {source:?}"
    );
    let source_frame_prefix = studio.key("file-source-frame");
    let frame = rt
        .elements()
        .into_iter()
        .find(|el| {
            el.key
                .as_deref()
                .is_some_and(|key| key.starts_with(&source_frame_prefix))
        })
        .expect("File source uses the shared code frame");
    assert_eq!(frame.fill, rendered_fill);
    assert!((frame.rect[0] - viewport[0] - 12.0).abs() < 0.2);
    assert!((frame.rect[1] - viewport[1] - 4.0).abs() < 0.2);
    assert!((frame.rect[2] - viewport[2] + 24.0).abs() < 0.2);
    let source_frame = frame.key.unwrap();
    let source_wrap = format!("{source_frame}:wrap");
    let source_copy = format!("{source_frame}:copy");
    let source_nodes = tree(&rt);
    assert_eq!(
        node(&source_nodes, &source_wrap).unwrap()["name"],
        "Disable line wrap"
    );
    assert_eq!(
        node(&source_nodes, &source_copy).unwrap()["name"],
        "Copy code"
    );
    assert!(
        !source_nodes
            .iter()
            .any(|n| n["name"] == "Run in a new shell block")
    );
    let source_ink: Vec<_> = rt
        .frame_snapshot(0.0)
        .snapshot
        .commands
        .into_iter()
        .filter_map(|command| match command {
            rune::PaintCommand::Text(run) if run.key.as_deref() == Some(source_key.as_str()) => {
                Some((run.display[run.bytes].to_owned(), run.color))
            }
            _ => None,
        })
        .collect();
    assert!(source_ink.iter().any(|(text, _)| text.contains('#')));
    assert!(
        source_ink
            .iter()
            .any(|(_, color)| *color != source_ink[0].1),
        "Markdown source has no syntax color distinctions"
    );
    act(&mut rt, &source_wrap, Action::Click);
    assert_eq!(
        node(&tree(&rt), &source_wrap).unwrap()["name"],
        "Wrap lines"
    );
    act(&mut rt, &source_wrap, Action::Click);
    assert_eq!(
        node(&tree(&rt), &source_wrap).unwrap()["name"],
        "Disable line wrap"
    );
    act(&mut rt, &source_copy, Action::Click);
    assert_eq!(
        clipboard.text().map(|value| value.to_string()).as_deref(),
        Some("# studio synthetic report\n\nFixture.\n\n```sh\nprintf fixture\n```")
    );
    assert!(
        !tree(&rt)
            .iter()
            .any(|n| n["name"] == "studio synthetic report")
    );
    act(&mut rt, &studio.key("file-copy-path"), Action::Click);
    assert_eq!(
        clipboard.text().map(|value| value.to_string()).as_deref(),
        Some("/work/reports/helper.md")
    );
    act(
        &mut rt,
        &studio.key("archived-report-file-close"),
        Action::Focus,
    );
    crate::tests::press(&mut rt, rune::Key::Enter);
    assert!(node(&tree(&rt), &studio.key("file-region")).is_none());
    assert!(node(&tree(&rt), &studio.key("archived-chat")).is_some());
    assert!(has_state(
        &node(&tree(&rt), &studio.key("archived-report-show")).unwrap(),
        "focused"
    ));
    let report = rect(&rt, &studio.key("archived-report-show"));
    let header = rect(&rt, &studio.key("archived-header"));
    let closed = node(&tree(&rt), &studio.key("archived-closed")).unwrap();
    assert!(closed["name"].as_str().unwrap().contains("Read-only"));
    assert!(
        report[1] > header[1] + 400.0,
        "Read-only report chip belongs below the transcript"
    );
    assert_eq!(read(&mut rt, |s| s.nav.selection.clone()), selected);
    assert_eq!(
        requests(&log)
            .into_iter()
            .filter(|(_, op, _)| op == "archived.report")
            .collect::<Vec<_>>(),
        [(
            "studio".to_owned(),
            "archived.report".to_owned(),
            serde_json::json!({
                "effort": "Atlas", "block": "block:helper", "path": "/work/reports/helper.md"
            })
        )]
    );
    let _ = std::fs::remove_file(&release);
    let _ = std::fs::remove_file(&log);
}

#[test]
fn archived_report_distinguishes_local_and_studio_namesakes_when_both_owners_offer_it() {
    let log = log("two-report-owners");
    let release = log.with_extension("report-release");
    std::fs::write(&release, "").unwrap();
    let mut rt = connected(&log, ["report", "report"]);
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-archived", Action::Click);
    let local = Target::worker("local", "Atlas", "block:helper");
    let studio = Target::worker("studio", "Atlas", "block:helper");
    pump(&mut rt, "both owners list their report", |nodes| {
        [&local, &studio]
            .into_iter()
            .all(|target| node(nodes, &target.key("archived-report")).is_some())
    });
    for (selected, other) in [(&local, &studio), (&studio, &local)] {
        act(&mut rt, &selected.key("archived-report"), Action::Click);
        let heading = format!("{} synthetic report", selected.host);
        pump(&mut rt, "only the selected owner's report", |nodes| {
            nodes.iter().any(|node| node["name"] == heading)
        });
        let nodes = tree(&rt);
        assert!(node(&nodes, &selected.key("file-region")).is_some());
        assert!(node(&nodes, &other.key("file-region")).is_none());
        assert!(
            !nodes
                .iter()
                .any(|node| node["name"] == format!("{} synthetic report", other.host))
        );
        let title_key = selected.key("archived-report-file");
        let close_key = selected.key("archived-report-file-close");
        let context = format!("helper in effort Atlas on host {}", selected.host);
        for (id, rendered) in [("file-source", false), ("file-rendered", true)] {
            let view_key = selected.key(id);
            act(&mut rt, &view_key, Action::Focus);
            crate::tests::press(&mut rt, rune::Key::Enter);
            let nodes = tree(&rt);
            assert!(has_state(&node(&nodes, &view_key).unwrap(), "checked"));
            assert_eq!(nodes.iter().any(|n| n["name"] == heading), rendered);

            let title = node(&nodes, &title_key).unwrap();
            assert_eq!(title["role"], "heading");
            assert_eq!(title["name"], "File: helper.md");
            assert_eq!(
                title["description"],
                format!("Read-only report for {context}.")
            );
            assert!(title["actions"].as_array().is_none_or(Vec::is_empty));
            for state in ["disabled", "focused", "selected", "checked"] {
                assert!(!has_state(&title, state), "{title_key} has {state}");
            }
            assert!(node(&nodes, &other.key("archived-report-file")).is_none());
            assert!(!rt.accessibility_action(&title_key, Action::Focus, None));
            assert!(!rt.accessibility_action(&title_key, Action::Click, None));

            let close = node(&nodes, &close_key).unwrap();
            assert_eq!(close["role"], "button");
            assert_eq!(close["name"], "Close File");
            assert_eq!(
                close["description"],
                format!("Closes this report and leaves the archived chat for {context} open.")
            );
            assert!(!has_state(&close, "disabled"));
            let actions = close["actions"].as_array().unwrap();
            for action in ["click", "focus"] {
                assert!(
                    actions.iter().any(|a| a == action),
                    "{close_key} cannot {action}"
                );
            }
            assert!(node(&nodes, &other.key("archived-report-file-close")).is_none());
        }
        act(&mut rt, &close_key, Action::Focus);
        assert!(has_state(&node(&tree(&rt), &close_key).unwrap(), "focused"));
        crate::tests::press(&mut rt, rune::Key::Enter);
        let nodes = tree(&rt);
        assert!(node(&nodes, &title_key).is_none());
        assert!(node(&nodes, &selected.key("archived-chat")).is_some());
        assert!(has_state(
            &node(&nodes, &selected.key("archived-report-show")).unwrap(),
            "focused"
        ));
        act(&mut rt, &selected.key("archived-back"), Action::Click);
    }
    let reads: Vec<_> = requests(&log)
        .into_iter()
        .filter(|(_, op, _)| op == "archived.report")
        .collect();
    assert_eq!(
        reads
            .iter()
            .map(|(host, _, _)| host.as_str())
            .collect::<Vec<_>>(),
        ["local", "studio"]
    );
    assert_eq!(
        reads[0].2, reads[1].2,
        "only the exact owner connection differs"
    );
    let _ = std::fs::remove_file(&release);
    let _ = std::fs::remove_file(&log);
}
