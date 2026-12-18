use super::*;
use crate::model::transcript_tool::ResultState;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../tests/fixtures/rune/tool-rows.json")).unwrap()
}

fn tool(message: &Value) -> Option<Tool> {
    Tool::from_message(
        message["role"].as_str().unwrap(),
        message["text"].as_str().unwrap(),
        &message["tool"],
        &message["at"],
    )
}

#[test]
fn consecutive_tools_fold_before_the_latest_group_and_keep_the_prose() {
    let fixture = fixture();
    let messages = fixture["messages"].as_array().unwrap();
    let tools: Vec<_> = messages.iter().map(tool).collect();
    let rows = timeline(
        messages
            .iter()
            .zip(&tools)
            .map(|(value, tool)| Some((value["id"].as_str()?, tool.as_ref()?))),
    );
    let [
        Row::Message(0),
        Row::Work(first),
        Row::Message(3),
        Row::Work(last),
        Row::Message(6),
    ] = rows.as_slice()
    else {
        panic!("transcript order changed: {rows:?}");
    };
    assert!(first.collapsible);
    assert!(!last.collapsible);
    assert_eq!(first.summary(), "Read a file, used a tool");
    assert_eq!(
        first.entries.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
        ["read:1", "example:2"],
    );
    assert_eq!(last.entries[0].0, "pending:3");
    assert_eq!(last.entries[1].0, "legacy:4");
}

#[test]
fn disclosures_follow_message_ids_across_hosts_and_result_updates() {
    let fixture = fixture();
    let pending = &fixture["messages"][4];
    let result = &fixture["result"];
    let target = Target::worker("local", "effort", "block:shared");
    let other = Target::worker("office", "effort", "block:shared");
    let pending_tool = tool(pending).unwrap();
    let finished = tool(result).unwrap();
    assert_eq!(pending_tool.result, ResultState::Pending);
    assert_eq!(finished.result, ResultState::Finished);
    let pending_id = pending["id"].as_str().unwrap();
    let returned_id = result["id"].as_str().unwrap();
    let entry_key = format!("{}:toggle", item_key("work-entry", &target, pending_id));
    let mut state = Disclosures::default();
    state.toggle(&entry_key, &[]);
    let updated = timeline([None, Some((returned_id, &finished)), None]);
    let Row::Work(group) = &updated[1] else {
        panic!("result lost its activity row");
    };
    assert!(state.expanded(&format!(
        "{}:toggle",
        item_key("work-entry", &target, group.entries[0].0)
    )));
    assert!(!state.expanded(&format!(
        "{}:toggle",
        item_key("work-entry", &other, group.entries[0].0)
    )));
    assert_ne!(group.key(&target), group.key(&other));
    let group_key = format!("{}:toggle", group.key(&target));
    assert_ne!(group_key, entry_key);
    assert_eq!(
        group.entries[0].1.detail(),
        "{\n  \"query\": \"sample phrase\"\n}\n\nFound one example phrase."
    );
    state.toggle(&group_key, &[]);
    state.toggle(&group_key, std::slice::from_ref(&entry_key));
    assert!(!state.expanded(&entry_key));
}

#[test]
fn malformed_and_legacy_fields_keep_recorded_text_and_never_create_actions() {
    let fixture = fixture();
    let legacy = tool(&fixture["messages"][5]).unwrap();
    assert_eq!(legacy.name, "Tool");
    assert_eq!(legacy.detail(), "Recorded legacy input.");
    assert_eq!(legacy.result, ResultState::Unknown);
    assert!(legacy.can_expand());

    let missing = Tool::from_message("tool", "", &Value::Null, &Value::Null).unwrap();
    assert!(!missing.can_expand());
    assert!(Tool::from_message("assistant", "Search", &Value::Null, &Value::Null).is_none());
    let fake_actions = serde_json::json!({"actions": [{"type": "execute"}], "output": 42});
    assert!(
        !Tool::from_message("tool", "", &fake_actions, &Value::Null)
            .unwrap()
            .can_expand()
    );
}

#[test]
fn summaries_keep_renderer_key_precedence_and_legacy_fallbacks() {
    assert_eq!(
        input_summary(r#"{"query":"ignored","command":"sample\n   text"}"#),
        "sample text"
    );
    assert_eq!(input_summary(r#"{"z":"first","a":"second"}"#), "first");
    assert_eq!(
        input_summary(r#"{"z":"first","10":"ten","2":"two"}"#),
        "two"
    );
    assert_eq!(
        input_summary(r#"{"command":7,"path":"example.txt"}"#),
        "example.txt"
    );
    for input in [
        "{}",
        "[\"sample\"]",
        "plain input",
        "{\"z\":\"invalid\"} trailing",
    ] {
        assert_eq!(input_summary(input), input);
    }
}

#[test]
fn activity_controls_expose_disclosure_state_and_fit_renderer_geometry() {
    use rune::a11y::Action;
    use rune::{Env, Key, KeyEvent, Runtime, col};

    fn find<'a>(node: &'a Value, key: &str) -> Option<&'a Value> {
        if node["key"] == key {
            return Some(node);
        }
        node["children"]
            .as_array()?
            .iter()
            .find_map(|child| find(child, key))
    }

    let target = Target::worker("local", "effort", "block:shared");
    let fold = format!("{}:toggle", item_key("work-group", &target, "read:1"));
    let call = item_key("work-entry", &target, "read:1");
    let toggle = format!("{call}:toggle");
    let detail = format!("{call}:detail");
    let mut rt = Runtime::new(
        crate::Shell::from_fixture(),
        |s, _| {
            let fixture = fixture();
            let messages = fixture["messages"].as_array().unwrap();
            let read = tool(&messages[1]).unwrap();
            let example = tool(&messages[2]).unwrap();
            let target = Target::worker("local", "effort", "block:shared");
            let group = Group {
                first_message: 1,
                entries: vec![("read:1", &read), ("example:2", &example)],
                collapsible: true,
            };
            col().child(view::group(
                s,
                &target,
                "Worker A",
                &group,
                &crate::theme::Palette::new(true),
            ))
        },
        (480.0, 480.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    let heading = find(&tree, &fold).unwrap();
    assert_eq!(heading["role"], "button");
    assert_eq!(heading["name"], "Read a file, used a tool");
    assert!(
        heading["description"]
            .as_str()
            .unwrap()
            .contains("Worker A in effort on host local")
    );
    assert!(
        heading["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action == "click")
    );
    assert!(find(&tree, &toggle).is_none());
    assert_eq!(rt.presented(&fold).unwrap().0[3], 28.0);

    assert!(rt.accessibility_action(&fold, Action::Focus, None));
    rt.frame(0.0);
    rt.key(KeyEvent {
        key: Key::Enter,
        mods: Default::default(),
    });
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    assert!(
        find(&tree, &fold).unwrap()["states"]
            .as_array()
            .unwrap()
            .iter()
            .any(|state| state == "expanded")
    );
    let row = find(&tree, &toggle).unwrap();
    assert_eq!(row["name"], "Read sample/notes.txt");
    assert_eq!(row["role"], "button");
    assert_eq!(rt.presented(&toggle).unwrap().0[3], 24.0);
    assert!(rt.accessibility_action(&toggle, Action::Focus, None));
    rt.frame(0.0);
    rt.key(KeyEvent {
        key: Key::Text(" ".into()),
        mods: Default::default(),
    });
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    assert!(
        find(&tree, &toggle).unwrap()["states"]
            .as_array()
            .unwrap()
            .iter()
            .any(|state| state == "expanded")
    );
    assert!(
        find(&tree, &detail).unwrap()["name"]
            .as_str()
            .unwrap()
            .ends_with("Example notes.")
    );
    assert_eq!(
        rt.presented(&detail).unwrap().0[0] - rt.presented(&toggle).unwrap().0[0],
        30.0
    );
}

#[test]
fn assistant_metadata_is_reserved_before_each_work_group() {
    use crate::engine::Message;
    use crate::tests::{act, open_by_keyboard, rect, window_sized};
    use rune::a11y::Action;

    let target = Target::worker("local", "atlas", "b");
    let fixture = fixture();
    let to_line = |value: &Value| {
        crate::live::line(
            Message {
                id: value["id"].as_str().unwrap().into(),
                role: value["role"].as_str().unwrap().into(),
                text: value["text"].as_str().unwrap().into(),
                sender: Value::Null,
                tool: tool(value),
            },
            None,
        )
    };
    let mut lines: Vec<_> = fixture["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(to_line)
        .collect();
    lines.insert(
        0,
        to_line(&serde_json::json!({
            "id": "first-assistant", "role": "assistant", "text": "One more note."
        })),
    );

    let mut rt = window_sized((1280.0, 820.0));
    rt.update(|s, _| {
        let worker = s
            .nav
            .sessions
            .iter_mut()
            .find(|session| session.host == target.host && session.id == target.session)
            .and_then(|session| {
                session
                    .workers
                    .iter_mut()
                    .find(|worker| Some(&worker.id) == target.worker.as_ref())
            })
            .unwrap();
        worker.output = lines;
    });
    rt.frame(0.0);
    open_by_keyboard(&mut rt, &target);

    let prose = |i| format!("{}:{i}", target.key("message"));
    let first = format!("{}:toggle", item_key("work-group", &target, "read:1"));
    let second = format!("{}:toggle", item_key("work-entry", &target, "pending:3"));
    let last_in_first = format!("{}:toggle", item_key("work-entry", &target, "example:2"));
    let gap = |rt: &rune::Runtime<crate::Shell>, from: &str, to: &str| {
        let [_, y, _, height] = rect(rt, from);
        rect(rt, to)[1] - (y + height)
    };

    // A contiguous reply has only py-0.5 and pb-1 between its text and the next row.
    assert_eq!(gap(&rt, &prose(0), &prose(1)), 8.0);
    // Each reply before work keeps its own invisible metadata row.
    assert_eq!(gap(&rt, &prose(1), &first), 40.0);
    assert_eq!(gap(&rt, &prose(4), &second), 40.0);
    // WorkLogBlock adds eight points below a folded group, with another four below an open list.
    assert_eq!(gap(&rt, &first, &prose(4)), 10.0);
    act(&mut rt, &first, Action::Click);
    rt.settle_all();
    rt.frame(0.0);
    assert_eq!(gap(&rt, &last_in_first, &prose(4)), 14.0);
    assert_eq!(gap(&rt, &prose(4), &second), 40.0);
}

#[test]
fn repeated_tool_help_identifies_the_exact_message_and_namesake_worker() {
    use crate::Shell;
    use crate::model::{HostState, Navigator, Session, SessionKind, Worker};
    use crate::tests::{node, tree};
    use crate::theme::Palette;
    use crate::transcript_rows::Width;
    use rune::{Env, Runtime, col};
    use serde_json::json;

    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/rune/transcript-tool-metadata.json"
    ))
    .unwrap();
    let mut descriptions = HashSet::new();
    for scope in fixture["targets"].as_array().unwrap() {
        let field = |name: &str| scope[name].as_str().unwrap();
        let target = Target::worker(field("host"), field("effort"), field("worker"));
        let worker = Worker {
            id: field("worker").into(),
            name: fixture["workerName"].as_str().unwrap().into(),
            ..Worker::default()
        };
        let session = Session {
            host: target.host.clone(),
            id: target.session.clone(),
            name: fixture["effortName"].as_str().unwrap().into(),
            label: None,
            kind: SessionKind::Effort,
            workers: vec![worker],
            inbox: vec![],
        };
        let records = fixture["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|record| {
                let id = &record[1];
                if record[0] == "output" {
                    return json!({"id": id, "role": "output", "text": fixture["output"]});
                }
                let mut projection = fixture["tool"].clone();
                if record[0] == "attached" {
                    projection["actions"] = json!([{
                        "action": "note", "effort": target.session, "by": field("worker"),
                        "at": fixture["at"], "text": "Synthetic action annotation."
                    }]);
                }
                json!({
                    "id": id, "role": "tool", "text": "Bash", "at": fixture["at"],
                    "tool": projection
                })
            })
            .collect();

        let key = |purpose, id, suffix| format!("{}:{suffix}", item_key(purpose, &target, id));
        let group_a = key("work-group", "alpha-1", "toggle");
        let group_b = key("work-group", "beta-1", "toggle");
        let mut shell = Shell::from_fixture();
        shell.nav = Navigator::new(
            vec![(target.host.clone(), HostState::Available)],
            vec![session],
        );
        shell.nav.open(target.clone());
        assert_eq!(shell.nav.open_target(), Some(&target));
        shell.fixture_transcript(target.clone(), records);
        // Seed open groups so the test inspects their children without pressing any control.
        shell.tool_rows.toggle(&group_a, &[]);
        shell.tool_rows.toggle(&group_b, &[]);

        let mut rt = Runtime::new(
            shell,
            |s, _| {
                let target = s.nav.open_target().expect("the fixture selects its worker");
                let session = s.nav.session(&target.host, &target.session).unwrap();
                let worker = s.nav.worker(target).unwrap();
                col().children(crate::transcript_view::rows(
                    s,
                    target,
                    session,
                    worker,
                    Width::Desktop,
                    &Palette::new(true),
                ))
            },
            (1280.0, 820.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);
        let nodes = tree(&rt);
        let group_a = node(&nodes, &group_a).unwrap();
        let group_b = node(&nodes, &group_b).unwrap();
        assert_eq!(group_a["name"], group_b["name"]);
        let call_1 = node(&nodes, &key("work-entry", "alpha-1", "toggle")).unwrap();
        let call_2 = node(&nodes, &key("work-entry", "alpha-2", "toggle")).unwrap();
        assert_eq!(call_1["name"], call_2["name"]);
        let output_1 = node(&nodes, &key("message", "summary-1", "output")).unwrap();
        let output_2 = node(&nodes, &key("message", "summary-2", "output")).unwrap();
        assert_eq!(output_1["name"], output_2["name"]);

        let scope = format!(
            "Namesake Worker in {} on host {} (worker ID {})",
            field("effort"),
            field("host"),
            field("worker")
        );
        for (control, occurrence) in [
            (group_a, "messages 1 through 2"),
            (group_b, "messages 4 through 5"),
            (call_1, "message 1"),
            (call_2, "message 2"),
            (output_1, "message 3"),
            (output_2, "message 6"),
            (
                node(&nodes, &key("work-entry", "latest", "toggle")).unwrap(),
                "message 7",
            ),
            (
                node(&nodes, &key("work-entry", "attached", "toggle")).unwrap(),
                "message 8",
            ),
        ] {
            assert_eq!(control["role"], "button");
            let help = control["description"].as_str().unwrap();
            assert!(help.contains(&format!(
                "{scope}, {occurrence} in the displayed transcript"
            )));
            assert!(!help.contains("synthetic-input-marker"));
            assert!(!help.contains("synthetic-result-marker"));
            assert!(!help.contains("synthetic-summary-output-marker"));
            assert!(
                descriptions.insert(help.to_owned()),
                "duplicate help: {help}"
            );
        }
    }
    assert_eq!(descriptions.len(), 32);
}
