use rune::{El, Icon, el, icon, text};

use crate::ui::tokens::{self, Theme};

static CLAUDE: Icon = Icon {
    name: "ui-claude",
    view: 257.0,
    body: concat!(
        r#"<path fill="currentColor" transform="translate(0.5 0)" d=""#,
        include_str!("../../../assets/claude-mark.d"),
        r#""/>"#
    ),
};
static CODEX: Icon = Icon {
    name: "ui-codex",
    view: 411.0,
    body: concat!(
        r#"<path fill="currentColor" fill-rule="evenodd" transform="translate(-100 -100)" d=""#,
        include_str!("../../../assets/codex-mark.d"),
        r#""/>"#
    ),
};
static OPENCODE: Icon = Icon {
    name: "ui-opencode",
    view: 30.0,
    body: r#"<g fill="currentColor" transform="translate(3 0)"><path fill-rule="evenodd" d="M0 0h24v30H0V0Zm6 6v18h12V6H6Z"/><path d="M6 15h12v9H6z" opacity="0.4"/></g>"#,
};

/// The harness a block runs on: its own mark, or its first letter for one with no mark here.
pub fn model_mark(harness: &str, theme: &Theme) -> El {
    let mark = match harness {
        "claude" => &CLAUDE,
        "codex" => &CODEX,
        "opencode" => &OPENCODE,
        other => {
            let letter: String = other.chars().take(1).flat_map(char::to_uppercase).collect();
            return el()
                .size(tokens::MARK, tokens::MARK)
                .center()
                .child(text(letter).font(tokens::FACT_MEDIUM).color(theme.mark))
                .a11y_hidden();
        }
    };
    icon(mark, tokens::MARK).color(theme.mark).a11y_hidden()
}
