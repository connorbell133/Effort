//! What the Sweep, Retire and Archive previews say and how their rows are laid out.

use rune::Runtime;

use super::{element, node, tree, window_sized};
use crate::Shell;
use crate::dashboard::Upkeep;
use crate::engine::PreviewResource;
use crate::model::Target;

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

