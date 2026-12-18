#[path = "../src/file_inspector/mod.rs"]
mod file_inspector;
#[allow(dead_code)]
#[path = "../src/model.rs"]
mod model;
#[allow(dead_code)]
#[path = "../src/theme.rs"]
mod theme;

use file_inspector::{Content, Failure, File, Inspector, Origin, Owner, Read, Selection};
use model::Target;
use rune::{AppSpec, Cx, El, Env, Pixels, Runtime, Tx, col, row, text};
use serde_json::Value;

const REPORT: &str = "/fixture/efforts/atlas/reports/worker-b/report.md";
const CANONICAL: &str = "/fixture/canonical/reports/worker-b/report.md";
const TEXT: &str = include_str!("../../tests/fixtures/rune/file-inspector/report.md");

fn target(host: &str) -> Target {
    Target::worker(host, "Atlas", "worker:b")
}

fn selection(host: &str, origin: Origin, path: &str) -> Selection {
    Selection {
        target: target(host),
        effort: "Atlas".into(),
        worker: "Worker B".into(),
        origin,
        path: path.into(),
    }
}

fn owner(host: &str, epoch: u64) -> Owner {
    Owner::ReadFile {
        host: host.into(),
        epoch,
    }
}

fn report(text: &str, truncated: bool) -> File {
    File {
        path: CANONICAL.into(),
        content: Content::Text {
            text: text.into(),
            truncated,
        },
    }
}

#[test]
fn live_and_admitted_archive_use_the_same_exact_owner_read() {
    let mut inspector = Inspector::default();
    for origin in [Origin::Live, Origin::ArchivedReport(REPORT.into())] {
        let read = inspector
            .open(selection("studio", origin, REPORT), owner("studio", 7))
            .unwrap();
        assert_eq!(read.target, target("studio"));
        assert_eq!(read.args(), ["Atlas", "worker:b", REPORT]);
        assert_eq!(read.owner_epoch, 7);
        assert_eq!(inspector.pending().unwrap().generation(), read.generation());
        assert_eq!(inspector.selection().unwrap().target, read.target);
        assert!(inspector.complete(&read, Ok(report(TEXT, false))));
    }
    for (origin, path, connection) in [
        (
            Origin::ArchivedReport(REPORT.into()),
            "/fixture/other.md",
            owner("studio", 7),
        ),
        (Origin::Live, REPORT, owner("local", 7)),
        (Origin::Live, REPORT, Owner::Unsupported),
        (Origin::Live, "", owner("studio", 7)),
    ] {
        assert!(
            inspector
                .open(selection("studio", origin, path), connection)
                .is_none()
        );
    }
    let mut effort_only = selection("studio", Origin::Live, REPORT);
    effort_only.target.worker = None;
    assert!(inspector.open(effort_only, owner("studio", 7)).is_none());
}

#[test]
fn replies_from_wrong_host_effort_worker_path_epoch_or_generation_have_no_effect() {
    let mut inspector = Inspector::default();
    let old = inspector
        .open(selection("local", Origin::Live, REPORT), owner("local", 1))
        .unwrap();
    let active = inspector
        .open(
            selection("studio", Origin::Live, REPORT),
            owner("studio", 1),
        )
        .unwrap();
    assert!(!inspector.complete(&old, Ok(report("old content", false))));
    let mut wrong_path = active.clone();
    wrong_path.path = "/fixture/other.md".into();
    let mut wrong_effort = active.clone();
    wrong_effort.target.session = "Other effort".into();
    let mut wrong_worker = active.clone();
    wrong_worker.target.worker = Some("worker:c".into());
    let mut wrong_epoch = active.clone();
    wrong_epoch.owner_epoch = 2;
    for wrong in [wrong_path, wrong_effort, wrong_worker, wrong_epoch] {
        assert!(!inspector.complete(&wrong, Ok(report("other content", false))));
    }
    assert!(inspector.complete(&active, Ok(report(TEXT, false))));
    assert!(!inspector.complete(&active, Err(Failure::Unavailable)));
    inspector.close();
    assert!(!inspector.complete(&active, Ok(report("closed content", false))));
    let reopened = inspector
        .open(
            selection("studio", Origin::Live, REPORT),
            owner("studio", 1),
        )
        .unwrap();
    assert_ne!(reopened, active);
    assert!(!inspector.complete(&active, Ok(report("previous opening", false))));
    assert!(inspector.complete(&reopened, Ok(report(TEXT, false))));
}

struct Harness {
    inspector: Inspector,
    panel_width: f32,
    reads: Vec<Read>,
    copied: Vec<String>,
}

fn render(s: &Harness, _: &mut Cx<Harness>) -> El {
    row().w_full().h_full().child(
        col()
            .key("fixture-parent-panel")
            .w(s.panel_width)
            .h_full()
            .children(file_inspector::view::region(
                &s.inspector,
                &theme::Palette::new(false),
                |markdown, _| {
                    let (heading, rest) = markdown.split_once('\n').unwrap_or((markdown, ""));
                    col()
                        .child(text(heading.trim_start_matches("# ")).font(theme::SM_MEDIUM))
                        .child(text(rest).font(theme::MESSAGE).wrap())
                },
                |_, source, _| {
                    text(source)
                        .wrap_anywhere()
                        .font(
                            rune::tok::TextStyle::new(13.0, 400.0)
                                .lh(13.0 * 1.375)
                                .family(rune::tok::Family::Mono),
                        )
                        .color(theme::Palette::new(false).fg)
                        .selectable(true)
                },
                |s: &mut Harness, view, action, tx: &mut Tx| {
                    tx.instant();
                    let (read, copy) = s.inspector.act(view, action);
                    s.reads.extend(read);
                    s.copied.extend(copy);
                },
            )),
    )
}

fn runtime(size: (f32, f32), width: f32) -> Runtime<Harness> {
    let spec = AppSpec::without_init("Synthetic File inspector", size, render);
    let state = Harness {
        inspector: Inspector::default(),
        panel_width: width,
        reads: Vec::new(),
        copied: Vec::new(),
    };
    let mut rt = spec
        .with_state(state)
        .headless_runtime(size, Env::new(false, 1.0));
    rt.frame(0.0);
    rt
}

fn update<T>(rt: &mut Runtime<Harness>, f: impl FnOnce(&mut Harness) -> T) -> T {
    let mut output = None;
    rt.update(|state, _| output = Some(f(state)));
    rt.frame(0.0);
    output.unwrap()
}

fn node(rt: &Runtime<Harness>, key: &str) -> Option<Value> {
    fn find(tree: &Value, key: &str, matches: &mut Vec<Value>) {
        if tree["key"] == key {
            matches.push(tree.clone());
        }
        for child in tree["children"].as_array().into_iter().flatten() {
            find(child, key, matches);
        }
    }
    let mut matches = Vec::new();
    find(&rt.accessibility_json(), key, &mut matches);
    assert!(matches.len() <= 1, "duplicate node {key}");
    matches.pop()
}

fn assert_node(
    rt: &Runtime<Harness>,
    target: &Target,
    purpose: &str,
    role: &str,
    name: &str,
) -> Value {
    let entry = node(rt, &target.key(purpose)).unwrap_or_else(|| panic!("missing {purpose}"));
    assert_eq!(entry["role"], role, "{entry}");
    assert_eq!(entry["name"], name, "{entry}");
    entry
}

fn click(rt: &mut Runtime<Harness>, target: &Target, purpose: &str) {
    assert!(rt.accessibility_action(&target.key(purpose), rune::a11y::Action::Click, None));
    rt.frame(0.0);
}

#[test]
fn loading_availability_retry_and_reconnect_use_the_current_connection() {
    let mut rt = runtime((1280.0, 800.0), 380.0);
    let studio = target("studio");
    update(&mut rt, |s| {
        assert!(
            s.inspector
                .open(selection("studio", Origin::Live, ""), owner("studio", 7))
                .is_none()
        );
    });
    assert_node(&rt, &studio, "file-status", "status", "No file selected");
    update(&mut rt, |s| {
        assert!(
            s.inspector
                .open(
                    selection("studio", Origin::Live, REPORT),
                    Owner::Unsupported
                )
                .is_none()
        );
    });
    assert_node(
        &rt,
        &studio,
        "file-status",
        "status",
        "File preview unavailable",
    );
    let initial = update(&mut rt, |s| {
        s.inspector
            .owner_changed(&studio, owner("studio", 7))
            .unwrap()
    });
    assert_node(&rt, &studio, "file-status", "status", "Loading file");
    update(&mut rt, |s| {
        assert!(s.inspector.complete(&initial, Err(Failure::Unavailable)));
    });
    let retry = assert_node(&rt, &studio, "file-retry", "button", "Try again");
    assert_eq!(
        retry["description"],
        "Requests report.md again for Worker B in Atlas on host studio."
    );
    click(&mut rt, &studio, "file-retry");
    assert_node(&rt, &studio, "file-status", "status", "Loading file");
    let retry = update(&mut rt, |s| {
        let retry = s.reads.pop().unwrap();
        assert_eq!(retry.args(), initial.args());
        assert_ne!(retry, initial);
        assert!(
            s.inspector
                .owner_changed(&studio, Owner::Disconnected)
                .is_none()
        );
        assert!(
            !s.inspector
                .complete(&retry, Ok(report("disconnected response", false)))
        );
        retry
    });
    assert_node(
        &rt,
        &studio,
        "file-status",
        "status",
        "File owner disconnected",
    );
    let current = update(&mut rt, |s| {
        assert!(
            s.inspector
                .owner_changed(&target("local"), owner("local", 8))
                .is_none()
        );
        let current = s
            .inspector
            .owner_changed(&studio, owner("studio", 8))
            .unwrap();
        assert!(
            !s.inspector
                .complete(&retry, Ok(report("retired connection", false)))
        );
        current
    });
    assert_node(&rt, &studio, "file-status", "status", "Loading file");
    update(&mut rt, |s| {
        assert!(s.inspector.complete(&current, Ok(report(TEXT, false))));
        assert!(
            s.inspector
                .owner_changed(&studio, Owner::Disconnected)
                .is_none()
        );
    });
    assert_node(
        &rt,
        &studio,
        "file-status",
        "status",
        "File owner disconnected",
    );
    assert!(
        !rt.accessibility_json()
            .to_string()
            .contains("Synthetic inspection report")
    );
}

#[test]
fn repeated_controls_keep_exact_native_keys_names_help_and_action_context() {
    let mut rt = runtime((1280.0, 800.0), 380.0);
    for host in ["local", "studio"] {
        let target = target(host);
        update(&mut rt, |s| {
            let read = s
                .inspector
                .open(
                    selection(host, Origin::ArchivedReport(REPORT.into()), REPORT),
                    owner(host, 1),
                )
                .unwrap();
            assert!(s.inspector.complete(&read, Ok(report(TEXT, false))));
        });
        let region = assert_node(&rt, &target, "file-region", "region", "File: report.md");
        assert_eq!(
            region["description"],
            format!("Archived report preview for Worker B in Atlas on host {host}.")
        );
        for (purpose, label, expected) in [
            (
                "file-copy-path",
                "Copy file path",
                format!(
                    "Copies the owner-resolved path of report.md for Worker B in Atlas on host {host}."
                ),
            ),
            (
                "file-rendered",
                "Rendered",
                format!(
                    "Shows the rendered view of report.md for Worker B in Atlas on host {host}."
                ),
            ),
            (
                "file-source",
                "Source",
                format!("Shows the source view of report.md for Worker B in Atlas on host {host}."),
            ),
        ] {
            let entry = assert_node(&rt, &target, purpose, "button", label);
            assert_eq!(entry["description"], expected);
            assert!(
                entry["actions"]
                    .as_array()
                    .unwrap()
                    .contains(&"click".into())
            );
            assert!(
                entry["actions"]
                    .as_array()
                    .unwrap()
                    .contains(&"focus".into())
            );
            assert!(!entry["description"].to_string().contains("/fixture/"));
        }
        assert!(target.key("file-source").ends_with(":Atlas:worker%3Ab"));
        assert_ne!(
            target.key("file-source"),
            crate::target(if host == "studio" { "local" } else { "studio" }).key("file-source")
        );
        click(&mut rt, &target, "file-copy-path");
        assert_eq!(update(&mut rt, |s| s.copied.pop()), Some(CANONICAL.into()));
        assert!(rt.accessibility_action(
            &target.key("file-source"),
            rune::a11y::Action::Focus,
            None
        ));
        rt.frame(0.0);
        rt.key(rune::KeyEvent {
            key: rune::Key::Enter,
            mods: Default::default(),
        });
        rt.frame(0.0);
        assert!(
            rt.elements()
                .iter()
                .any(|el| el.text.as_deref() == Some(TEXT))
        );
        click(&mut rt, &target, "file-rendered");
        assert!(
            !rt.elements()
                .iter()
                .any(|el| el.text.as_deref() == Some(TEXT))
        );
    }
}

fn rect(rt: &Runtime<Harness>, key: &str) -> [f32; 4] {
    rt.elements()
        .iter()
        .find(|el| el.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("no bounds for {key}"))
        .rect
}

#[test]
fn bounded_preview_scrolls_beneath_a_fixed_header_at_both_panel_widths() {
    let studio = target("studio");
    for (size, width) in [((1280.0, 800.0), 380.0), ((960.0, 640.0), 403.2)] {
        let mut rt = runtime(size, width);
        let src = format!(
            "{TEXT}{}\n",
            "A long fixture line that wraps inside the panel. ".repeat(800)
        );
        update(&mut rt, |s| {
            let read = s
                .inspector
                .open(
                    selection("studio", Origin::Live, REPORT),
                    owner("studio", 1),
                )
                .unwrap();
            assert!(s.inspector.complete(&read, Ok(report(&src, false))));
        });
        click(&mut rt, &studio, "file-source");
        let header = rect(&rt, &studio.key("file-header"));
        let body = rect(&rt, &studio.key("file-content"));
        let copy = rect(&rt, &studio.key("file-copy-path"));
        let segment = rect(&rt, &studio.key("file-view"));
        let close = |actual: f32, expected: f32| {
            assert!((actual - expected).abs() < 1.0, "{actual} != {expected}")
        };
        close(header[2], width);
        close(header[3], 40.0);
        close(body[1], 40.0);
        close(body[2], width);
        close(body[3], size.1 - 40.0);
        close(copy[2], 24.0);
        close(copy[3], 24.0);
        close(segment[2], 70.0);
        close(segment[3], 28.0);
        close(width - segment[0] - segment[2], 12.0);
        let scroll = rt
            .elements()
            .iter()
            .find_map(|el| {
                el.key
                    .as_ref()
                    .filter(|key| key.starts_with(&studio.key("file-scroll")))
                    .cloned()
            })
            .unwrap();
        let (horizontal, extent) = rt.scroll_max_f64(&scroll).unwrap();
        assert!(horizontal < 1.0, "horizontal scroll extent: {horizontal}");
        assert!(extent > 600.0, "scroll extent: {extent}");
        rt.update(|_, tx| tx.scroll_to_instant(&scroll, 0.0, 400.0));
        rt.settle_all();
        rt.frame(0.0);
        assert!((rt.scroll_offset_f64(&scroll).unwrap().1 - 400.0).abs() < 1.0);
        assert_eq!(rect(&rt, &studio.key("file-header")), header);
        assert_eq!(rect(&rt, &studio.key("file-content")), body);
    }
}

#[test]
fn markdown_source_and_rendered_share_the_current_files_scroll_offset() {
    let studio = target("studio");
    let mut rt = runtime((1280.0, 800.0), 380.0);
    let source = format!(
        "{TEXT}\n{}",
        "A long synthetic report paragraph for both views.\n\n".repeat(160)
    );
    let open = |rt: &mut Runtime<Harness>| {
        update(rt, |s| {
            let read = s
                .inspector
                .open(
                    selection("studio", Origin::Live, REPORT),
                    owner("studio", 1),
                )
                .unwrap();
            assert!(s.inspector.complete(&read, Ok(report(&source, false))));
        });
    };
    let scroll = |rt: &Runtime<Harness>| {
        rt.elements()
            .iter()
            .find_map(|el| {
                el.key
                    .as_ref()
                    .filter(|key| key.starts_with(&studio.key("file-scroll")))
                    .cloned()
            })
            .unwrap()
    };
    let seek = |rt: &mut Runtime<Harness>, y: f32| {
        let key = scroll(rt);
        assert!(rt.scroll_max_f64(&key).unwrap().1 > f64::from(y));
        rt.update(|_, tx| tx.scroll_to_instant(&key, 0.0, y));
        rt.settle_all();
        rt.frame(0.0);
    };
    let offset = |rt: &Runtime<Harness>| rt.scroll_offset_f64(&scroll(rt)).unwrap().1;
    open(&mut rt);
    seek(&mut rt, 520.0);
    click(&mut rt, &studio, "file-source");
    assert!(
        (offset(&rt) - 520.0).abs() < 1.0,
        "Source reset the File scroll"
    );
    seek(&mut rt, 650.0);
    click(&mut rt, &studio, "file-rendered");
    assert!(
        (offset(&rt) - 650.0).abs() < 1.0,
        "Rendered reset the File scroll"
    );
    open(&mut rt);
    assert!(
        offset(&rt).abs() < 1.0,
        "A different File lifetime inherited scroll"
    );
}

#[test]
fn raster_source_only_and_truncated_results_have_bounded_native_surfaces() {
    let mut rt = runtime((1280.0, 800.0), 380.0);
    let studio = target("studio");
    update(&mut rt, |s| {
        let read = s
            .inspector
            .open(
                selection("studio", Origin::Live, "/fixture/chart.png"),
                owner("studio", 1),
            )
            .unwrap();
        let pixels = Pixels::from_rgba(32, 20, [40, 120, 170, 255].repeat(32 * 20));
        assert!(s.inspector.complete(
            &read,
            Ok(File {
                path: "/fixture/chart.png".into(),
                content: Content::Image(pixels)
            })
        ));
    });
    let image = assert_node(&rt, &studio, "file-image", "image", "chart.png");
    assert_eq!(
        image["description"],
        "Image preview for Worker B in Atlas on host studio."
    );
    assert_eq!(rect(&rt, &studio.key("file-image"))[2..], [32.0, 20.0]);
    assert!(node(&rt, &studio.key("file-source")).is_none());
    update(&mut rt, |s| {
        let read = s
            .inspector
            .open(
                selection("studio", Origin::Live, "/fixture/document.html"),
                owner("studio", 1),
            )
            .unwrap();
        let html = "<p>Fixture HTML, shown as source.</p>";
        assert!(s.inspector.complete(
            &read,
            Ok(File {
                path: "/fixture/document.html".into(),
                content: Content::Text {
                    text: html.into(),
                    truncated: true
                }
            })
        ));
    });
    assert_node(
        &rt,
        &studio,
        "file-truncated",
        "status",
        "Longer than 1 MiB: showing its start.",
    );
    assert!(node(&rt, &studio.key("file-rendered")).is_none());
    assert!(
        rt.elements()
            .iter()
            .any(|el| el.text.as_deref() == Some("<p>Fixture HTML, shown as source.</p>"))
    );
    update(&mut rt, |s| {
        let read = s
            .inspector
            .open(
                selection("studio", Origin::Live, "/fixture/data.bin"),
                owner("studio", 1),
            )
            .unwrap();
        assert!(s.inspector.complete(&read, Err(Failure::UnsupportedType)));
    });
    assert!(node(&rt, &studio.key("file-retry")).is_none());
}
