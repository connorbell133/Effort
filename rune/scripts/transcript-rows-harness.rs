//! Offline harness. The Copy sink is a memory-only string, and upload paths are inert fixtures.

#[allow(dead_code)]
#[path = "../src/model.rs"]
mod model;
#[path = "../src/transcript_rows.rs"]
mod transcript_rows;

use model::{Author, Line, Target};
use serde_json::{Value, json};
use transcript_rows::{Bubble, CopyTarget, Kind, Message, Reveal, Timeline, Upload, Width};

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
