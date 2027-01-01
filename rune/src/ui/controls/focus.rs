use rune::El;

use crate::ui::tokens::Theme;

/// Makes `control` reachable by keyboard: Tab focuses it, Return presses it, and the focus ring
/// is the field line, as everywhere in the design.
pub fn focus(control: El, theme: &Theme) -> El {
    control
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, 0.0, theme.field_line)
}
