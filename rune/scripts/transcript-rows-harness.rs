//! Offline harness. The Copy sink is a memory-only string, and upload paths are inert fixtures.

#[allow(dead_code)]
#[path = "../src/model.rs"]
mod model;
#[allow(dead_code)]
#[path = "../src/theme.rs"]
mod theme;
#[path = "../src/transcript_rows.rs"]
mod transcript_rows;

use std::collections::HashSet;

use model::{Author, Line, Target};
use serde_json::{Value, json};
use transcript_rows::projected::{ActionKind, CardEffect, Projected};
use transcript_rows::{Bubble, CopyTarget, Kind, Message, Reveal, Timeline, Upload, Width};

fn kind_fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../tests/fixtures/rune/transcript-kinds.json"
    ))
    .unwrap()
}

fn projected(fixture: &Value, accepts_actions: bool) -> Vec<Projected<'_>> {
    fixture["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|raw| Projected::read(raw, accepts_actions))
        .collect()
}

#[test]
fn projected_roles_preserve_bytes_and_interrupt_grouping() {
    let fixture = kind_fixture();
    let projected = projected(&fixture, true);
    let target = Target::worker("local", "fixture", "block:synthetic");
    let timeline = Timeline::from_projected(&target, 1, &projected, Width::Desktop);
    let kinds = [
        Kind::Assistant,
        Kind::Assistant,
        Kind::System,
        Kind::Thinking,
        Kind::Output,
        Kind::Raw,
        Kind::Raw,
        Kind::Tool,
        Kind::Actions,
        Kind::Actions,
        Kind::Assistant,
    ];
    assert_eq!(
        timeline.rows.iter().map(|r| r.kind).collect::<Vec<_>>(),
        kinds
    );
    for (i, row) in timeline.rows.iter().enumerate() {
        assert_eq!(
            row.body.as_ref(),
            fixture["messages"][i]["text"].as_str().unwrap()
        );
    }
    assert!(timeline.rows[0].grouped_next && !timeline.rows[1].grouped_next);
    assert!(!timeline.rows[10].grouped_previous);
    assert!(timeline.control(2, "Worker", "Fixture").is_none());
    assert!(timeline.control(3, "Worker", "Fixture").is_none());
    assert!(timeline.control(4, "Worker", "Fixture").is_none());
    assert!(!projected[8].action_work_entry());
    assert!(projected[9].action_work_entry());
}

#[test]
fn board_actions_match_electron_on_partial_history_and_parallel_calls() {
    use transcript_rows::placement::place;
    let fixture = kind_fixture();
    let placement = &fixture["placement"];
    let target = Target::worker("local", "fixture", "block:synthetic");
    let board_target = Target::session("local", "fixture");
    let board = &placement["board"];
    let messages = placement["messages"].as_array().unwrap();
    let placed = place(&target, &board_target, board, messages, false).unwrap();
    let ids: Vec<_> = placed.iter().map(|r| &r["id"]).collect();
    assert_eq!(json!(ids), placement["partialIds"]);
    assert_eq!(
        placed[1]["tool"]["actions"][0]["text"],
        "Inside overlapping calls"
    );
    assert!(placed[2]["tool"]["actions"].is_null());
    assert_eq!(placed.last().unwrap()["text"], "Exact reply\r\n");
    assert_eq!(
        place(&target, &board_target, board, messages, true).unwrap()[0]["id"],
        "action:2026-12-17T18:00:01Z:note:"
    );
    let namesake = Target::session("studio", "fixture");
    assert!(place(&target, &namesake, board, messages, false).is_none());
    let partial = Value::Null;
    assert!(place(&target, &board_target, &partial, messages, false).is_none());
}

#[test]
fn output_toggle_uses_original_bytes_and_scoped_stable_control() {
    let mut fixture = kind_fixture();
    let target = Target::worker("local", "fixture", "block:synthetic");
    let remote = Target::worker("studio", "fixture", "block:synthetic");
    let mut open = HashSet::new();
    let prepared = projected(&fixture, true);
    let timeline = Timeline::from_projected(&target, 5, &prepared, Width::Desktop);
    let control = timeline
        .output_disclosure(4, "Fixture Worker on local", &open)
        .unwrap();
    assert_eq!(
        control.id,
        "message:local:fixture:block%3Asynthetic:output%3A1:output"
    );
    assert_eq!(control.name, "command output");
    assert!(control.help.contains("Fixture Worker on local"));
    assert!(!control.help.contains("Synthetic output"));
    assert!(!control.expanded);
    let event = CopyTarget {
        scope: target.clone(),
        generation: 5,
        control_id: control.id.clone(),
    };
    assert!(timeline.activate_output(&event, &mut open));
    assert!(
        timeline
            .output_disclosure(4, "Fixture Worker on local", &open)
            .unwrap()
            .expanded
    );
    assert!(
        !Timeline::from_projected(&remote, 5, &prepared, Width::Desktop)
            .activate_output(&event, &mut open)
    );
    assert!(
        !Timeline::from_projected(&target, 6, &prepared, Width::Desktop)
            .activate_output(&event, &mut open)
    );
    fixture["messages"].as_array_mut().unwrap().swap(2, 4);
    fixture["messages"][2]["text"] = json!("  Updated\r\n");
    let changed = projected(&fixture, true);
    let current = Timeline::from_projected(&target, 5, &changed, Width::Desktop);
    assert_eq!(current.rows[2].body, "  Updated\r\n");
    let same_control = current.output_disclosure(2, "", &open).unwrap();
    assert_eq!(same_control.id, control.id);
    assert!(same_control.expanded);
    assert!(current.activate_output(&event, &mut open));
    assert!(open.is_empty());
}

#[test]
fn typed_cards_have_explicit_read_only_effects_and_verified_destinations() {
    let mut fixture = kind_fixture();
    let target = Target::worker("local", "fixture", "block:synthetic");
    let remote = Target::worker("studio", "fixture", "block:synthetic");
    let mut open = HashSet::new();
    let available = HashSet::from([remote.clone()]);
    let entries = projected(&fixture, true);
    let timeline = Timeline::from_projected(&target, 5, &entries, Width::Desktop);
    let cards = timeline.cards(8, &available);
    assert_eq!(
        cards.iter().map(|c| c.title.as_str()).collect::<Vec<_>>(),
        ["Received", "Reported done"]
    );
    assert_eq!(cards[0].text, Some("  received synthetic\r\n"));
    assert_eq!(cards[0].action.kind, ActionKind::Send);
    assert_eq!(cards[1].report_path, Some("/synthetic/report.md"));
    assert!(cards[1].link().is_none());
    let clipped = cards[0]
        .text_disclosure(&open, "Fixture Worker on local")
        .unwrap();
    let link = cards[0].link().unwrap();
    assert!(link.help.contains("fixture on host studio"));
    assert!(!link.help.contains("received synthetic"));
    let event = CopyTarget {
        scope: target.clone(),
        generation: 5,
        control_id: link.id.clone(),
    };
    assert_eq!(
        timeline.activate_card(&event, &HashSet::new(), &mut open),
        None
    );
    assert_eq!(
        timeline.activate_card(&event, &available, &mut open),
        Some(CardEffect::Open(remote))
    );
    let text_event = CopyTarget {
        control_id: clipped.id,
        ..event.clone()
    };
    assert_eq!(
        timeline.activate_card(&text_event, &available, &mut open),
        Some(CardEffect::TextChanged)
    );
    let only_ask = timeline.cards(9, &available);
    assert_eq!(only_ask.len(), 1); // No renderer for keys or unknown actions.
    assert_eq!(only_ask[0].title, "Needs you");
    assert_eq!(only_ask[0].text, Some("  What next?\n"));

    fixture["messages"].as_array_mut().unwrap().swap(8, 2);
    fixture["messages"][2]["tool"]["actions"]
        .as_array_mut()
        .unwrap()
        .reverse();
    let entries = projected(&fixture, true);
    let timeline = Timeline::from_projected(&target, 5, &entries, Width::Desktop);
    let cards = timeline.cards(2, &available);
    assert_eq!(cards[1].link().unwrap().id, link.id);
    assert!(cards[1].text_disclosure(&open, "").unwrap().expanded);
    assert_eq!(
        timeline.activate_card(&text_event, &available, &mut open),
        Some(CardEffect::TextChanged)
    );
    assert!(open.is_empty());
}

#[test]
fn old_and_ambiguous_projections_keep_text_without_active_controls() {
    let mut fixture = kind_fixture();
    let target = Target::worker("local", "fixture", "block:synthetic");
    let old = projected(&fixture, false);
    let timeline = Timeline::from_projected(&target, 1, &old, Width::Desktop);
    assert_eq!(timeline.rows[8].kind, Kind::Tool);
    assert_eq!(timeline.rows[8].body, "send");
    assert!(timeline.cards(8, &HashSet::new()).is_empty());
    let first = fixture["messages"][8]["tool"]["actions"][0].clone();
    fixture["messages"][8]["tool"]["actions"]
        .as_array_mut()
        .unwrap()
        .push(first);
    let duplicate = fixture["messages"][4].clone();
    fixture["messages"].as_array_mut().unwrap().push(duplicate);
    let projected = projected(&fixture, true);
    let timeline = Timeline::from_projected(&target, 1, &projected, Width::Desktop);
    let cards = timeline.cards(
        8,
        &HashSet::from([Target::worker("studio", "fixture", "block:synthetic")]),
    );
    for index in [0, 2] {
        assert!(cards[index].link().is_none());
        assert!(cards[index].text_disclosure(&HashSet::new(), "").is_none());
        assert!(cards[index].text.is_some());
    }
    assert!(timeline.output_disclosure(4, "", &HashSet::new()).is_none());
    assert!(timeline.rows[4].body.contains("Synthetic output"));
}

#[test]
fn native_elements_expose_a_keyboard_disclosure_and_memory_only_copy() {
    use rune::a11y::Action;
    use rune::{Env, Key, KeyEvent, Runtime, col, text};
    use std::rc::Rc;
    use transcript_rows::presentation::{self, Press, Prose};

    struct State {
        open: HashSet<String>,
        clipboard: String,
    }
    fn find<'a>(node: &'a Value, key: &str) -> Option<&'a Value> {
        if node["key"] == key {
            return Some(node);
        }
        node["children"]
            .as_array()?
            .iter()
            .find_map(|child| find(child, key))
    }
    let target = Target::worker("local", "fixture", "block:synthetic");
    let mut rt = Runtime::new(
        State {
            open: HashSet::new(),
            clipboard: String::new(),
        },
        |s, _| {
            let row_fixture = fixture();
            let kinds = kind_fixture();
            let scope = Target::worker("local", "fixture", "block:synthetic");
            let input = projected(&kinds, true);
            let special = Timeline::from_projected(&scope, 1, &input, Width::Desktop);
            let prose = Timeline::new(&scope, 1, &messages(&row_fixture), Width::Desktop);
            let press: Press<State> = Rc::new(|s, id, _| {
                let kinds = kind_fixture();
                let fixture = fixture();
                let scope = Target::worker("local", "fixture", "block:synthetic");
                let event = CopyTarget {
                    scope: scope.clone(),
                    generation: 1,
                    control_id: id.to_owned(),
                };
                let input = projected(&kinds, true);
                let special = Timeline::from_projected(&scope, 1, &input, Width::Desktop);
                if !special.activate_output(&event, &mut s.open) {
                    let prose = Timeline::new(&scope, 1, &messages(&fixture), Width::Desktop);
                    if let Some(copy) = prose.copy(&event) {
                        s.clipboard = copy.text.to_owned();
                    }
                }
            });
            let p = theme::Palette::new(true);
            let copy = prose.control(0, "Fixture Worker", "Fixture").unwrap();
            let output = special
                .output_disclosure(4, "Fixture Worker on local", &s.open)
                .unwrap();
            let cards = special.cards(
                8,
                &HashSet::from([Target::worker("studio", "fixture", "block:synthetic")]),
            );
            col()
                .child(presentation::prose(
                    &prose.rows[0],
                    Prose {
                        body: text(prose.rows[0].body.to_string()),
                        copy: Some(&copy),
                        copied: false,
                        time: Some(("6:00 PM", "December 17, 2026 at 6:00 PM")),
                        coarse_pointer: false,
                    },
                    &press,
                    &p,
                ))
                .child(
                    presentation::special(&special.rows[4], None, Some(&output), &press, &p)
                        .unwrap(),
                )
                .child(presentation::cards(
                    &cards,
                    None,
                    "Fixture Worker on local",
                    &s.open,
                    &press,
                    &p,
                ))
        },
        (520.0, 700.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);
    let copy = format!(
        "{}:copy",
        model::item_key("message", &target, "user:first/1")
    );
    let output = format!("{}:output", model::item_key("message", &target, "output:1"));
    let tree = serde_json::from_str(&rt.accessibility_json().to_string()).unwrap();
    assert_eq!(find(&tree, &copy).unwrap()["role"], "button");
    assert!(
        find(&tree, &copy).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Fixture Worker")
    );
    assert!(
        find(&tree, &output).unwrap()["states"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s == "collapsed")
    );
    assert!(rt.accessibility_action(&output, Action::Focus, None));
    rt.frame(0.01);
    rt.key(KeyEvent {
        key: Key::Enter,
        mods: Default::default(),
    });
    rt.frame(0.02);
    let tree = serde_json::from_str(&rt.accessibility_json().to_string()).unwrap();
    let states = find(&tree, &output).unwrap()["states"].as_array().unwrap();
    assert!(states.iter().any(|s| s == "expanded"));
    assert!(states.iter().any(|s| s == "focused"));
    assert!(rt.accessibility_action(&copy, Action::Click, None));
    rt.frame(0.03);
    assert_eq!(rt.state.clipboard, fixture()["messages"][0]["text"]);
}

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../tests/fixtures/rune/transcript-rows.json"
    ))
    .expect("valid transcript-row fixture")
}

fn source(fixture: &Value, host: &str) -> Target {
    Target::worker(
        host,
        fixture["scope"]["effort"].as_str().unwrap(),
        fixture["scope"]["worker"].as_str().unwrap(),
    )
}

fn messages(fixture: &Value) -> Vec<Message<'_>> {
    fixture["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| Message {
            kind: match (row["role"].as_str().unwrap(), row["sender"].is_null()) {
                ("user", true) => Kind::User,
                ("assistant", _) => Kind::Assistant,
                _ => Kind::Boundary,
            },
            id: row["id"].as_str(),
            text: row["text"].as_str().unwrap(),
            at: row["at"].as_str(),
        })
        .collect()
}

#[test]
fn reserves_metadata_at_the_electron_row_boundaries() {
    let fixture = fixture();
    let target = source(&fixture, "local");
    let messages = messages(&fixture);
    let desktop = Timeline::new(&target, 1, &messages, Width::Desktop);
    let compact = Timeline::new(&target, 1, &messages, Width::Compact);
    for (i, row) in desktop.rows.iter().enumerate() {
        let expected = &fixture["messages"][i]["presentation"];
        if expected.is_null() {
            assert_eq!(row.kind, Kind::Boundary);
            continue;
        }
        assert_eq!(
            json!([row.grouped_previous, row.grouped_next]),
            expected["groups"]
        );
        assert_eq!(
            row.geometry.outside_body(),
            expected["outsideBody"].as_u64().unwrap() as u16
        );
        assert!(!row.metadata_visible(Reveal::default()));
        let expected_difference = if row.geometry.metadata_height == 24 {
            4
        } else {
            0
        };
        assert_eq!(
            compact.rows[i].geometry.outside_body() - row.geometry.outside_body(),
            expected_difference
        );
    }
    assert_eq!(desktop.rows[9].kind, Kind::Boundary);
    assert_eq!(desktop.rows[8].geometry.outside_body() - (2 + 6), 36);
    assert_eq!(
        desktop.rows[0].bubble,
        Some(Bubble {
            top_right: 16,
            bottom_right: 6
        })
    );
    assert!(desktop.rows[1].bubble.is_none());
    assert_eq!(
        desktop.rows[8].bubble,
        Some(Bubble {
            top_right: 16,
            bottom_right: 16
        })
    );
    assert_eq!((Bubble::PADDING, Bubble::MAX_WIDTH_PERCENT), (12, 80));
    let grouped = [
        Message {
            kind: Kind::User,
            id: Some("a"),
            text: "One",
            at: None,
        },
        Message {
            kind: Kind::User,
            id: Some("b"),
            text: "Two",
            at: None,
        },
        Message {
            kind: Kind::User,
            id: Some("c"),
            text: "Three",
            at: None,
        },
    ];
    let grouped = Timeline::new(&target, 1, &grouped, Width::Desktop);
    assert_eq!(
        grouped.rows[1].bubble,
        Some(Bubble {
            top_right: 6,
            bottom_right: 6
        })
    );
    assert_eq!(
        grouped.rows[2].bubble,
        Some(Bubble {
            top_right: 6,
            bottom_right: 16
        })
    );
}

#[test]
fn hover_keyboard_and_coarse_input_reveal_without_resizing() {
    let fixture = fixture();
    let target = source(&fixture, "local");
    let timeline = Timeline::new(&target, 1, &messages(&fixture), Width::Desktop);
    let flags = [
        Reveal {
            row_hovered: true,
            ..Reveal::default()
        },
        Reveal {
            metadata_focused: true,
            ..Reveal::default()
        },
        Reveal {
            coarse_pointer: true,
            ..Reveal::default()
        },
    ];
    for reveal in flags {
        let row = &timeline.rows[0];
        assert!(row.metadata_visible(reveal));
        assert_eq!(row.geometry.outside_body(), 32);
        assert!(row.at.is_some());
        assert!(timeline.rows[5].metadata_visible(reveal));
        assert_eq!(timeline.rows[5].body, "(empty response)");
        assert!(timeline.rows[5].at.is_some());
        assert!(timeline.control(5, "Fixture Worker", "Fixture").is_none());
        assert!(!timeline.rows[2].metadata_visible(reveal));
        assert!(!timeline.rows[7].metadata_visible(reveal));
    }
}

#[test]
fn inert_cards_use_electron_projection_and_preserve_original_copy() {
    let fixture = fixture();
    let target = source(&fixture, "local");
    let timeline = Timeline::new(&target, 1, &messages(&fixture), Width::Desktop);
    for i in [0, 1, 8] {
        let row = &timeline.rows[i];
        let expected = &fixture["messages"][i]["presentation"];
        assert_eq!(row.body.as_ref(), expected["body"].as_str().unwrap());
        let cards: Vec<_> = row
            .uploads
            .iter()
            .map(|u| json!([u.name, u.file_type, u.image_candidate]))
            .collect();
        assert_eq!(json!(cards), expected["uploads"]);
        let copy = timeline.control(i, "Fixture Worker", "Fixture").unwrap();
        let intent = timeline
            .copy(&CopyTarget {
                scope: target.clone(),
                generation: 1,
                control_id: copy.id,
            })
            .unwrap();
        assert_eq!(
            intent.text.as_bytes(),
            fixture["messages"][i]["text"].as_str().unwrap().as_bytes()
        );
    }
    assert_eq!(Width::Desktop.thumbnail_size(), 160);
    assert_eq!(Width::Compact.thumbnail_size(), 128);
    assert_eq!((Upload::GAP, Upload::FILE_WIDTH), (8, 256));
}

#[test]
fn copy_keeps_the_original_bytes_and_the_existing_focus_owner() {
    let fixture = fixture();
    let target = source(&fixture, "local");
    let mut rows = messages(&fixture);
    let timeline = Timeline::new(&target, 1, &rows, Width::Desktop);
    let button = timeline.control(0, "Fixture Worker", "Fixture").unwrap();
    assert_eq!(button.id, fixture["messages"][0]["presentation"]["copyId"]);
    assert_eq!(button.name, "Copy message");
    assert!(
        button
            .help
            .contains("your message to Fixture Worker in Fixture on host local")
    );
    assert!(!button.help.contains("authored"));
    assert!(!button.help.contains("Figure.PNG"));
    let assistant = timeline.control(3, "Fixture Worker", "Fixture").unwrap();
    assert!(
        assistant
            .help
            .contains("the recorded reply from Fixture Worker in Fixture on host local")
    );

    struct MemoryUi {
        clipboard: String,
        focus: String,
    }
    let mut ui = MemoryUi {
        clipboard: "existing synthetic contents".into(),
        focus: button.id.clone(),
    };
    let event = CopyTarget {
        scope: target.clone(),
        generation: 1,
        control_id: button.id.clone(),
    };
    assert_eq!(ui.clipboard, "existing synthetic contents");
    ui.clipboard = timeline.copy(&event).unwrap().text.to_owned();
    assert_eq!(ui.clipboard, fixture["messages"][0]["text"]);
    assert_eq!(ui.focus, button.id);
    let assistant_event = CopyTarget {
        control_id: assistant.id,
        ..event.clone()
    };
    assert_eq!(
        timeline.copy(&assistant_event).unwrap().text,
        "Second answer\r\n"
    );
    rows.insert(
        0,
        Message {
            kind: Kind::Boundary,
            id: Some("earlier"),
            text: "Earlier",
            at: None,
        },
    );
    let reordered = Timeline::new(&target, 1, &rows, Width::Desktop);
    assert_eq!(
        reordered
            .control(1, "Renamed Worker", "Fixture")
            .unwrap()
            .id,
        button.id
    );
    assert_eq!(reordered.copy(&event).unwrap().text, ui.clipboard);
}

#[test]
fn copy_rejects_duplicate_missing_or_stale_identity_and_legacy_layout_still_works() {
    let fixture = fixture();
    let target = source(&fixture, "local");
    let namesake = source(&fixture, "studio");
    let original = messages(&fixture);
    let local = Timeline::new(&target, 1, &original, Width::Desktop);
    let studio = Timeline::new(&namesake, 1, &original, Width::Desktop);
    let local_copy = local.control(0, "Fixture Worker", "Fixture").unwrap();
    let foreign = studio.control(0, "Fixture Worker", "Fixture").unwrap();
    assert_ne!(local_copy.id, foreign.id);
    let event = CopyTarget {
        scope: target.clone(),
        generation: 1,
        control_id: local_copy.id,
    };
    assert!(studio.copy(&event).is_none());
    assert!(
        local
            .copy(&CopyTarget {
                control_id: foreign.id,
                ..event.clone()
            })
            .is_none()
    );
    assert!(
        Timeline::new(&target, 2, &original, Width::Desktop)
            .copy(&event)
            .is_none()
    );
    let ambiguous = [
        Message {
            kind: Kind::User,
            id: original[0].id,
            text: original[0].text,
            at: None,
        },
        Message {
            kind: Kind::Boundary,
            id: original[0].id,
            text: "duplicate",
            at: None,
        },
    ];
    let duplicate = Timeline::new(&target, 1, &ambiguous, Width::Desktop);
    assert!(duplicate.control(0, "Fixture Worker", "Fixture").is_none());
    assert!(duplicate.copy(&event).is_none());
    assert_eq!(duplicate.rows[0].geometry.outside_body(), 44);
    let legacy = Line {
        author: Author::You,
        ..Line::from(" legacy source \n")
    };
    let legacy = Timeline::new(&target, 1, &[Message::from(&legacy)], Width::Desktop);
    assert_eq!(legacy.rows[0].body, "legacy source");
    assert_eq!(legacy.rows[0].geometry.outside_body(), 44);
    assert!(legacy.control(0, "Fixture Worker", "Fixture").is_none());
    assert!(legacy.rows[0].at.is_none());
}
