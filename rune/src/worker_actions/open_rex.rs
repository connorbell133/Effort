//! Open a local worker using the desktop's existing Rex layout action. The native window
//! passes the exact owner command and target to a private one-shot helper, which reads a
//! fresh Board before selecting anything in Rex. No retry or target substitution occurs.

use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, TryRecvError, channel};

use rune::{El, Tx, Waker};
use serde_json::Value;

use crate::model::{Navigator, Target};
use crate::{Shell, theme::Palette};

const UNKNOWN: &str = "Could not confirm the Rex action. Check Rex before trying again.";

struct Helper {
    argv: Vec<String>,
    owner: Vec<String>,
    wake: Waker,
}

impl Helper {
    fn command(&self, target: &Target) -> Option<Command> {
        let (program, args) = self.argv.split_first()?;
        let mut command = Command::new(program);
        command
            .args(args)
            .args([&target.host, &target.session, target.worker.as_ref()?])
            .env(
                "RUNE_WORKER_OWNER",
                serde_json::to_string(&self.owner).ok()?,
            )
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        Some(command)
    }
}

fn run(mut command: Command) -> Result<(), String> {
    let output = command
        .output()
        .map_err(|_| "Could not start the local Open in Rex helper.")?;
    let answer: Value = serde_json::from_slice(&output.stdout).map_err(|_| UNKNOWN)?;
    match (
        output.status.success(),
        answer["ok"].as_bool(),
        &answer["message"],
    ) {
        (true, Some(true), Value::Null) => Ok(()),
        (false, Some(false), Value::String(why)) if !why.trim().is_empty() => Err(why.clone()),
        _ => Err(UNKNOWN.into()),
    }
}

pub struct Notice {
    pub target: Target,
    pub why: String,
    pub focus: String,
}

struct Pending {
    target: Target,
    focus: String,
    result: Receiver<Result<(), String>>,
}

#[derive(Default)]
pub(crate) struct OpenRex {
    helper: Option<Helper>,
    pending: Option<Pending>,
    pub notice: Option<Notice>,
}

impl OpenRex {
    pub fn enable(&mut self, argv: Option<Vec<String>>, owner: Vec<String>, wake: Waker) {
        self.helper = argv
            .filter(|argv| !argv.is_empty())
            .map(|argv| Helper { argv, owner, wake });
    }

    pub fn refusal(&self, nav: &Navigator, target: &Target) -> Option<&'static str> {
        if target.host != "local" {
            return Some(
                "Open in Rex selects blocks on This Mac. This worker belongs to a remote host.",
            );
        }
        if !target.worker.as_deref().is_some_and(valid_block) {
            return Some("The exact Rex block ID is unavailable.");
        }
        if self.helper.is_none() {
            return Some("The local Open in Rex helper is unavailable.");
        }
        if nav.resolve(target).is_err() || nav.worker(target).is_none() {
            return Some("This worker is no longer on the connected local Board.");
        }
        if self.pending.is_some() {
            return Some("An Open in Rex action is already in progress.");
        }
        None
    }

    pub fn start(&mut self, nav: &Navigator, target: Target, focus: String) {
        if let Some(why) = self.refusal(nav, &target) {
            self.notice = Some(Notice {
                target,
                why: why.into(),
                focus,
            });
            return;
        }
        let helper = self.helper.as_ref().expect("a checked helper");
        let Some(command) = helper.command(&target) else {
            return;
        };
        let wake = helper.wake.clone();
        let (send, result) = channel();
        // A Rex layout action may require several CLI calls. Keep the frame thread free and
        // serialize this device's activations, even when the user switches conversations.
        if std::thread::Builder::new()
            .name("open-in-rex".into())
            .spawn(move || {
                let _ = send.send(run(command));
                wake();
            })
            .is_err()
        {
            self.notice = Some(Notice {
                target,
                why: "Could not start Open in Rex.".into(),
                focus,
            });
            return;
        }
        self.notice = None;
        self.pending = Some(Pending {
            target,
            focus,
            result,
        });
    }

    pub fn poll(&mut self) -> bool {
        let Some(pending) = &self.pending else {
            return false;
        };
        let outcome = match pending.result.try_recv() {
            Ok(outcome) => outcome,
            Err(TryRecvError::Empty) => return false,
            Err(TryRecvError::Disconnected) => Err(UNKNOWN.into()),
        };
        let pending = self.pending.take().expect("a completed action");
        if let Err(why) = outcome {
            self.notice = Some(Notice {
                target: pending.target,
                why,
                focus: pending.focus,
            });
        }
        true
    }
}

fn valid_block(id: &str) -> bool {
    id.strip_prefix("block:").is_some_and(|tail| {
        (1..=64).contains(&tail.len())
            && tail
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    })
}

/// Bind an existing Rex control without changing its geometry. A session action passes its
/// owner's exact lead block, while a worker action passes its own identity.
pub(crate) fn control(
    s: &Shell,
    target: Option<Target>,
    el: El,
    description: String,
    focus: String,
    menu: bool,
    p: &Palette,
) -> El {
    let Some(target) = target else {
        return el
            .description(format!(
                "{description} The owner has no lead block on this Board."
            ))
            .aria_disabled(true)
            .focusable(false);
    };
    let description = format!(
        "{description} Block ID {}.",
        target.worker.as_deref().unwrap_or_default()
    );
    if let Some(why) = s.open_rex.refusal(&s.nav, &target) {
        return el
            .description(format!("{description} {why}"))
            .aria_disabled(true)
            .focusable(false);
    }
    let el = el
        .description(description)
        .aria_disabled(false)
        .focusable(true)
        .press_on_return();
    let el = if menu {
        el.opacity(1.0)
    } else {
        el.hover_fill(p.accent).focus_ring(2.0, -2.0, p.ring)
    };
    el.on_press(move |s: &mut Shell, tx: &mut Tx| {
        if menu {
            s.menu = None;
            tx.focus(focus.clone(), false);
        }
        s.open_rex.start(&s.nav, target.clone(), focus.clone());
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::HostState;
    use crate::tests::{act, has_state, node, read, tree, window_sized};
    use rune::a11y::Action;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    fn fake(shell: &mut Shell, script: &str) -> Target {
        for session in &mut shell.nav.sessions {
            if session.id == "atlas" {
                for worker in &mut session.workers {
                    if worker.id == "b" {
                        worker.id = "block:proof_B".into();
                    }
                }
            }
        }
        shell.open_rex.enable(
            Some(vec![
                "/bin/sh".into(),
                "-c".into(),
                script.into(),
                "private-proof".into(),
            ]),
            vec!["/fixture owner".into(), "serve".into(), "--connect".into()],
            Arc::new(|| {}),
        );
        Target::worker("local", "atlas", "block:proof_B")
    }

    const SCOPED: &str = r#"
        test "$#" = 3 && test "$1" = local && test "$2" = atlas && test "$3" = 'block:proof_B' || exit 2
        test "$RUNE_WORKER_OWNER" = '["/fixture owner","serve","--connect"]' || exit 3
    "#;

    fn finish(open: &mut OpenRex) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while open.pending.is_some() && !open.poll() {
            assert!(Instant::now() < deadline, "fake helper did not settle");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn exact_local_worker_action_uses_owner_argv_and_rejects_remote_or_stale_identity() {
        let mut shell = Shell::from_fixture();
        let target = fake(
            &mut shell,
            &format!("{SCOPED}\nprintf '%s\\n' '{{\"ok\":true}}'"),
        );
        let remote = Target::worker("studio", "atlas", "block:proof_B");
        assert!(
            shell
                .open_rex
                .refusal(&shell.nav, &remote)
                .unwrap()
                .contains("remote host")
        );
        assert!(
            shell
                .open_rex
                .refusal(
                    &shell.nav,
                    &Target::worker("local", "atlas", "block:missing")
                )
                .is_some()
        );
        assert!(
            shell
                .open_rex
                .refusal(&shell.nav, &Target::worker("local", "atlas", "b"))
                .is_some()
        );
        assert!(shell.open_rex.refusal(&shell.nav, &target).is_none());
        shell
            .open_rex
            .start(&shell.nav, target.clone(), target.key("worker"));
        assert!(
            shell
                .open_rex
                .refusal(&shell.nav, &target)
                .unwrap()
                .contains("progress")
        );
        finish(&mut shell.open_rex);
        assert!(shell.open_rex.notice.is_none());
        shell
            .nav
            .hosts
            .iter_mut()
            .find(|(host, _)| host == "local")
            .unwrap()
            .1 = HostState::Unavailable;
        assert!(shell.open_rex.refusal(&shell.nav, &target).is_some());
    }

    #[test]
    fn contextual_controls_and_failure_keep_exact_local_worker_after_navigation() {
        let mut rt = window_sized((1280., 820.));
        let local = Target::worker("local", "atlas", "block:proof_B");
        let studio = Target::worker("studio", "atlas", "block:proof_B");
        rt.update(|s, tx| {
            fake(s, &format!("{SCOPED}\nprintf '%s\\n' '{{\"ok\":false,\"message\":\"Rex focused the block. Permission denied.\"}}'\nexit 1"));
            s.open(local.clone(), tx);
        });
        rt.frame(0.);
        let header = node(&tree(&rt), &local.key("open-in-rex")).unwrap();
        assert!(!has_state(&header, "disabled"));
        assert!(
            header["description"]
                .as_str()
                .unwrap()
                .contains("host local. Block ID block:proof_B")
        );
        act(&mut rt, &studio.key("row-menu"), Action::Click);
        let remote = node(&tree(&rt), &studio.key("worker-open-in-rex")).unwrap();
        assert!(has_state(&remote, "disabled"));
        assert!(
            remote["description"]
                .as_str()
                .unwrap()
                .contains("remote host")
        );
        rt.update(|s, _| s.menu = None);
        rt.frame(0.);
        act(&mut rt, &local.key("row-menu"), Action::Click);
        let menu = node(&tree(&rt), &local.key("worker-open-in-rex")).unwrap();
        assert!(!has_state(&menu, "disabled"));
        assert!(
            menu["description"]
                .as_str()
                .unwrap()
                .contains("block:proof_B")
        );
        act(&mut rt, &local.key("worker-open-in-rex"), Action::Click);
        rt.update(|s, tx| {
            s.open(studio.clone(), tx);
            finish(&mut s.open_rex);
        });
        rt.frame(0.);
        assert!(node(&tree(&rt), &studio.key("open-in-rex-error")).is_none());
        let notice = node(&tree(&rt), &local.key("open-in-rex-error")).unwrap();
        assert_eq!(notice["name"], "Rex focused the block. Permission denied.");
        act(
            &mut rt,
            &local.key("open-in-rex-error-dismiss"),
            Action::Click,
        );
        assert!(read(&mut rt, |s| s.open_rex.notice.is_none()));
        assert!(read(&mut rt, |s| s.nav.open_target() == Some(&studio)));
    }

    #[test]
    fn incomplete_or_unconfirmed_helper_output_never_reports_success() {
        for script in [
            "printf '{\"ok\":true}'; exit 1",
            "printf '{\"ok\":false}'",
            "printf 'incomplete'",
        ] {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", script]);
            assert_eq!(run(command), Err(UNKNOWN.into()));
        }
    }

    #[test]
    fn effort_menu_and_dashboard_use_the_board_lead_and_block_ids() {
        let mut rt = window_sized((1280., 920.));
        let effort = Target::session("local", "atlas");
        let block = Target::worker("local", "atlas", "block:proof_B");
        let lead = Target::worker("local", "atlas", "block:proof_lead");
        rt.update(|s, tx| {
            // The Board and inventory name the same real lead, distinct from Worker B.
            fake(s, r#"
                test "$#" = 3 && test "$1" = local && test "$2" = atlas || exit 2
                test "$RUNE_WORKER_OWNER" = '["/fixture owner","serve","--connect"]' || exit 3
                case "$3" in block:proof_lead|block:proof_B) printf '{"ok":false,"message":"Synthetic Rex refusal for %s."}\n' "$3"; exit 1 ;; esac
                exit 2
            "#);
            let home = s.dashboard.homes.get_mut(&("local".into(), "atlas".into())).unwrap();
            home.blocks.iter_mut().find(|row| row.id == "b").unwrap().id = "block:proof_B".into();
            let lead_row = home.blocks.iter_mut().find(|row| row.id == "lead").unwrap();
            lead_row.id = "block:proof_lead".into();
            let lead_row = lead_row.clone();
            home.orchestrator = Some("block:proof_lead".into());
            let lead_detail = home.details.remove("lead").unwrap();
            home.details.insert("block:proof_lead".into(), lead_detail);
            let block_detail = home.details.remove("b").unwrap();
            home.details.insert("block:proof_B".into(), block_detail);
            home.details.get_mut("a").unwrap().parent = Some("block:proof_lead".into());
            s.nav.sessions.iter_mut().find(|session| session.host == "local" && session.id == "atlas").unwrap().workers.push(lead_row);
            s.open(effort.clone(), tx);
        });
        rt.frame(0.);
        let dashboard_key = crate::model::item_key("dashboard-block-rex", &effort, "block:proof_B");
        let dashboard = node(&tree(&rt), &dashboard_key).unwrap();
        assert!(!has_state(&dashboard, "disabled"));
        assert!(
            dashboard["description"]
                .as_str()
                .unwrap()
                .contains("host local. Block ID block:proof_B")
        );
        act(&mut rt, &effort.key("row-menu"), Action::Click);
        let menu = node(&tree(&rt), &effort.key("open-in-rex")).unwrap();
        assert!(!has_state(&menu, "disabled"));
        assert!(
            menu["description"]
                .as_str()
                .unwrap()
                .contains("lead block in Rex. Block ID block:proof_lead")
        );
        act(&mut rt, &effort.key("open-in-rex"), Action::Click);
        rt.update(|s, _| finish(&mut s.open_rex));
        rt.frame(0.);
        assert!(read(&mut rt, |s| s.open_rex.notice.as_ref().is_some_and(
            |n| n.target == lead
                && n.focus == effort.key("session")
                && n.why == "Synthetic Rex refusal for block:proof_lead."
        )));
        act(
            &mut rt,
            &lead.key("open-in-rex-error-dismiss"),
            Action::Click,
        );
        act(&mut rt, &dashboard_key, Action::Click);
        rt.update(|s, _| finish(&mut s.open_rex));
        rt.frame(0.);
        assert!(read(&mut rt, |s| s.open_rex.notice.as_ref().is_some_and(
            |n| n.target == block
                && n.focus == dashboard_key
                && n.why == "Synthetic Rex refusal for block:proof_B."
        )));
    }
}
