use rune::a11y::Action;
use serde_json::{Value, json};

use crate::model::{Target, item_key};
use crate::transcript_rows::{Kind, Message, Timeline, Width};

use super::{act, rect, window_sized};

fn output_fixture() -> Vec<Value> {
    serde_json::from_str::<Value>(include_str!(
        "../../../tests/fixtures/rune/transcript-kinds.json"
    ))
    .unwrap()["messages"]
        .as_array()
        .unwrap()
        .clone()
}

#[test]
fn recorded_user_keeps_the_44_point_metadata_tail_in_the_shell() {
    let target = Target::worker("local", "atlas", "b");
    let mut rt = window_sized((1280.0, 820.0));
    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.fixture_transcript(
            target.clone(),
            vec![
                json!({"id":"greeting","role":"user","text":"One source."}),
                json!({"id":"reply","role":"assistant","text":"One reply."}),
            ],
        )
    });
    rt.frame(0.0);
    let [_, y, _, h] = rect(&rt, &format!("{}:0", target.key("message")));
    let next = rect(&rt, &format!("{}:1", target.key("message")))[1];
    assert_eq!(next - y - h, 12.0 + 44.0 + 2.0);
    let model = Timeline::new(
        &target,
        0,
        &[Message {
            kind: Kind::User,
            id: Some("greeting"),
            text: "One source.",
            at: None,
        }],
        Width::Desktop,
    );
    assert_eq!(model.rows[0].geometry.outside_body(), 44);
    assert!(!model.rows[0].grouped_previous);
}

#[test]
fn a_long_unbroken_run_stays_inside_its_bubble_reply_card_and_composer() {
    let target = Target::worker("local", "atlas", "b");
    let run = "abcdefghij".repeat(40);
    let mut rt = window_sized((1280.0, 820.0));
    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.fixture_transcript(
            target.clone(),
            vec![
                json!({"id":"user","role":"user","text":format!("{run} 1")}),
                json!({"id":"plain","role":"assistant","text":format!("{run} 2")}),
                json!({"id":"rich","role":"assistant",
                    "text":format!("**See** {run} 3\n\n- `{run}` 4\n\n> {run} 5\n\n# {run} 6")}),
                json!({"id":"thought","role":"thinking","text":format!("{run} 7")}),
                json!({"id":"card","role":"tool","text":"note",
                    "tool":{"name":"rex-effort","input":"","actions":[
                        {"action":"note","at":"2026-12-17T18:00:06Z","effort":"atlas","by":"b",
                         "text":format!("{run} 8")}]}}),
            ],
        );
        s.drafts
            .insert(target.clone(), rune::TextEdit::new(format!("{run} 9")));
    });
    rt.frame(0.0);
    let inside = |e: &rune::ElementInfo, within: [f32; 4]| {
        let [x, _, w, _] = e.rect;
        let drawn = e.text_size.expect("laid-out text")[0];
        assert!(
            drawn <= w + 0.5 && x >= within[0] && x + w <= within[0] + within[2],
            "{:?}: {drawn} wide in {:?} within {within:?}",
            e.text.as_ref().map(|t| &t[t.len() - 2..]),
            e.rect
        );
    };
    let elements = rt.elements();
    let log = rect(&rt, &target.key("transcript"));
    let mut seen = 0;
    for e in &elements {
        let composer = e.key.as_deref() == Some(&target.key("composer"));
        if e.text.as_deref().is_some_and(|t| t.contains(&run)) && !composer {
            inside(e, log);
            seen += 1;
        }
    }
    assert_eq!(seen, 8);
    // The person's text keeps the bubble's 12-point padding on both sides.
    let body = rect(&rt, &format!("{}:0", target.key("message")));
    let bubble = rect(&rt, &format!("{}:0", target.key("message-author")));
    assert!(body[0] >= bubble[0] + 12.0 && body[0] + body[2] <= bubble[0] + bubble[2] - 12.0);
    inside(
        &super::element(&rt, &target.key("composer")),
        rect(&rt, &target.key("composer-row")),
    );
}

#[test]
fn projected_output_and_copy_act_on_the_current_worker_and_exact_source() {
    let target = Target::worker("local", "atlas", "b");
    let raw = "  Exact **message** 🫖\r\n\r\n/synthetic/rex-effort/fixture/uploads/sample/20261217-100006-Note.TXT\n";
    let mut records = output_fixture();
    records.insert(
        0,
        json!({"id":"synthetic:user","role":"user","text":raw,"at":"2026-12-17T18:00:08Z"}),
    );
    let mut rt = window_sized((1280.0, 900.0));
    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.fixture_transcript(target.clone(), records);
    });
    rt.frame(0.0);
    let copy = format!("{}:copy", item_key("message", &target, "synthetic:user"));
    let output = format!("{}:output", item_key("message", &target, "output:1"));
    assert!(rt.take_copy_request().is_none());
    act(&mut rt, &output, Action::Focus);
    super::press(&mut rt, rune::Key::Enter);
    assert!(
        rt.accessibility_json()
            .to_string()
            .contains("Synthetic output")
    );
    assert!(rt.take_copy_request().is_none());
    act(&mut rt, &copy, Action::Click);
    let clipboard = rt.take_copy_request().expect("one in-memory copy request");
    assert_eq!(clipboard.content().text(), raw);
    assert!(rt.complete_copy(clipboard.id().unwrap(), Ok(())));
    rt.frame(0.0);
    assert!(rt.take_copy_request().is_none());
}

#[test]
fn ambiguity_clears_projected_transcript_state_only_for_its_host_and_effort() {
    let local = Target::worker("local", "atlas", "b");
    let peer = Target::worker("studio", "atlas", "b");
    let local_effort = Target::session("local", "atlas");
    let peer_effort = Target::session("studio", "atlas");
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        for (worker, effort) in [(&local, &local_effort), (&peer, &peer_effort)] {
            s.fixture_transcript(
                worker.clone(),
                vec![json!({"id":"fixture","role":"assistant","text":"Synthetic reply"})],
            );
            s.live
                .as_mut()
                .unwrap()
                .action_boards
                .insert(effort.clone(), json!({"name":"atlas","actions":[]}));
        }
        s.apply(vec![crate::engine::Update::Failed {
            host: local.host.clone(),
            read: crate::engine::Read::Board {
                session: local.session.clone(),
            },
            code: "ambiguous_session".into(),
        }]);
    });
    super::read(&mut rt, |s| {
        let live = s.live.as_ref().unwrap();
        assert!(!live.transcript_pages.contains_key(&local));
        assert!(!live.action_boards.contains_key(&local_effort));
        assert!(live.transcript_pages.contains_key(&peer));
        assert!(live.action_boards.contains_key(&peer_effort));
    });
}

#[test]
fn desktop_transcript_reserves_the_scrollbar_only_when_the_timeline_overflows() {
    let target = Target::worker("local", "atlas", "b");
    let mut rt = window_sized((1280.0, 820.0));
    let greeting = json!({"id":"greeting","role":"user","text":"A short synthetic user row."});
    let row_key = format!("{}:row", item_key("message", &target, "greeting"));
    let copy_key = format!("{}:copy", item_key("message", &target, "greeting"));
    let transcript = target.key("transcript");
    let assert_center = |rt: &rune::Runtime<crate::Shell>, shift: f32| {
        let [left, _, width, _] = rect(rt, &transcript);
        let [x, _, row_width, _] = rect(rt, &row_key);
        let [_, _, copy_w, copy_h] = rect(rt, &copy_key);
        assert_eq!(row_width, 736.0);
        assert_eq!((copy_w, copy_h), (24.0, 24.0));
        assert!((x - (left + (width - row_width) / 2.0 - shift)).abs() < 0.1);
    };

    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.dock_closed = true;
        s.fixture_transcript(target.clone(), vec![greeting.clone()]);
    });
    rt.frame(0.0);
    rt.frame(0.0);
    assert_center(&rt, 0.0);

    let mut overflow = vec![greeting.clone()];
    overflow.extend((0..44).map(|index| {
        json!({"id":format!("line-{index}"),"role":"assistant","text":"Synthetic overflow."})
    }));
    rt.update(|s, _| s.fixture_transcript(target.clone(), overflow));
    rt.frame(0.0);
    rt.frame(0.0);
    assert_center(&rt, 3.0);

    rt.update(|s, _| s.fixture_transcript(target.clone(), vec![greeting]));
    rt.frame(0.0);
    rt.frame(0.0);
    assert_center(&rt, 0.0);
}

#[test]
fn a_bottom_aligned_transcript_has_the_responsive_composer_and_timeline_inset() {
    let target = Target::worker("local", "atlas", "b");
    let transcript = target.key("transcript");
    let closing = format!("{}:row", item_key("message", &target, "closing"));
    for (width, expected_inset) in [(1280.0, 24.0), (640.0, 24.0), (639.0, 18.0), (480.0, 18.0)] {
        let mut rt = window_sized((width, 820.0));
        let mut records: Vec<_> = (0..44)
        .map(|i| json!({"id":format!("line-{i}"),"role":"assistant","text":"Synthetic overflow."}))
        .collect();
        records.push(json!({"id":"closing","role":"assistant","text":"Closing synthetic reply."}));
        rt.update(|s, tx| {
            s.open(target.clone(), tx);
            s.dock_closed = true;
            s.fixture_transcript(target.clone(), records);
            let session = s
                .nav
                .sessions
                .iter_mut()
                .find(|session| session.host == target.host && session.id == target.session)
                .unwrap();
            let worker = session
                .workers
                .iter_mut()
                .find(|worker| Some(worker.id.as_str()) == target.worker.as_deref())
                .unwrap();
            worker.state.clear();
        });
        rt.frame(0.0);
        rt.settle_all();
        rt.frame(0.0);
        rt.update(|_, tx| tx.scroll_to_instant(transcript.clone(), 0.0, 10000.0));
        rt.settle_all();
        rt.frame(0.0);

        // The reference has two independent spacers after its final timeline row:
        // ChatView's composer overlay is pt-1.5 sm:pt-2 (6/8 points) and
        // MessagesTimeline adds an h-3 sm:h-4 footer (12/16 points). The native
        // composer already occupies its own height outside the transcript.
        let [_, viewport_y, _, viewport_h] = rect(&rt, &transcript);
        let [_, last_y, _, last_h] = rect(&rt, &closing);
        let inset = viewport_y + viewport_h - (last_y + last_h);
        assert!(
            (inset - expected_inset).abs() <= 0.1,
            "at {width}pt, the last row must end {expected_inset}pt above the composer, got {inset}"
        );
        assert!(
            super::node(&super::tree(&rt), "conversation-status").is_none(),
            "an empty worker state must not create a phantom timeline status row"
        );
    }
}

#[test]
fn recorded_note_and_received_card_match_the_desktop_heights_and_keep_scoped_controls() {
    let target = Target::worker("local", "atlas", "b");
    let mut rt = window_sized((1280.0, 820.0));
    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.dock_closed = true;
        s.fixture_transcript(
            target.clone(),
            vec![
                json!({
                    "id":"action:note", "role":"tool", "text":"note",
                    "tool":{"name":"rex-effort","input":"","actions":[
                        {"action":"note","at":"2026-12-17T18:00:06Z","effort":"atlas","by":"b",
                         "text":"Synthetic recorded action card."}
                    ]},
                }),
                json!({
                    "id":"action:send", "role":"tool", "text":"send",
                    "tool":{"name":"rex-effort","input":"","actions":[
                        {"action":"send","at":"2026-12-17T18:00:07Z","effort":"atlas","block":"b",
                         "by":"app","name":"Worker B","text":"First.\nSecond.\nThird.\nFourth."}
                    ]},
                }),
            ],
        );
    });
    rt.frame(0.0);
    rt.settle_all();
    rt.frame(0.0);
    let note = item_key("message", &target, "action:note");
    let send = item_key("message", &target, "action:send");
    let row_height = |rt: &rune::Runtime<crate::Shell>, id: &str| rect(rt, &format!("{id}:row"))[3];
    // The measured card borders enclose 66 pt and approximately 125.5 pt, plus pb-2 per row.
    assert!((row_height(&rt, &note) - 74.0).abs() <= 1.0);
    let folded = row_height(&rt, &send);
    assert!((folded - 133.5).abs() <= 1.0);
    let open_effort = format!("{note}:action:note:atlas:2026-12-17T18%3A00%3A06Z::b:open");
    let action_text = format!("{send}:action:send:atlas:2026-12-17T18%3A00%3A07Z:b:app:text");
    assert_eq!(rect(&rt, &open_effort)[3], 32.0);
    act(&mut rt, &action_text, Action::Focus);
    super::press(&mut rt, rune::Key::Enter);
    rt.settle_all();
    rt.frame(0.0);
    let nodes = super::tree(&rt);
    let action = super::node(&nodes, &action_text).expect("the original action text remains keyed");
    assert!(super::has_state(&action, "expanded"));
    let expanded = row_height(&rt, &send);
    assert!(
        (expanded - folded - 16.0).abs() <= 1.0,
        "folded {folded}, expanded {expanded}"
    );
    assert!(
        action["description"]
            .as_str()
            .unwrap()
            .contains("on host local")
    );
    let note = super::node(&nodes, &open_effort).expect("the original destination remains keyed");
    assert_eq!(note["role"], "link");
    assert_eq!(note["name"], "Open effort");
    assert_eq!(
        note["description"],
        "Opens the recorded destination in atlas on host local."
    );
}

#[test]
fn command_output_composites_the_shared_surface_and_keyboard_outline() {
    use crate::theme::Palette;
    use crate::transcript_rows::presentation::{control_ring, output_background, summary_ring};

    let dark = Palette::new(true);
    let light = Palette::new(false);
    assert_eq!(output_background(&dark), rune::Color::srgb(0x1a1a1a));
    assert_eq!(output_background(&light), rune::Color::srgb(0xfdfdfd));
    assert_eq!(control_ring(&dark), rune::Color::srgb(0x4269e8));
    assert_eq!(control_ring(&light), light.ring);
    let measured = rune::Color::srgb(0x2b3f7e).premul_srgb(1.0);
    let ring = summary_ring(&dark).premul_srgb(1.0);
    assert!(
        ring.iter()
            .zip(measured)
            .all(|(got, expected)| (got - expected).abs() <= 3.0 / 255.0)
    );
}

#[test]
fn received_cards_attribute_the_recorded_sender_and_keep_the_exact_link() {
    use crate::model::{Session, SessionKind, Worker};

    let recipient = Target::worker("local", "fixture", "block:synthetic");
    let sender = Target::worker("studio", "fixture", "block:synthetic");
    let record = output_fixture()
        .into_iter()
        .find(|row| row["id"] == "action:loose")
        .unwrap();
    let mut rt = window_sized((1280.0, 820.0));
    rt.update(|s, tx| {
        for (host, name) in [("local", "Local recipient"), ("studio", "Studio sender")] {
            s.nav.sessions.push(Session {
                host: host.into(),
                id: "fixture".into(),
                name: "Fixture".into(),
                label: None,
                kind: SessionKind::Effort,
                workers: vec![Worker {
                    id: "block:synthetic".into(),
                    name: name.into(),
                    state: if host == "studio" {
                        "blocked"
                    } else {
                        "working"
                    }
                    .into(),
                    ..Worker::default()
                }],
                inbox: vec![],
            });
        }
        s.open(recipient.clone(), tx);
        s.dock_closed = true;
        s.fixture_transcript(recipient.clone(), vec![record.clone()]);
    });
    rt.frame(0.0);
    rt.settle_all();
    rt.frame(0.0);

    let message = item_key("message", &recipient, "action:loose");
    let link = format!(
        "{message}:action:send:fixture:2026-12-17T18%3A01%3A00Z:block%3Asynthetic:app:open"
    );
    let control = super::node(&super::tree(&rt), &link).expect("the recorded sender is routable");
    assert_eq!(control["role"], "link");
    assert_eq!(control["name"], "Open conversation");
    assert_eq!(
        control["description"],
        "Opens the recorded destination in fixture on host studio."
    );
    assert!(
        control["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "focus")
    );
    assert!(
        control["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "click")
    );

    let link_path = super::element(&rt, &link).path + "/";
    let labels: Vec<_> = rt
        .elements()
        .into_iter()
        .filter(|e| e.path.starts_with(&link_path))
        .filter_map(|e| e.text)
        .collect();
    assert!(
        labels.contains(&"Studio sender".into()),
        "received title row: {labels:?}"
    );
    assert!(!labels.contains(&"Local recipient".into()));
    assert!(!labels.contains(&"Effort app".into()));

    // SentCard uses the raw recorded endpoint's Rex state, not the viewer's
    // state or its derived shared status. A blocked worker without an Inbox
    // ask still has the reference's warning-colored StateDot.
    let dot_key = format!("{link}:state-dot");
    let dot = super::element(&rt, &dot_key);
    let [x, y, w, _] = rect(&rt, &link);
    assert!(super::near(
        dot.rect,
        [x + w - 41.0, y + 13.0, 6.0, 6.0],
        0.1
    ));
    assert_eq!(dot.fill, crate::theme::Palette::new(false).warning);
    assert!(super::node(&super::tree(&rt), &dot_key).is_none());
    rt.update(|s, _| {
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|s| s.host == "studio" && s.id == "fixture")
            .unwrap();
        session.workers[0].state = "done".into();
    });
    rt.frame(0.0);
    assert_eq!(
        super::element(&rt, &dot_key).fill,
        crate::theme::Palette::new(false).success
    );

    // A source whose identity is known but whose owner is not available must stay
    // noninteractive. It is still attributable to a recorded sender, not the app.
    let mut unresolved = record.clone();
    unresolved["tool"]["actions"][0]["source"]["host"] = json!("attic");
    rt.update(|s, _| s.fixture_transcript(recipient.clone(), vec![unresolved]));
    rt.frame(0.0);
    assert!(super::node(&super::tree(&rt), &link).is_none());
    assert!(
        !rt.elements()
            .iter()
            .any(|e| e.key.as_deref() == Some(dot_key.as_str()))
    );
    let row_path = super::element(&rt, &format!("{message}:row")).path + "/";
    let row_labels = |rt: &rune::Runtime<crate::Shell>| {
        rt.elements()
            .into_iter()
            .filter(|e| e.path.starts_with(&row_path))
            .filter_map(|e| e.text)
            .collect::<Vec<_>>()
    };
    let labels = row_labels(&rt);
    assert!(
        labels.contains(&"Sender".into()),
        "unresolved title row: {labels:?}"
    );
    assert!(!labels.contains(&"Effort app".into()));
    for (by, fallback) in [("app", "Effort app"), ("board", "Board")] {
        let mut source_free = record.clone();
        let action = source_free["tool"]["actions"][0].as_object_mut().unwrap();
        action.remove("source");
        action.insert("by".into(), json!(by));
        rt.update(|s, _| s.fixture_transcript(recipient.clone(), vec![source_free]));
        rt.frame(0.0);
        let labels = row_labels(&rt);
        assert!(
            labels.contains(&fallback.into()),
            "source-free title row: {labels:?}"
        );
    }

    rt.update(|s, _| s.fixture_transcript(recipient.clone(), vec![record]));
    rt.frame(0.0);
    act(&mut rt, &link, Action::Focus);
    super::press(&mut rt, rune::Key::Enter);
    assert_eq!(
        super::read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(sender)
    );
}
