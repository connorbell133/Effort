//! What the Sweep, Retire and Archive previews say and how their rows are laid out.

use rune::Runtime;

use super::{element, node, tree, window_sized};
use crate::Shell;
use crate::dashboard::Upkeep;
use crate::engine::PreviewResource;
use crate::model::{Target, item_key};

/// The dashboard of Atlas with `action`'s preview open.
fn previewed(action: Upkeep, lines: &[&str], resources: Vec<PreviewResource>) -> Runtime<Shell> {
    let mut rt = window_sized((1280.0, 800.0));
    let lines = lines.iter().map(|line| (*line).to_owned()).collect();
    rt.update(|s, tx| {
        s.open(atlas(), tx);
        s.dashboard.live = true;
        s.dashboard.open_upkeep(&atlas(), action);
        s.dashboard
            .previewed_upkeep("local", "atlas", None, action.op(), lines, resources);
    });
    rt.frame(0.0);
    rt.settle_all();
    rt.frame(0.0);
    rt
}

fn atlas() -> Target {
    Target::session("local", "atlas")
}

fn says(rt: &Runtime<Shell>, text: &str) -> bool {
    rt.elements()
        .iter()
        .any(|e| e.text.as_deref().is_some_and(|t| t.contains(text)))
}

#[test]
fn a_preview_with_nothing_to_do_says_so_without_an_alert() {
    let kept = "kept /w/app-b: worker-b still works in it";
    for (action, lines, said) in [
        (Upkeep::Retire, &[][..], "Nothing to retire."),
        (Upkeep::Sweep, &[kept][..], "Nothing to sweep."),
    ] {
        let rt = previewed(action, lines, vec![]);
        assert!(says(&rt, said));
        let key = |purpose: &str| atlas().key(&format!("{}-{purpose}", action.prefix()));
        assert!(node(&tree(&rt), &key("stale")).is_none(), "{said}");
        assert!(!says(&rt, "No selected resources"), "{said}");
        assert!(element(&rt, &key("confirm")).disabled, "{said}");
    }
}

#[test]
fn a_preview_the_owner_bound_to_nothing_still_says_why_it_cannot_be_confirmed() {
    let rt = previewed(Upkeep::Retire, &["would retire worker-b"], vec![]);
    assert!(node(&tree(&rt), &atlas().key("retire-stale")).is_some());
    assert!(element(&rt, &atlas().key("retire-confirm")).disabled);
}

#[test]
fn a_kept_rows_long_reason_leaves_its_name_whole() {
    let name = "alpha-worker-b";
    let path = format!("/Users/someone/Development/{}", "nested-folder/".repeat(12));
    let reason = format!("orphan worktree, 0 uncommitted paths; run rex-effort abandon '{path}'");
    let rt = previewed(
        Upkeep::Sweep,
        &[
            &format!("kept /w/{name}: {reason}"),
            "kept /w/short: in use",
        ],
        vec![],
    );
    let drawn = |text: &str| {
        let mut all = rt.elements().into_iter();
        all.find(|e| e.text.as_deref() == Some(text))
            .unwrap_or_else(|| panic!("{text} is drawn"))
    };
    let row = |i: usize| {
        let key = item_key("sweep-plan-static", &atlas(), &format!("kept:{i}"));
        element(&rt, &key).rect
    };
    let (name, reason) = (drawn(name), drawn(&reason));
    assert_eq!(name.rect[3], 20.0, "the name stays on one line");
    assert!(name.text_size.unwrap()[0] <= name.rect[2] + 0.5);
    let [x, y, w, h] = reason.rect;
    assert!(
        y >= name.rect[1] + name.rect[3] || x >= name.rect[0] + name.rect[2],
        "{:?} overlaps {:?}",
        name.rect,
        reason.rect
    );
    assert!(reason.text_size.unwrap()[0] <= w + 0.5);
    let [rx, ry, rw, rh] = row(0);
    assert!(x >= rx && x + w <= rx + rw && y >= ry && y + h <= ry + rh);
    // A short reason stays beside its name.
    let (name, reason) = (drawn("short"), drawn("in use"));
    assert!(reason.rect[0] >= name.rect[0] + name.rect[2]);
    assert_eq!(row(1)[3], 32.0);
}

#[test]
fn archive_says_where_the_effort_goes() {
    let rt = previewed(Upkeep::Archive, &["would close worker-b"], vec![]);
    assert!(says(&rt, "moves to Settings → Archived"));
    assert!(!says(&rt, "in the sidebar"));
}
