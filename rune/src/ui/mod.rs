//! The interface's building blocks, from the Paper file. Each layer draws with the ones above it
//! in this list and knows nothing of those below:
//!
//! 1. `tokens`: the theme. The only place a colour, text style or radius is written.
//! 2. `surface`: the window's backdrop, the glass pane and the lifted pane.
//! 3. `marks`: pixel symbols, the pull request and model marks, icons.
//! 4. `controls`: buttons, fields and meters.
//! 5. `menus`: the popup menu and its items.
//! 6. `popovers`: the usage popover, the confirm dialog, the hover card.
//! 7. `panel`: the lines of the right panel.
//! 8. `chat`: the parts of the conversation.
//! 9. `sidebar`: the left sidebar and its rows.
//! 10. `window`: the whole window, which holds the sidebar, the chat and the panel.
//!
//! Each folder holds one file per Paper component, named after it, and its `mod.rs` re-exports
//! them, so a caller writes `ui::controls::ask_button` and a block imports a layer above it as
//! `crate::ui::<layer>`. A test keeps the order.
//!
//! A block takes plain values and draws. It never reads the app's state or the engine: where a
//! block can be pressed or typed in, its caller hands it an element that already carries the
//! key, the accessible name and the handler, and the block adds the look. Two tests below keep
//! both rules.

pub mod chat;
pub mod controls;
pub mod marks;
pub mod menus;
pub mod panel;
pub mod popovers;
pub mod sidebar;
pub mod surface;
pub mod tokens;
pub mod window;

#[cfg(test)]
mod tests {
    /// The redesign's list calls an item done (`[x]`) only when its "Checked against Paper"
    /// table names the drawing it was compared with and the gallery scene that shows it.
    #[test]
    fn every_ticked_item_names_its_paper_drawing() {
        use std::collections::BTreeSet;
        let list = include_str!("../../docs/redesign-components.md");
        let ticked: BTreeSet<&str> = list
            .lines()
            .filter_map(|line| line.strip_prefix("- [x] **"))
            .filter_map(|line| line.split("**").next())
            .collect();
        let table = list
            .split("## Checked against Paper")
            .nth(1)
            .and_then(|rest| rest.split("\n## ").next())
            .expect("the list has a Checked against Paper section");
        let mut checked = BTreeSet::new();
        for row in table.lines().filter(|line| line.starts_with("| ")).skip(2) {
            let cells: Vec<&str> = row.trim_matches('|').split('|').map(str::trim).collect();
            assert!(
                cells.len() == 3 && cells.iter().all(|cell| !cell.is_empty()),
                "a row needs an item, a Paper drawing and a gallery scene: {row}"
            );
            assert!(
                cells[2].starts_with("glass-"),
                "the third cell is a gallery scene: {row}"
            );
            checked.insert(cells[0]);
        }
        assert_eq!(
            ticked, checked,
            "ticked items (left) and items with a Paper drawing recorded (right) differ"
        );
    }

    /// Every file in this folder but `skip`, with its source up to its own tests.
    fn sources(skip: &str) -> Vec<(String, String)> {
        let dir = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src/ui"));
        // Every file under `dir`, through folders inside folders (`panel/tabs`).
        fn list(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
            let entries = std::fs::read_dir(dir).unwrap();
            entries
                .map(|entry| entry.unwrap().path())
                .flat_map(|path| {
                    if path.is_dir() {
                        list(&path)
                    } else {
                        vec![path]
                    }
                })
                .collect()
        }
        list(dir)
            .into_iter()
            .filter(|path| path.file_name().unwrap() != skip)
            .map(|path| {
                let source = std::fs::read_to_string(&path).unwrap();
                let code = source.split("#[cfg(test)]").next().unwrap().to_owned();
                let name = path.strip_prefix(dir).unwrap().display().to_string();
                (name, code)
            })
            .collect()
    }

    /// A block draws only with layers above its own, and names them as `crate::ui::<layer>`.
    /// A folder inside a layer (`panel/tabs`) names its own layer the same way, since it may
    /// not climb to it.
    #[test]
    fn a_layer_imports_only_the_layers_above_it() {
        const LAYERS: [&str; 10] = [
            "tokens", "surface", "marks", "controls", "menus", "popovers", "panel", "chat",
            "sidebar", "window",
        ];
        let place = |name: &str| LAYERS.iter().position(|layer| *layer == name);
        for (path, code) in sources("mod.rs") {
            let layer = path.split(['/', '.']).next().unwrap();
            let own = place(layer).unwrap_or_else(|| panic!("{path} is in no listed layer"));
            assert!(
                !code.contains("super::super"),
                "{path} climbs with super::super"
            );
            for used in code.split("crate::ui::").skip(1) {
                let used = used.split(|c: char| !c.is_alphanumeric() && c != '_');
                let used = used.into_iter().next().unwrap();
                let nested = path.matches(['/', '\\']).count() > 1 && used == layer;
                let above = nested || place(used).is_some_and(|at| at < own);
                assert!(above, "{path} (layer {layer}) imports `{used}`");
            }
        }
    }

    #[test]
    fn colours_text_styles_and_radii_are_written_only_in_tokens() {
        let radius = (0..10).map(|digit| format!(".radius({digit}"));
        let banned: Vec<String> = [
            "hex(",
            "oklch(",
            "Color {",
            "Color::WHITE",
            "Color::BLACK",
            "TextStyle::new",
        ]
        .into_iter()
        .map(str::to_owned)
        .chain(radius)
        .collect();
        for (path, code) in sources("tokens.rs") {
            for word in &banned {
                assert!(
                    !code.contains(word.as_str()),
                    "{path} writes `{word}`: take it from tokens"
                );
            }
        }
    }

    #[test]
    fn blocks_never_reach_into_the_app() {
        for (path, code) in sources("") {
            let outside = code.matches("crate::").count() - code.matches("crate::ui").count();
            assert_eq!(outside, 0, "{path} uses the app's own modules");
        }
    }
}
