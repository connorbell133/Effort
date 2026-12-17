use super::*;

#[test]
fn the_file_filter_matches_as_the_renderers_does() {
    let patterns = split_patterns(" *.ts , ./src/**,*.{md,py} ,, ");
    assert_eq!(patterns, ["*.ts", "src/**", "*.{md,py}"]);
    let files = [
        "README.md",
        "mac-app/src/main/bridge.ts",
        "mac-app/src/main/bridge.test.ts",
        "mac-app/src/shared/fixtures.ts",
        "rex_effort/effort.py",
        "tests/test_logic.py",
        "mac-app/pnpm-lock.yaml",
    ];
    let matching = |pattern: &str| -> Vec<&str> {
        files
            .into_iter()
            .filter(|f| matches_pattern(f, pattern))
            .collect()
    };
    assert_eq!(matching("Bridge"), [files[1], files[2]]);
    assert_eq!(matching("src/main"), [files[1], files[2]]);
    assert_eq!(matching("*.py"), [files[4], files[5]]);
    assert_eq!(matching("*.{md,yaml}"), [files[0], files[6]]);
    assert!(matches_pattern(files[1], "ma?n"));
    assert!(!matches_pattern(files[1], "*.t"));
    assert_eq!(
        matching("mac-app/src/**/*.ts"),
        [files[1], files[2], files[3]]
    );
    assert!(matching("mac-app/*.ts").is_empty());
    assert_eq!(matching("src/*/fixtures.ts"), [files[3]]);
}

#[test]
fn a_patch_becomes_the_renderers_hunks_and_split_rows() {
    let patch = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -2,3 +2,3 @@ fn x\n keep\n--- not a header\n+++ nor this\n end\n@@ -9 +9,2 @@\n last\n+more\n\\ No newline at end of file\n";
    let hunks = hunks(patch);
    assert_eq!(hunks.iter().map(|h| h.skipped).collect::<Vec<_>>(), [1, 4]);
    let shown: Vec<_> = hunks[0]
        .lines
        .iter()
        .map(|l| (l.kind, l.old, l.new, l.text.as_str()))
        .collect();
    assert_eq!(
        shown,
        [
            (Kind::Context, Some(2), Some(2), "keep"),
            (Kind::Deletion, Some(3), None, "-- not a header"),
            (Kind::Addition, None, Some(3), "++ nor this"),
            (Kind::Context, Some(4), Some(4), "end"),
        ]
    );
    assert_eq!(hunks[1].lines.len(), 2);
    let rows = split_rows(&hunks[0].lines);
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1].0.unwrap().kind, Kind::Deletion);
    assert_eq!(rows[1].1.unwrap().kind, Kind::Addition);
    // A new file has no lines before it, so nothing is skipped.
    assert_eq!(super::hunks("@@ -0,0 +1 @@\n+notes\n")[0].skipped, 0);
}

/// `blockDiffPatch.ts` sends up to 3,000 lines of whole hunks per file; all of them are shown,
/// and only the engine's `truncated` says there was more.
#[test]
fn a_full_size_patch_is_drawn_whole_and_truncation_is_the_engines() {
    let patch = format!("@@ -0,0 +1,2999 @@\n{}", "+line\n".repeat(2999));
    assert_eq!(hunks(&patch)[0].lines.len(), 2999);
}
