//! Sidebar selection and local completion marks. A selection belongs to one host-qualified effort.
pub(crate) mod open_rex;
use std::collections::HashSet;

use crate::Shell;
use crate::model::{InboxKind, Navigator, Target, Worker};
use rune::Tx;

/// `Sidebar.logic.closeVerb`: the two user-facing names of the same exact owner close action.
pub(crate) fn close_verb(worker: &Worker) -> Option<&'static str> {
    match worker.role.as_deref() {
        Some("agent" | "recorder") => Some("Retire"),
        Some("service" | "shell") => Some("Stop"),
        _ => None,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CloseTarget {
    pub target: Target,
    pub name: String,
    pub role: String,
    pub verb: &'static str,
}

/// The exact visible recipients of a close confirmation. Role and identity come from the same
/// host-qualified inventory row; a duplicate or disappeared block cannot join the action.
pub(crate) fn close_targets(
    nav: &Navigator,
    scope: &Target,
    targets: &[Target],
) -> Vec<CloseTarget> {
    targets
        .iter()
        .filter(|target| target.host == scope.host && target.session == scope.session)
        .filter_map(|target| {
            let id = target.worker.as_deref()?;
            let session = nav.session(&target.host, &target.session)?;
            let mut matches = session.workers.iter().filter(|row| row.id == id);
            let worker = matches.next()?;
            if matches.next().is_some() {
                return None;
            }
            Some(CloseTarget {
                target: target.clone(),
                name: worker.name.clone(),
                role: worker.role.clone()?,
                verb: close_verb(worker)?,
            })
        })
        .collect()
}

#[derive(Default)]
pub(crate) struct WorkerSelection {
    scope: Option<Target>,
    ids: HashSet<String>,
    anchor: Option<String>,
    selecting: bool,
}

impl WorkerSelection {
    fn in_scope(&self, target: &Target) -> bool {
        self.scope
            .as_ref()
            .is_some_and(|scope| scope.host == target.host && scope.session == target.session)
    }

    /// Explicit selections supersede the navigation row's default selected state.
    pub(crate) fn active(&self) -> bool {
        self.selecting || !self.ids.is_empty()
    }

    pub(crate) fn selecting(&self, target: &Target) -> bool {
        self.selecting && self.in_scope(target)
    }

    pub(crate) fn begin_selecting(&mut self, target: &Target) {
        self.set_scope(target);
        self.selecting = true;
    }

    pub(crate) fn selected_count(&self, session: &crate::model::Session) -> usize {
        let target = Target::session(&session.host, &session.id);
        if !self.in_scope(&target) {
            return 0;
        }
        session
            .workers
            .iter()
            .filter(|worker| self.ids.contains(&worker.id))
            .count()
    }

    pub(crate) fn forget_scope(&mut self, target: &Target) {
        if self.in_scope(target) {
            *self = Self::default();
        }
    }

    pub(crate) fn forget_host(&mut self, host: &str) {
        if self.scope.as_ref().is_some_and(|scope| scope.host == host) {
            *self = Self::default();
        }
    }

    /// A successful exact close removes only its own selection. Cancel and uncertain outcomes
    /// leave the other inspected rows alone.
    pub(crate) fn forget_target(&mut self, target: &Target) {
        if !self.contains(target) {
            return;
        }
        let id = target.worker.as_ref().expect("selected worker");
        self.ids.remove(id);
        if self.anchor.as_ref() == Some(id) {
            self.anchor = None;
        }
        if self.ids.is_empty() {
            *self = Self::default();
        }
    }

    pub(crate) fn contains(&self, target: &Target) -> bool {
        self.in_scope(target)
            && target
                .worker
                .as_ref()
                .is_some_and(|id| self.ids.contains(id))
    }

    fn set_scope(&mut self, target: &Target) {
        if !self.in_scope(target) {
            *self = Self {
                scope: Some(Target::session(&target.host, &target.session)),
                ..Self::default()
            };
        }
    }

    pub(crate) fn choose(
        &mut self,
        target: &Target,
        open: Option<&Target>,
        ordered: &[String],
        range: bool,
    ) {
        let Some(id) = target.worker.as_ref() else {
            return;
        };
        if !ordered.contains(id) {
            return;
        }
        self.set_scope(target);
        // Retired rows cannot join an action; an open row seeds a new selection only on the same effort.
        let open_id = open
            .filter(|t| self.in_scope(t))
            .and_then(|t| t.worker.as_ref());
        if range {
            let anchor = (if self.ids.is_empty() {
                open_id
            } else {
                self.anchor.as_ref()
            })
            .cloned();
            if let (Some(a), Some(b)) = (
                anchor
                    .as_ref()
                    .and_then(|a| ordered.iter().position(|k| k == a)),
                ordered.iter().position(|k| k == id),
            ) {
                self.ids
                    .extend(ordered[a.min(b)..=a.max(b)].iter().cloned());
                self.anchor = anchor;
                return;
            }
        } else if self.ids.is_empty() {
            if let Some(open_id) = open_id.filter(|k| *k != id) {
                self.ids.insert(open_id.clone());
            }
        } else if self.ids.remove(id) {
            return;
        }
        self.ids.insert(id.clone());
        self.anchor = Some(id.clone());
    }

    pub(crate) fn targets(&self, target: &Target, live: &[crate::model::Worker]) -> Vec<Target> {
        if self.contains(target) {
            live.iter()
                .filter(|w| self.ids.contains(&w.id))
                .map(|w| Target::worker(&target.host, &target.session, &w.id))
                .collect()
        } else {
            vec![target.clone()]
        }
    }
}

impl Shell {
    pub(crate) fn select_worker(&mut self, target: &Target, ordered: &[String], range: bool) {
        if self.nav.worker(target).is_some() {
            self.worker_selection
                .choose(target, self.nav.open_target(), ordered, range);
        }
    }

    pub(crate) fn clear_worker_selection(&mut self) {
        self.worker_selection = WorkerSelection::default();
    }

    pub(crate) fn toggle_worker_selection_mode(&mut self, target: &Target) {
        if self.worker_selection.selecting(target) {
            self.clear_worker_selection();
        } else if self.nav.session(&target.host, &target.session).is_some() {
            self.worker_selection.begin_selecting(target);
        }
    }

    pub(crate) fn toggle_worker_in_mode(&mut self, target: &Target, ordered: &[String]) {
        if self.worker_selection.selecting(target) && self.nav.worker(target).is_some() {
            // Explicit Select mode toggles only the pressed row; it never seeds the open worker.
            self.worker_selection.choose(target, None, ordered, false);
        }
    }

    pub(crate) fn mark_selected_workers_read(&mut self, target: &Target) {
        let first = self
            .nav
            .session(&target.host, &target.session)
            .and_then(|session| {
                session
                    .workers
                    .iter()
                    .map(|worker| Target::worker(&session.host, &session.id, &worker.id))
                    .find(|worker| self.worker_selection.contains(worker))
            });
        if let Some(worker) = first {
            self.worker_mark_read(&worker, true);
        }
    }

    pub(crate) fn worker_mark_read(&mut self, target: &Target, read: bool) {
        let Some(session) = self.nav.session(&target.host, &target.session) else {
            return;
        };
        if self.nav.worker(target).is_none() {
            return;
        }
        let targets = self.worker_selection.targets(target, &session.workers);
        for target in targets {
            for report in session
                .inbox
                .iter()
                .filter(|i| i.kind == InboxKind::Done && i.block.as_ref() == target.worker.as_ref())
            {
                self.operator.set_read(session, report, read);
            }
        }
    }

    pub(crate) fn copy_worker_id(&self, target: &Target, tx: &mut Tx) {
        if let Some(worker) = self.nav.worker(target) {
            tx.copy(worker.id.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn close_intents_keep_eligible_exact_roles_and_namesake_host_ids() {
        let mut shell = Shell::from_fixture();
        let a = Target::worker("local", "atlas", "block:a");
        let b = Target::worker("local", "atlas", "block:b");
        let lead = Target::worker("local", "atlas", "block:lead");
        let namesake = Target::worker("studio", "atlas", "block:b");
        let worker = |id: &str, name: &str, role: &str| Worker {
            id: id.into(),
            name: name.into(),
            role: Some(role.into()),
            ..Worker::default()
        };
        let local = shell
            .nav
            .sessions
            .iter_mut()
            .find(|row| row.host == "local" && row.id == "atlas")
            .unwrap();
        local.workers = vec![
            worker("block:a", "Agent A", "agent"),
            worker("block:b", "Shell B", "shell"),
            worker("block:lead", "Lead", "orchestrator"),
        ];
        let studio = shell
            .nav
            .sessions
            .iter_mut()
            .find(|row| row.host == "studio" && row.id == "atlas")
            .unwrap();
        studio.workers = vec![worker("block:b", "Worker B", "recorder")];
        let targets = [a.clone(), b.clone(), lead, namesake.clone()];
        assert_eq!(
            close_targets(&shell.nav, &a, &targets),
            vec![
                CloseTarget {
                    target: a.clone(),
                    name: "Agent A".into(),
                    role: "agent".into(),
                    verb: "Retire"
                },
                CloseTarget {
                    target: b.clone(),
                    name: "Shell B".into(),
                    role: "shell".into(),
                    verb: "Stop"
                },
            ]
        );
        assert_eq!(
            close_targets(&shell.nav, &namesake, &targets),
            vec![CloseTarget {
                target: namesake,
                name: "Worker B".into(),
                role: "recorder".into(),
                verb: "Retire"
            }]
        );
        let local = shell
            .nav
            .sessions
            .iter_mut()
            .find(|row| row.host == "local" && row.id == "atlas")
            .unwrap();
        local.workers.push(worker("block:b", "Duplicate", "shell"));
        assert_eq!(close_targets(&shell.nav, &a, &[a.clone(), b]).len(), 1);
        let b = Target::worker("local", "atlas", "block:b");
        let order = ["block:a".into(), "block:b".into()];
        let mut selection = WorkerSelection::default();
        selection.choose(&b, Some(&a), &order, false);
        selection.forget_target(&Target::worker("studio", "atlas", "block:b"));
        assert!(selection.contains(&a) && selection.contains(&b));
        selection.forget_target(&b);
        assert!(selection.contains(&a) && !selection.contains(&b));
    }

    #[test]
    fn disabled_close_control_describes_exact_recipient_and_archive_effect() {
        use crate::tests::{act, has_state, node, tree, window_sized};
        use rune::a11y::Action;
        let mut rt = window_sized((1280., 820.));
        let local = Target::worker("local", "atlas", "block:b");
        let studio = Target::worker("studio", "atlas", "block:b");
        rt.update(|s, _| {
            for session in &mut s.nav.sessions {
                if session.id == "atlas"
                    && let Some(worker) = session.workers.iter_mut().find(|w| w.id == "b")
                {
                    worker.id = "block:b".into();
                    worker.role = Some(
                        if session.host == "local" {
                            "shell"
                        } else {
                            "agent"
                        }
                        .into(),
                    );
                }
            }
        });
        rt.frame(0.);
        for (target, label) in [(&local, "Stop…"), (&studio, "Retire…")] {
            act(&mut rt, &target.key("row-menu"), Action::Click);
            let close = node(&tree(&rt), &target.key("worker-retire")).unwrap();
            assert_eq!(close["name"], label);
            assert!(has_state(&close, "disabled"));
            let help = close["description"].as_str().unwrap();
            assert!(
                help.contains("block:b")
                    && help.contains(&format!("host {}", target.host))
                    && help.contains("Archived")
                    && help.contains("Worktrees and branches stay")
            );
            rt.update(|s, _| s.menu = None);
            rt.frame(0.);
        }
    }

    #[test]
    fn worker_menu_marks_and_copies_only_its_scoped_recipient() {
        use crate::model::InboxItem;
        use crate::tests::{act, has_state, node, read, tree, window_sized};
        use rune::a11y::Action;
        let mut rt = window_sized((1280., 820.));
        let clipboard = rune::clipboard::memory();
        rt.use_clipboard(&clipboard);
        let local = Target::worker("local", "atlas", "b");
        let studio = Target::worker("studio", "atlas", "b");
        rt.update(|s, _| {
            for session in &mut s.nav.sessions {
                if session.id == "atlas" {
                    session.inbox.push(InboxItem {
                        id: "done-id".into(),
                        kind: InboxKind::Done,
                        block: Some("b".into()),
                        title: "Done".into(),
                        text: "finished".into(),
                        generation: Some("1".into()),
                        actionable: false,
                    });
                }
            }
        });
        rt.frame(0.);
        act(&mut rt, &studio.key("row-menu"), Action::Click);
        let nodes = tree(&rt);
        assert!(node(&nodes, &studio.key("worker-menu-popup")).is_some());
        let mark = node(&nodes, &studio.key("worker-mark-read")).unwrap();
        assert_eq!(mark["name"], "Mark read");
        assert!(
            mark["description"]
                .as_str()
                .unwrap()
                .contains("host studio")
        );
        assert!(has_state(
            &node(&nodes, &studio.key("worker-open-in-rex")).unwrap(),
            "disabled"
        ));
        act(&mut rt, &studio.key("worker-mark-read"), Action::Click);
        assert!(read(&mut rt, |s| s
            .operator
            .unread_report(s.nav.session("local", "atlas").unwrap(), "b")));
        assert!(!read(&mut rt, |s| s
            .operator
            .unread_report(s.nav.session("studio", "atlas").unwrap(), "b")));
        act(&mut rt, &studio.key("row-menu"), Action::Click);
        assert_eq!(
            node(&tree(&rt), &studio.key("worker-mark-read")).unwrap()["name"],
            "Mark unread"
        );
        act(&mut rt, &studio.key("worker-copy-id"), Action::Click);
        assert_eq!(
            clipboard.text().map(|v| v.to_string()).as_deref(),
            Some("b")
        );
        assert!(node(&tree(&rt), &local.key("worker-menu-popup")).is_none());
    }

    #[test]
    fn worker_menu_popup_matches_the_desktop_minimum_width_and_row_heights() {
        use crate::model::{InboxItem, Worker};
        use crate::tests::{act, has_state, node, open_by_keyboard, tree, window_sized};
        use rune::a11y::Action;
        let mut rt = window_sized((1280.0, 900.0));
        let a = Target::worker("local", "atlas", "a");
        let b = Target::worker("local", "atlas", "b");
        let c = Target::worker("local", "atlas", "c-width-fixture");
        let remote = Target::worker("studio", "atlas", "b");
        rt.update(|s, _| {
            for session in &mut s.nav.sessions {
                if session.id != "atlas" {
                    continue;
                }
                for worker in &mut session.workers {
                    worker.role = Some("agent".into());
                }
                if session.host == "local" {
                    session.workers.push(Worker {
                        id: c.worker.clone().unwrap(),
                        name: "Worker C".into(),
                        role: Some("agent".into()),
                        state: "idle".into(),
                        ..Default::default()
                    });
                }
                session.inbox.push(InboxItem {
                    id: "width-report".into(),
                    kind: InboxKind::Done,
                    block: Some("b".into()),
                    title: "Done".into(),
                    text: "Synthetic".into(),
                    generation: Some("1".into()),
                    actionable: false,
                });
            }
        });
        rt.frame(0.0);
        open_by_keyboard(&mut rt, &a);
        let order = ["a", "b", "c-width-fixture"].map(str::to_owned);
        rt.update(|s, _| {
            s.select_worker(&b, &order, false);
            s.select_worker(&c, &order, true);
        });
        rt.frame(0.0);
        let expect = |rt: &rune::Runtime<Shell>, target: &Target, height: f64, ids: &[&str]| {
            let nodes = tree(rt);
            let menu = node(&nodes, &target.key("worker-menu-popup")).unwrap();
            let bounds = menu["bounds"].as_array().unwrap();
            assert!((bounds[2].as_f64().unwrap() - 160.0).abs() < 0.5, "{menu}");
            assert!((bounds[3].as_f64().unwrap() - height).abs() < 0.5, "{menu}");
            for id in ids {
                let item = node(&nodes, &target.key(id)).expect(id);
                let bounds = item["bounds"].as_array().unwrap();
                assert!((bounds[2].as_f64().unwrap() - 150.0).abs() < 0.5, "{item}");
                assert_eq!(bounds[3].as_f64(), Some(28.0));
                assert!(
                    item["description"]
                        .as_str()
                        .is_some_and(|d| d.contains(&format!("host {}", target.host)))
                );
            }
        };
        act(&mut rt, &b.key("row-menu"), Action::Click);
        expect(
            &rt,
            &b,
            103.0,
            &[
                "worker-mark-read",
                "worker-clear-selection",
                "worker-retire",
            ],
        );
        let retire = node(&tree(&rt), &b.key("worker-retire")).unwrap();
        assert_eq!(retire["name"], "Retire 3 selected");
        assert!(has_state(&retire, "disabled"));
        act(&mut rt, &b.key("worker-clear-selection"), Action::Click);
        for target in [b, remote] {
            act(&mut rt, &target.key("row-menu"), Action::Click);
            expect(
                &rt,
                &target,
                131.0,
                &[
                    "worker-open-in-rex",
                    "worker-mark-read",
                    "worker-copy-id",
                    "worker-retire",
                ],
            );
            assert_eq!(
                node(&tree(&rt), &target.key("worker-retire")).unwrap()["name"],
                "Retire…"
            );
            act(&mut rt, &target.key("worker-mark-read"), Action::Click);
        }
    }

    #[test]
    fn explicitly_deselecting_the_current_worker_keeps_navigation_and_focus() {
        use crate::tests::{act, has_state, node, open_by_keyboard, read, tree, window_sized};
        use rune::{KeyPlatform, Mods, PhysicalInput, a11y::Action};
        let mut rt = window_sized((1280., 820.));
        rt.set_key_platform(KeyPlatform::Mac);
        let a = Target::worker("local", "atlas", "a");
        let b = Target::worker("local", "atlas", "b");
        let namesake = Target::worker("studio", "atlas", "b");
        open_by_keyboard(&mut rt, &a);
        act(&mut rt, &a.key("worker"), Action::Focus);
        let row =
            |rt: &rune::Runtime<Shell>, t: &Target| node(&tree(rt), &t.key("worker")).unwrap();
        let cmd_click = |rt: &mut rune::Runtime<Shell>, t: &Target| {
            let key = t.key("worker");
            let rect = rt
                .elements()
                .into_iter()
                .find(|e| e.key.as_deref() == Some(key.as_str()))
                .unwrap()
                .rect;
            let point = (rect[0] + rect[2] / 2.0, rect[1] + rect[3] / 2.0);
            rt.physical_input(PhysicalInput::Modifiers(Mods::CMD));
            rt.pointer_move(point.0, point.1);
            rt.pointer_down(point.0, point.1);
            rt.pointer_up(point.0, point.1);
            rt.physical_input(PhysicalInput::Modifiers(Mods::NONE));
            rt.frame(0.0);
        };
        assert!(has_state(&row(&rt, &a), "selected"));
        assert!(has_state(&row(&rt, &a), "focused"));
        cmd_click(&mut rt, &b);
        assert!(has_state(&row(&rt, &a), "selected"));
        assert!(has_state(&row(&rt, &b), "selected"));
        cmd_click(&mut rt, &a);
        let current = row(&rt, &a);
        assert_eq!(current["current"], "page");
        assert!(has_state(&current, "unselected"));
        assert!(has_state(&current, "focused"));
        assert!(has_state(&row(&rt, &b), "selected"));
        assert!(has_state(&row(&rt, &namesake), "unselected"));
        assert_eq!(
            read(&mut rt, |s| s.nav.open_target().cloned()),
            Some(a.clone())
        );
        assert!(read(&mut rt, |s| s.worker_selection.contains(&b)
            && !s.worker_selection.contains(&a)));
        cmd_click(&mut rt, &a);
        assert!(has_state(&row(&rt, &a), "selected"));
        assert_eq!(row(&rt, &a)["current"], "page");
        assert!(has_state(&row(&rt, &b), "selected"));
        // With no explicit worker selection left, the navigation row resumes its default AX
        // selected state and the same worker remains current. Namesake IDs never change.
        cmd_click(&mut rt, &b);
        cmd_click(&mut rt, &a);
        assert!(!read(&mut rt, |s| s.worker_selection.active()));
        assert!(has_state(&row(&rt, &a), "selected"));
        assert_eq!(row(&rt, &a)["current"], "page");
        assert!(has_state(&row(&rt, &a), "focused"));
        assert_eq!(read(&mut rt, |s| s.nav.open_target().cloned()), Some(a));
    }

    #[test]
    fn range_and_toggle_never_cross_an_effort_or_host() {
        let target = |host, session, id| Target::worker(host, session, id);
        let a = target("local", "one", "a");
        let c = target("local", "one", "c");
        let remote = target("studio", "one", "c");
        let other = target("local", "two", "c");
        let order = ["a".into(), "b".into(), "c".into()];
        let mut state = WorkerSelection::default();
        state.choose(&c, Some(&a), &order, true);
        assert!(
            state.contains(&a)
                && state.contains(&target("local", "one", "b"))
                && state.contains(&c)
        );
        state.choose(&c, Some(&a), &order, false);
        assert!(!state.contains(&c));
        state.choose(&remote, Some(&a), &order, false);
        assert!(state.contains(&remote) && !state.contains(&a) && !state.contains(&c));
        state.choose(&other, Some(&remote), &order, true);
        assert!(state.contains(&other) && !state.contains(&remote));
    }
}
