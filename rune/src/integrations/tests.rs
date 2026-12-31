//! Mirrors `notifications.logic.test.ts` and `uploads.test.ts`, on Rune's types.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use rune_notify::Click;

use super::attachments::{self, Attachment};
use super::notes::{self, Note, Notes};
use crate::model::{InboxItem, InboxKind, Session, SessionKind, Target};

fn item(kind: InboxKind, id: &str, block: Option<&str>, text: &str) -> InboxItem {
    InboxItem {
        id: id.into(),
        kind,
        block: block.map(str::to_owned),
        title: format!("{kind:?} {id}"),
        text: text.into(),
        generation: Some("g1".into()),
        actionable: kind != InboxKind::Done,
    }
}

fn ask(block: &str, text: &str) -> InboxItem {
    item(InboxKind::Ask, &format!("ask-{block}"), Some(block), text)
}

fn effort(host: &str, name: &str, inbox: Vec<InboxItem>) -> Session {
    Session {
        host: host.into(),
        id: name.into(),
        name: name.into(),
        label: None,
        kind: SessionKind::Effort,
        workers: vec![],
        inbox,
    }
}

fn titles(notes: &[Note]) -> Vec<&str> {
    notes.iter().map(|n| n.title.as_str()).collect()
}

#[test]
fn an_effort_s_first_read_only_seeds_and_a_new_item_notifies_once() {
    let mut n = Notes::default();
    assert!(
        n.observe(&effort("local", "e", vec![ask("a", "Which port?")]), None)
            .is_empty()
    );
    let next = effort(
        "local",
        "e",
        vec![ask("a", "Which port?"), ask("b", "Ship it?")],
    );
    assert_eq!(titles(&n.observe(&next, None)), ["Ask ask-b · e"]);
    assert!(n.observe(&next, None).is_empty());
}

#[test]
fn asking_again_with_another_question_notifies_and_the_same_one_after_an_answer_does_not() {
    let mut n = Notes::default();
    n.observe(&effort("local", "e", vec![]), None);
    assert_eq!(
        n.observe(&effort("local", "e", vec![ask("a", "one?")]), None)
            .len(),
        1
    );
    assert!(n.observe(&effort("local", "e", vec![]), None).is_empty());
    assert!(
        n.observe(&effort("local", "e", vec![ask("a", "one?")]), None)
            .is_empty()
    );
    assert_eq!(
        n.observe(&effort("local", "e", vec![ask("a", "two?")]), None)
            .len(),
        1
    );
}

#[test]
fn the_same_effort_name_on_another_host_is_its_own_effort() {
    let mut n = Notes::default();
    n.observe(&effort("local", "e", vec![]), None);
    // The other host's first read seeds, even with an item the local one never had.
    assert!(
        n.observe(&effort("studio", "e", vec![ask("a", "q")]), None)
            .is_empty()
    );
    let shown = n.observe(&effort("local", "e", vec![ask("a", "q")]), None);
    assert_eq!(shown[0].target, Some(Target::worker("local", "e", "a")));
}

#[test]
fn nothing_for_what_the_visible_window_has_open() {
    let start = effort("local", "e", vec![]);
    let next = effort(
        "local",
        "e",
        vec![
            ask("a", "q"),
            item(InboxKind::Done, "done-b", Some("b"), "Done"),
            item(InboxKind::Merge, "merge-7", Some("a"), "PR 7"),
        ],
    );
    let run = |visible: bool, open: Option<Target>| {
        let mut n = Notes::default();
        n.visible = visible;
        n.observe(&start, None);
        n.observe(&next, open.as_ref())
            .into_iter()
            .map(|n| n.title)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        run(true, Some(Target::worker("local", "e", "a"))),
        ["Done done-b · e", "Merge merge-7 · e"]
    );
    assert_eq!(
        run(true, Some(Target::session("local", "e"))),
        ["Ask ask-a · e", "Done done-b · e"]
    );
    assert_eq!(run(true, Some(Target::worker("studio", "e", "a"))).len(), 3);
    // A hidden window has nothing on screen.
    assert_eq!(run(false, Some(Target::worker("local", "e", "a"))).len(), 3);
}

#[test]
fn a_click_opens_the_exact_host_effort_and_worker_it_was_posted_for() {
    let mut n = Notes::default();
    n.observe(&effort("studio", "e", vec![]), None);
    let shown = n.observe(
        &effort(
            "studio",
            "e",
            vec![
                ask("block:2", "Which port?"),
                item(InboxKind::Merge, "m", None, "PR 3"),
            ],
        ),
        None,
    );
    // The ID is a digest: no question text in an identifier.
    assert!(
        shown.iter().all(
            |n| notes::id(n).len() == 64 && notes::id(n).chars().all(|c| c.is_ascii_hexdigit())
        )
    );
    let woke = Arc::new(AtomicUsize::new(0));
    let wake = {
        let woke = Arc::clone(&woke);
        Arc::new(move || {
            woke.fetch_add(1, Ordering::Relaxed);
        }) as rune::Waker
    };
    let click = n.on_click(wake);
    for note in &shown {
        click(Click {
            id: notes::id(note),
            info: notes::info(note),
        });
    }
    // A click from something else that is not ours names no target and opens nothing.
    click(Click::default());
    assert_eq!(woke.load(Ordering::Relaxed), 2);
    assert_eq!(
        n.take_clicked(),
        [
            Some(Target::worker("studio", "e", "block:2")),
            Some(Target::session("studio", "e")),
        ]
    );
    assert!(n.take_clicked().is_empty());
}

/// Settings' test names no target: its click only brings the window forward.
#[test]
fn a_click_on_the_test_opens_nothing() {
    let n = Notes::default();
    let test = Note {
        key: "test 1".into(),
        kind: None,
        title: "ASK example · Effort".into(),
        body: String::new(),
        target: None,
    };
    assert_eq!(notes::info(&test), [("test".to_owned(), "1".to_owned())]);
    n.on_click(Arc::new(|| {}))(Click {
        id: notes::id(&test),
        info: notes::info(&test),
    });
    assert_eq!(n.take_clicked(), [None]);
}

/// `inboxNotes` with `kinds`: a kind turned off, or every kind with System notifications off,
/// is seen without notifying, so turning it on again shows nothing that came meanwhile; what
/// comes after it is on notifies.
#[test]
fn a_kind_turned_off_is_seen_without_notifying_and_stays_seen() {
    use crate::settings::notifications::Prefs;
    let done = |id: &str| item(InboxKind::Done, id, Some("b"), id);
    let mut n = Notes::default();
    n.observe(&effort("local", "e", vec![]), None);
    n.set_prefs(Prefs {
        done: false,
        ..Prefs::default()
    });
    let shown = n.observe(&effort("local", "e", vec![ask("a", "q"), done("d1")]), None);
    assert_eq!(titles(&shown), ["Ask ask-a · e"]);
    n.set_prefs(Prefs {
        on: false,
        ..Prefs::default()
    });
    let all = vec![ask("a", "q"), done("d1"), ask("c", "r"), done("d2")];
    assert!(
        n.observe(&effort("local", "e", all.clone()), None)
            .is_empty()
    );
    // false → true: nothing seen while off comes back.
    n.set_prefs(Prefs::default());
    assert!(
        n.observe(&effort("local", "e", all.clone()), None)
            .is_empty()
    );
    let mut next = all;
    next.push(done("d3"));
    assert_eq!(
        titles(&n.observe(&effort("local", "e", next), None)),
        ["Done d3 · e"]
    );
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rune-attach-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn safe_name_and_upload_dir_match_the_desktop() {
    assert_eq!(attachments::safe_name("../../etc/pass wd"), "pass-wd");
    assert_eq!(attachments::safe_name(".env"), "env");
    assert_eq!(attachments::safe_name("a- b"), "a--b");
    assert_eq!(attachments::safe_name("???"), "file");
    let long = format!("{}.png", "x".repeat(150));
    assert_eq!(
        attachments::safe_name(&long),
        format!("{}.png", "x".repeat(96))
    );
    assert_eq!(
        attachments::upload_dir("/s".as_ref(), "my effort", "block:00000004-aaaa"),
        PathBuf::from("/s/my-effort/uploads/00000004")
    );
    assert_eq!(attachments::format_size(0), "0 bytes");
    assert_eq!(attachments::format_size(1), "1 KB");
    assert_eq!(attachments::format_size(25 * 1024 * 1024), "25.0 MB");
}

#[test]
fn a_send_copies_each_file_once_and_never_overwrites() {
    let dir = temp("save");
    let source = dir.join("notes one.txt");
    std::fs::write(&source, "hello").unwrap();
    let mut a = Attachment::pick(0, source).unwrap();
    let mut b = a.clone();
    let root = dir.join("state");
    let first = attachments::save(&root, "e", "block:1", &mut a, "100").unwrap();
    assert_eq!(first, root.join("e/uploads/1/100-notes-one.txt"));
    // A retried send reuses the copy.
    assert_eq!(
        attachments::save(&root, "e", "block:1", &mut a, "200").unwrap(),
        first
    );
    // The same name in the same second gets its own file.
    let second = attachments::save(&root, "e", "block:1", &mut b, "100").unwrap();
    assert_eq!(second, root.join("e/uploads/1/100-2-notes-one.txt"));
    assert_eq!(std::fs::read_to_string(second).unwrap(), "hello");
    assert_eq!(
        attachments::compose_message("  look  ", std::slice::from_ref(&first)),
        format!("look\n{}", first.display())
    );
    assert_eq!(
        attachments::compose_message("", std::slice::from_ref(&first)),
        first.display().to_string()
    );
}

#[test]
fn a_file_gone_before_the_send_is_refused_by_name() {
    let dir = temp("gone");
    let source = dir.join("gone.txt");
    std::fs::write(&source, "x").unwrap();
    let mut a = Attachment::pick(0, source.clone()).unwrap();
    std::fs::remove_file(&source).unwrap();
    let err = attachments::save(&dir, "e", "block:1", &mut a, "1").unwrap_err();
    assert_eq!(err, "gone.txt is no longer available.");
    assert_eq!(a.saved, None);
    assert!(Attachment::pick(0, dir.join("missing")).is_err());
    assert!(
        Attachment::pick(0, dir.clone())
            .unwrap_err()
            .ends_with("is not a file.")
    );
}

// --- dictation: the renderer's shared helpers, ported (engine/node/src/shared/dictation.test.ts) ---

mod dictation {
    use std::path::Path;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::super::dictation::*;
    use crate::model::Target;

    fn chunk(ms: usize, level: f32) -> Vec<f32> {
        (0..SAMPLE_RATE * ms / 1000)
            .map(|i| (i as f32 / 5.0).sin() * level * 1.414)
            .collect()
    }

    fn feed(s: &mut Segmenter, ms: usize, level: f32) -> Vec<Vec<f32>> {
        (0..ms)
            .step_by(8)
            .filter_map(|_| s.feed(&chunk(8, level)))
            .collect()
    }

    #[test]
    fn a_segment_closes_at_a_pause_after_2_s_of_speech_not_before() {
        let mut s = Segmenter::default();
        assert!(feed(&mut s, 1000, 0.2).is_empty());
        assert!(feed(&mut s, 700, 0.0).is_empty());
        assert!(feed(&mut s, 1000, 0.2).is_empty());
        let out = feed(&mut s, 650, 0.0);
        assert_eq!(out.len(), 1);
        assert!((out[0].len() as f64 / SAMPLE_RATE as f64 - 3.3).abs() < 0.05);
        assert!(s.flush().is_none());
    }

    #[test]
    fn long_speech_is_cut_at_28_s_and_quiet_counts_for_the_auto_stop() {
        let mut s = Segmenter::default();
        let out = feed(&mut s, 29_000, 0.2);
        assert_eq!(out.len(), 1);
        assert!((out[0].len() as f64 / SAMPLE_RATE as f64 - FORCE_SECONDS).abs() < 0.01);
        let mut q = Segmenter::default();
        assert!(feed(&mut q, 30_000, 0.001).is_empty());
        assert!(q.quiet_since as f64 / SAMPLE_RATE as f64 >= 29.9);
        assert!(q.should_stop());
        feed(&mut q, 100, 0.2);
        assert_eq!(q.quiet_since, 0);
        assert!((q.flush().unwrap().len() as f64 / SAMPLE_RATE as f64 - 2.1).abs() < 0.01);
        assert!(q.flush().is_none());
        feed(&mut q, 100, 0.2);
        assert!(q.flush().is_none(), "0.1 s is too short to send");
    }

    #[test]
    fn pcm_base64_is_16_bit_little_endian_clipped() {
        // [0, 32767, -32767, 32767, 16383] as the TS test reads it back.
        assert_eq!(pcm_base64(&[0.0, 1.0, -1.0, 2.0, 0.5]), "AAD/fwGA/3//Pw==");
        assert_eq!(pcm_base64(&[]), "");
        assert_eq!(pcm_base64(&[0.0, 0.0, 0.0]), "AAAAAAAA");
    }

    #[test]
    fn insert_dictated_spaces_the_text_and_puts_the_caret_after_it() {
        assert_eq!(insert_dictated("", 0, 0, " Hello. "), ("Hello.".into(), 6));
        assert_eq!(
            insert_dictated("Note:", 5, 5, "run it"),
            ("Note: run it".into(), 12)
        );
        assert_eq!(insert_dictated("a b", 1, 1, "x"), ("a x b".into(), 3));
        assert_eq!(insert_dictated("a XX b", 2, 4, "y"), ("a y b".into(), 3));
        assert_eq!(insert_dictated("keep", 4, 4, "  "), ("keep".into(), 4));
    }

    #[test]
    fn board_terms_are_the_effort_the_other_blocks_then_the_blocks_own() {
        // dictate.test.ts's `boardTerms` case, on the Board's JSON.
        let block = |id: &str, name: &str, cwd: &str, branch: serde_json::Value| serde_json::json!({"id": id, "name": name, "cwd": cwd, "branch": branch, "prs": [{"repo": "o/rex-effort"}]});
        let board = serde_json::json!({
            "name": "Mac app",
            "prs": [{"repo": "o/rex-effort"}],
            "blocks": [
                block("b1", "dictate", "/w/rex-effort-dictate", "dictate".into()),
                block("b2", "sample-worker", "/w/x/", serde_json::Value::Null),
            ],
        });
        let words = |v: &[&str]| v.iter().map(|w| w.to_string()).collect::<Vec<_>>();
        assert_eq!(
            board_terms(&board, Some("b1")),
            [
                words(&["Mac app", "rex-effort"]),
                words(&["sample-worker", "x", "rex-effort"]),
                words(&["dictate", "dictate", "rex-effort-dictate", "rex-effort"]),
            ]
        );
        assert!(board_terms(&board, None)[2].is_empty());
        assert_eq!(
            board_terms(&board, None)[1].len(),
            7,
            "every block is another's"
        );
    }

    #[test]
    fn the_models_state_reads_as_the_helper_says_it() {
        let parse = |v: serde_json::Value| Model::parse(&v);
        assert_eq!(
            parse(serde_json::json!({"state": "ready", "bytes": 1})),
            Some(Model::Ready)
        );
        assert_eq!(
            parse(serde_json::json!({"state": "missing", "bytes": 269_674_144})),
            Some(Model::Missing { bytes: 269_674_144 })
        );
        assert_eq!(
            parse(serde_json::json!({"state": "downloading", "progress": 0.5, "bytes": 1})),
            Some(Model::Downloading { progress: 0.5 })
        );
        assert_eq!(
            parse(
                serde_json::json!({"state": "error", "error": "Download failed: HTTP 500", "bytes": 1})
            ),
            Some(Model::Error("Download failed: HTTP 500".into()))
        );
        assert_eq!(
            parse(
                serde_json::json!({"state": "unavailable", "error": "Ollama is not running.", "bytes": 0})
            ),
            Some(Model::Unavailable("Ollama is not running.".into()))
        );
        assert_eq!(parse(serde_json::json!({"state": "later"})), None);
    }

    // --- which helper, and the fallbacks ---

    fn app(root: &Path, helper: bool) {
        let contents = root.join("Effort.app/Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        std::fs::write(contents.join("MacOS/Effort"), "").unwrap();
        if helper {
            let h = contents.join(HELPER);
            std::fs::create_dir_all(h.parent().unwrap()).unwrap();
            std::fs::write(h, "").unwrap();
        }
    }

    #[test]
    fn the_first_effort_app_decides_and_an_older_one_has_no_mic() {
        let root = std::env::temp_dir().join(format!("rune-dictate-find-{}", std::process::id()));
        let (user, system, other) = (root.join("user"), root.join("system"), root.join("other"));
        assert_eq!(
            find(&[user.clone(), system.clone()], |_| true),
            Found::Unavailable(NO_APP)
        );
        app(&system, true);
        let Found::Helper(argv) = find(&[user.clone(), system.clone()], |_| true) else {
            panic!()
        };
        assert_eq!(argv[..2], ["/usr/bin/env", "ELECTRON_RUN_AS_NODE=1"]);
        assert!(argv[2].ends_with("system/Effort.app/Contents/MacOS/Effort"));
        assert!(
            argv[3]
                .ends_with("system/Effort.app/Contents/Resources/app/out/main/dictate-helper.js")
        );
        // An older app first in the order is the one the engine runs too: no helper, no mic.
        app(&user, false);
        assert_eq!(
            find(&[user.clone(), system.clone()], |_| true),
            Found::Unavailable(TOO_OLD)
        );
        // An app of another identity is passed over.
        app(&other, true);
        let not_user = |c: &Path| !c.starts_with(&user);
        assert!(
            matches!(find(&[user.clone(), other.clone()], not_user), Found::Helper(a) if a[2].contains("/other/"))
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    // --- fencing: an answer lands only in its own worker's draft, in its own generation ---

    #[test]
    fn answers_land_in_order_in_the_recorded_workers_draft_and_a_cancel_drops_late_ones() {
        let (a, b) = (
            Target::worker("local", "Atlas", "block:a"),
            Target::worker("studio", "Atlas", "block:a"),
        );
        let mut d = Dictation::default();
        d.start(&a);
        d.segment(&[0.5; 4800]);
        d.segment(&[0.5; 4800]);
        assert_eq!(d.next_for(), Some(&a));
        let (to, _) = d.next(1).unwrap();
        assert_eq!(to, a);
        assert!(
            d.next(2).is_none() && d.next_for().is_none(),
            "one out at a time, so answers keep their order"
        );
        assert_eq!(
            d.answer(1, Ok("one".into())),
            Some((a.clone(), Ok("one".into())))
        );
        d.next(2).unwrap();
        assert_eq!(
            d.answer(9, Ok("stray".into())),
            None,
            "an id that is not out is ignored"
        );
        // Stop, then the last segment: still transcribed into A.
        assert_eq!(d.stop(), Some(a.clone()));
        d.last_segment(&a, &[0.5; 4800]);
        assert_eq!(
            d.answer(2, Ok("two".into())),
            Some((a.clone(), Ok("two".into())))
        );
        // Esc (or a switch) cancels: the segment still out and those queued are dropped, and
        // nothing of theirs counts as still coming.
        d.next(3).unwrap();
        d.start(&b);
        d.segment(&[0.5; 4800]);
        d.cancel();
        assert_eq!(d.pending(), 0);
        assert_eq!(d.answer(3, Ok("late".into())), None);
        assert!(d.next(4).is_none());
        // Restart on B: a new generation that answers normally; a failure frees the queue too.
        d.start(&b);
        d.segment(&[0.5; 4800]);
        d.next(5).unwrap();
        assert_eq!(
            d.answer(5, Err("The speech model is not downloaded".into())),
            Some((b.clone(), Err("The speech model is not downloaded".into())))
        );
        assert_eq!(d.pending(), 0);
    }

    // --- the helper process: framing, version, a stray native line, a crash ---

    const FAKE: &str = r#"
import json, sys
protocol = int(sys.argv[1])
print("ggml_metal_init: a native log line on stdout", flush=True)
for line in sys.stdin:
    r = json.loads(line)
    if r["op"] == "hello":
        a = {"id": r["id"], "ok": {"protocol": protocol, "ops": ["hello", "state", "models", "transcribe"], "version": "9.9.9"}}
    elif r["op"] == "transcribe":
        if r["pcm"] == "crash":
            sys.exit(3)
        a = {"id": r["id"], "ok": {"text": "heard %d bytes; %s; %s" % (len(r["pcm"]), r["terms"][0][0], r["model"])}}
    else:
        a = {"id": r["id"], "error": "dictate: unknown op"}
    print("@effort-dictate " + json.dumps(a), flush=True)
"#;

    fn fake(protocol: u64) -> (Helper, Arc<AtomicUsize>) {
        let wakes = Arc::new(AtomicUsize::new(0));
        let w = wakes.clone();
        let argv = ["python3", "-c", FAKE, &protocol.to_string()].map(String::from);
        let helper = Helper::spawn(&argv, move || {
            w.fetch_add(1, Ordering::SeqCst);
        })
        .unwrap();
        (helper, wakes)
    }

    fn answer(h: &Helper) -> (Option<u64>, Result<serde_json::Value, String>) {
        h.answers
            .recv_timeout(Duration::from_secs(10))
            .expect("an answer")
    }

    #[test]
    fn the_helper_answers_by_id_and_a_stray_line_or_another_protocol_is_not_used() {
        let (mut h, wakes) = fake(PROTOCOL);
        h.send(1, &Ask::Hello).unwrap();
        let (id, hello) = answer(&h);
        assert_eq!(id, Some(1));
        assert!(Helper::compatible(&hello.unwrap()));
        h.send(
            2,
            &Ask::Transcribe {
                pcm: "AAAA".into(),
                terms: vec![vec!["Atlas".into()]],
                model: WHISPER.into(),
            },
        )
        .unwrap();
        assert_eq!(
            answer(&h),
            (
                Some(2),
                Ok(serde_json::json!({"text": "heard 4 bytes; Atlas; whisper"}))
            )
        );
        h.send(
            3,
            &Ask::State {
                start: false,
                model: WHISPER.into(),
            },
        )
        .unwrap();
        assert_eq!(answer(&h), (Some(3), Err("dictate: unknown op".into())));
        // Each answer is handed over just before its wake.
        let start = std::time::Instant::now();
        while wakes.load(Ordering::SeqCst) < 3 {
            assert!(start.elapsed().as_secs() < 10, "a wake is missing");
            std::thread::yield_now();
        }
        // A helper from a newer or older app speaks another protocol: not used.
        let (mut newer, _) = fake(PROTOCOL + 1);
        newer.send(1, &Ask::Hello).unwrap();
        assert!(!Helper::compatible(&answer(&newer).1.unwrap()));
    }

    #[test]
    fn a_helper_that_dies_says_so_and_takes_no_more() {
        let (mut h, _) = fake(PROTOCOL);
        h.send(
            1,
            &Ask::Transcribe {
                pcm: "crash".into(),
                terms: vec![vec!["x".into()]],
                model: WHISPER.into(),
            },
        )
        .unwrap();
        assert_eq!(
            answer(&h),
            (None, Err("The dictation helper stopped.".into()))
        );
        std::thread::sleep(Duration::from_millis(100));
        assert!(h.send(2, &Ask::Hello).is_err());
        assert!(Helper::spawn(&["/nonexistent/helper".into()], || {}).is_err());
    }
}

/// Machine-dependent, so ignored: this Mac's Effort apps, and a real helper with its model.
/// `EFFORT_DICTATE_ARGV` (JSON argv of a helper) and `EFFORT_DICTATE_PCM` (16 kHz s16le speech).
#[test]
#[ignore]
fn on_this_mac_the_installed_app_and_a_real_helper() {
    use super::dictation::*;
    use std::time::Duration;
    let home = std::env::var("HOME").unwrap();
    let apps = [
        std::path::Path::new(&home).join("Applications"),
        "/Applications".into(),
    ];
    let is_effort = |c: &std::path::Path| {
        std::process::Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
            .arg(c.join("Info.plist"))
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "com.connorbell133.effort")
    };
    eprintln!("installed: {:?}", find(&apps, is_effort));
    let argv: Vec<String> =
        serde_json::from_str(&std::env::var("EFFORT_DICTATE_ARGV").unwrap()).unwrap();
    let bytes = std::fs::read(std::env::var("EFFORT_DICTATE_PCM").unwrap()).unwrap();
    let pcm: Vec<f32> = bytes
        .chunks(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
        .collect();
    let mut helper = Helper::spawn(&argv, || {}).unwrap();
    helper.send(1, &Ask::Hello).unwrap();
    let (_, hello) = helper
        .answers
        .recv_timeout(Duration::from_secs(30))
        .unwrap();
    assert!(Helper::compatible(&hello.unwrap()));
    let mut d = Dictation::default();
    let target = crate::model::Target::worker("local", "Effort", "block:a");
    d.start(&target);
    let mut s = Segmenter::default();
    for c in pcm.chunks(SAMPLE_RATE / 50) {
        if let Some(seg) = s.feed(c) {
            d.segment(&seg);
        }
    }
    d.stop();
    if let Some(last) = s.flush() {
        d.last_segment(&target, &last);
    }
    let terms = vec![vec!["Effort".to_string()], vec!["fix-login".to_string()]];
    let mut id = 1;
    while let Some((to, pcm)) = {
        id += 1;
        d.next(id)
    } {
        let ask = Ask::Transcribe {
            pcm,
            terms: terms.clone(),
            model: WHISPER.into(),
        };
        helper.send(id, &ask).unwrap();
        let (got, text) = helper
            .answers
            .recv_timeout(Duration::from_secs(60))
            .unwrap();
        let (_, text) = d
            .answer(
                got.unwrap(),
                text.map(|v| v["text"].as_str().unwrap().to_owned()),
            )
            .unwrap();
        eprintln!("{} <- {:?}", to.key("composer"), text);
    }
}

/// `needsYouTotal`: every host's and effort's actionable questions and fresh merge decisions;
/// completions and a stale merge decision do not count, nor does Settings → Notifications.
#[test]
fn the_dock_badge_counts_what_needs_you_everywhere() {
    use crate::model::{HostState, Navigator};
    let stale = InboxItem {
        actionable: false,
        ..item(InboxKind::Merge, "merge-8", None, "PR 8")
    };
    let nav = |sessions| {
        Navigator::new(
            vec![
                ("local".into(), HostState::Available),
                ("studio".into(), HostState::Available),
            ],
            sessions,
        )
    };
    let full = nav(vec![
        effort(
            "local",
            "e",
            vec![
                ask("a", "q"),
                item(InboxKind::Merge, "merge-7", None, "PR 7"),
                item(InboxKind::Done, "done-b", Some("b"), "Done"),
                stale,
            ],
        ),
        effort("studio", "e", vec![ask("a", "q")]),
    ]);
    assert_eq!(super::needs_you_total(&full), 3);
    assert_eq!(super::needs_you_total(&nav(vec![])), 0);
}

/// The window sets the badge when the count changes, also with System notifications off, and
/// clears it (records zero) once nothing needs you.
#[test]
fn the_window_follows_the_count_whatever_notifications_say() {
    use crate::model::{HostState, Navigator};
    use crate::settings::notifications::Prefs;
    let mut rt = crate::tests::window_sized((960.0, 600.0));
    let badge = |rt: &mut rune::Runtime<crate::Shell>, inbox: Vec<InboxItem>| {
        let mut out = None;
        rt.update(|s, _| {
            s.notes.set_prefs(Prefs {
                on: false,
                ..Prefs::default()
            });
            s.nav = Navigator::new(
                vec![("local".into(), HostState::Available)],
                vec![effort("local", "e", inbox)],
            );
            s.update_badge();
            out = s.notes.badge;
        });
        out
    };
    assert_eq!(badge(&mut rt, vec![ask("a", "q"), ask("b", "r")]), Some(2));
    assert_eq!(badge(&mut rt, vec![]), Some(0));
}
