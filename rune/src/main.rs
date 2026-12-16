#![forbid(unsafe_code)]

use rune::tok::{self, type_};
use rune::{AppSpec, Cx, El, col, row, text};

#[derive(Default)]
struct Shell {
    details_open: bool,
}

fn shell() -> AppSpec<Shell> {
    AppSpec::new("Effort", (720.0, 480.0), Shell::default, view)
}

fn view(state: &Shell, cx: &mut Cx<Shell>) -> El {
    let dark = cx.system_dark();
    let theme = tok::theme(dark);
    let details_button = row()
        .key("build-details-button")
        .role("button")
        .label("Build details")
        .description_static("Show or hide the Rune build version.")
        .expanded(state.details_open)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, 2.0, tok::accent(0, dark))
        .padding(10.0)
        .radius(6.0)
        .fill(theme.control_off)
        .on_press(|state: &mut Shell| state.details_open = !state.details_open)
        .child(text("Build details").font(type_::BODY).color(theme.text));

    let mut shell = col()
        .key("effort-shell")
        .w_full()
        .h_full()
        .center()
        .gap(16.0)
        .fill(theme.bg)
        .child(
            text("Effort")
                .key("shell-title")
                .font(tok::TextStyle::new(22.0, 600.0))
                .color(theme.text),
        )
        .child(details_button);

    if state.details_open {
        shell = shell.child(
            text(concat!(
                "Rune development build ",
                env!("CARGO_PKG_VERSION")
            ))
            .key("build-details")
            .font(type_::BODY)
            .color(theme.text),
        );
    }

    shell
}

fn main() {
    // Rune handles windowed launch and headless CLI flags from the same app specification.
    rune::run(shell());
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Key, KeyEvent, Runtime};

    #[test]
    fn keyboard_opens_and_closes_build_details() {
        let spec = shell();
        let mut runtime = Runtime::new((spec.init)(), spec.view, spec.size, Env::new(false, 1.0));
        runtime.frame(0.0);
        assert!(runtime.find("build-details").is_none());

        runtime.key(KeyEvent {
            key: Key::Tab,
            mods: Default::default(),
        });
        runtime.frame(0.0);
        for open in [true, false] {
            runtime.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            runtime.frame(0.0);
            assert_eq!(runtime.find("build-details").is_some(), open);
        }
    }
}
