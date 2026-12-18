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
