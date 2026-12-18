use super::*;
use rune::a11y::{Action, ActionData, Point};
use rune::tok::{Family, TextStyle};
use rune::{Env, Runtime, Tx, col, row, text};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const FIXTURES: &str = include_str!("../../../../tests/fixtures/rune/code-block-highlight.json");
const ORACLE: &str =
    include_str!("../../../../tests/fixtures/rune/code-block-highlight-shiki.json");

fn valid_spans(source: &str, spans: &[ColorSpan]) {
    let mut last = 0;
    for span in spans {
        let (start, end) = (span.start as usize, span.end as usize);
        assert!(start >= last && start < end);
        assert!(source.is_char_boundary(start) && source.is_char_boundary(end));
        assert!(end <= MAX_SOURCE);
        let full = span.to_span();
        assert_eq!(full.weight, None);
        assert_eq!(full.size, None);
        assert_eq!(full.bg, None);
        assert_eq!(full.underline, None);
        assert!(!full.italic && !full.mono);
        last = end;
    }
    assert!(spans.len() <= MAX_SPANS);
}

#[test]
fn strict_language_and_completion_gate_and_exact_cache() {
    let source = "fn main() { let answer = 42; }";
    let mut painter = Painter::default();
    let light = painter.spans("rust", source, true, Theme::Light);
    let dark = painter.spans("RS", source, true, Theme::Dark);
    assert!(!light.is_empty());
    assert_ne!(light, dark);
    assert!(Rc::ptr_eq(
        &light,
        &painter.spans("RUST", source, true, Theme::Light)
    ));
    for tag in [
        "",
        "text",
        "plain",
        "plaintext",
        "unknown",
        "auto",
        "htm",
        "patch",
        "shellsession",
        "angular-ts",
        "golang",
        "hpp",
        "rust ",
        "rust\njson",
    ] {
        assert!(
            painter.spans(tag, source, true, Theme::Light).is_empty(),
            "{tag:?}"
        );
    }
    for group in LANGUAGES {
        let grammar = Lang::from_name(group[0]).unwrap();
        for alias in *group {
            assert_eq!(supported_language(alias), Some(grammar));
            assert_eq!(
                supported_language(&alias.to_ascii_uppercase()),
                Some(grammar)
            );
            assert!(painter.spans(alias, source, false, Theme::Dark).is_empty());
        }
    }
    assert!(painter.spans("rust", source, false, Theme::Dark).is_empty());
    assert!(painter.spans("rust", "", true, Theme::Light).is_empty());
    let edited = "fn main() { let answer = '🫖'; }";
    let next = painter.spans("rust", edited, true, Theme::Light);
    assert!(!Rc::ptr_eq(&light, &next));
    valid_spans(edited, &next);
    assert_eq!(
        light,
        painter.spans("rust", source, true, Theme::Light),
        "late paint for changed bytes cannot overwrite the original spans"
    );
}

#[test]
fn cache_reuses_multiple_fences_and_evicts_the_least_recent_source() {
    let mut painter = Painter::default();
    let first = "fn first() {}";
    let second = "fn second() {}";
    let original = painter.spans("rust", first, true, Theme::Light);
    let other = painter.spans("rust", second, true, Theme::Light);
    assert!(Rc::ptr_eq(
        &original,
        &painter.spans("rs", first, true, Theme::Light)
    ));
    for i in 0..MAX_CACHED - 1 {
        painter.spans("rust", &format!("fn f{i}() {{}}"), true, Theme::Dark);
    }
    assert_eq!(painter.recent.len(), MAX_CACHED);
    assert!(Rc::ptr_eq(
        &original,
        &painter.spans("rust", first, true, Theme::Light)
    ));
    let reloaded = painter.spans("rust", second, true, Theme::Light);
    assert_eq!(reloaded, other);
    assert!(!Rc::ptr_eq(&reloaded, &other));
    assert_eq!(painter.recent.len(), MAX_CACHED);
}

#[test]
fn bounded_prefix_and_range_validation() {
    let mut painter = Painter::default();
    let line = "let v = \"café 🫖\";\r\n";
    let source = line.repeat(MAX_SOURCE / line.len() + 10);
    let prefix = colored_prefix(&source);
    assert!(prefix.len() <= MAX_SOURCE);
    assert!(prefix.ends_with("\r\n"));
    assert!(source.starts_with(prefix));
    let spans = painter.spans("rust", &source, true, Theme::Light);
    assert!(!spans.is_empty());
    valid_spans(prefix, &spans);
    let one_line = format!("let text = \"{}\"", "🫖".repeat(MAX_SOURCE / 4));
    assert!(one_line.len() > MAX_SOURCE);
    assert!(
        painter
            .spans("rust", &one_line, true, Theme::Dark)
            .is_empty()
    );

    let dense = "{};".repeat(30_000);
    let spans = painter.spans("ts", &dense, true, Theme::Light);
    valid_spans(&dense, &spans);
    assert!(!spans.is_empty());

    let tok = Token::from_name("number").unwrap();
    let language = Lang::from_name("ts").unwrap();
    let dense_tokens = (0..MAX_SPANS + 1).map(|i| (i..i + 1, tok)).collect();
    let bounded = paint_colors(language, &dense, dense_tokens, &mut Highlighter::new()).unwrap();
    assert_eq!(bounded.light.len(), MAX_SPANS);
    assert_eq!(bounded.dark.len(), MAX_SPANS);
    assert!(paint_colors(language, "é", vec![(0..1, tok)], &mut Highlighter::new()).is_none());
    assert!(
        paint_colors(
            language,
            "123",
            vec![(0..2, tok), (1..3, tok)],
            &mut Highlighter::new()
        )
        .is_none()
    );
    assert!(paint_colors(language, "123", vec![(0..10, tok)], &mut Highlighter::new()).is_none());

    // A single native HTML string capture can split into thousands of entities. The cap
    // applies to those emitted ranges too, not just the number of lexer records.
    let html = Lang::from_name("html").unwrap();
    let entities = format!("=\"{}\"", "&amp;".repeat(MAX_SPANS / 2));
    let equals = Token::from_name("punctuation.delimiter.html").unwrap();
    let string = Token::from_name("string").unwrap();
    let colors = paint_colors(
        html,
        &entities,
        vec![(0..1, equals), (1..entities.len(), string)],
        &mut Highlighter::new(),
    )
    .unwrap();
    assert_eq!(colors.light.len(), MAX_SPANS);
    assert_eq!(colors.dark.len(), MAX_SPANS);
    valid_spans(&entities, &colors.light);

    // A malformed hunk capture keeps its generic ink; an unfinished or malformed character
    // reference inside an attribute stays string ink. No invented subranges.
    let diff = Lang::from_name("diff").unwrap();
    let malformed = "@@ -bad +1 @@";
    let attribute = Token::from_name("attribute").unwrap();
    let colors = paint_colors(
        diff,
        malformed,
        vec![(0..malformed.len(), attribute)],
        &mut Highlighter::new(),
    )
    .unwrap();
    assert_eq!(colors.light.len(), 1);
    assert_eq!(colors.light[0].end as usize, malformed.len());
    let attribute_source = "=\"&bad &foo-bar; &#xGG; &amp;\"";
    let colors = paint_colors(
        html,
        attribute_source,
        vec![(0..1, equals), (1..attribute_source.len(), string)],
        &mut Highlighter::new(),
    )
    .unwrap();
    for invalid in ["&bad", "&foo-bar;", "&#xGG;"] {
        let start = attribute_source.find(invalid).unwrap();
        assert_eq!(
            native_color_at(&colors.light, start).as_deref(),
            Some("#199f43")
        );
    }
    assert_eq!(
        native_color_at(&colors.light, attribute_source.find("&amp;").unwrap()).as_deref(),
        Some("#636363")
    );
}

#[test]
fn python_field_lexing_keeps_bounded_work_and_native_fallback() {
    let line = "f\"{name}\"\n";
    let source = line.repeat(300);
    let mut painter = Painter::default();
    let dark = painter.spans("python", &source, true, Theme::Dark);
    valid_spans(&source, &dark);
    let field = line.find("name").unwrap();
    assert_eq!(native_color_at(&dark, field), None);
    assert_eq!(
        native_color_at(&dark, 299 * line.len() + field).as_deref(),
        Some("#5ecc71")
    );
}

fn hex_rgb(color: Color) -> String {
    let hex = color.hex();
    assert!(hex.ends_with("ff"), "foreground paint is opaque");
    hex[..7].to_owned()
}

fn span_json(spans: &[ColorSpan]) -> Vec<Value> {
    spans
        .iter()
        .map(|span| {
            json!({
                "start": span.start,
                "end": span.end,
                "color": hex_rgb(span.color),
            })
        })
        .collect()
}

fn native_color_at(spans: &[ColorSpan], offset: usize) -> Option<String> {
    spans
        .iter()
        .find(|span| span.start as usize <= offset && offset < span.end as usize)
        .map(|span| hex_rgb(span.color))
}

fn shiki_color_at<'a>(shiki: &'a [Value], offset: usize, theme: &str) -> Option<&'a str> {
    let foreground = if theme == "light" {
        "#0a0a0a"
    } else {
        "#fafafa"
    };
    shiki
        .iter()
        .find(|s| {
            s["start"].as_u64().unwrap() as usize <= offset
                && offset < s["end"].as_u64().unwrap() as usize
        })
        .and_then(|s| s[theme].as_str())
        .filter(|&color| color != foreground)
}

fn compare_theme(source: &str, native: &[ColorSpan], shiki: &[Value], theme: &str) -> Value {
    let (mut equal, mut different, mut native_plain, mut oracle_plain) = (0, 0, 0, 0);
    let mut disagreements = Vec::new();
    // Count Unicode scalar starts, excluding whitespace, because TextMate often folds whitespace
    // into adjacent tokens while the native lexer leaves those bytes in the text's base color.
    for (at, ch) in source.char_indices().filter(|(_, ch)| !ch.is_whitespace()) {
        let a = native_color_at(native, at);
        let b = shiki_color_at(shiki, at, theme);
        match (a.as_deref(), b) {
            (a, b) if a == b => equal += 1,
            (None, Some(_)) => native_plain += 1,
            (Some(_), None) => oracle_plain += 1,
            _ => different += 1,
        }
        if a.as_deref() != b {
            disagreements.push(json!({"at": at, "char": ch, "native": a, "shiki": b}));
        }
    }
    let same_range = native
        .iter()
        .filter(|n| {
            shiki
                .iter()
                .any(|s| s["start"] == n.start && s["end"] == n.end && s[theme] == hex_rgb(n.color))
        })
        .count();
    json!({
        "totalNonWhitespaceScalars": equal + different + native_plain + oracle_plain,
        "matchingNonWhitespaceScalars": equal,
        "bothColoredDifferently": different,
        "nativePlainShikiColored": native_plain,
        "nativeColoredShikiPlain": oracle_plain,
        "exactRangeAndColorMatches": same_range,
        "differences": disagreements,
    })
}

#[test]
fn offline_pierre_oracle_and_native_fixture_spans() {
    let inputs: Value = serde_json::from_str(FIXTURES).unwrap();
    let oracle: Value = serde_json::from_str(ORACLE).unwrap();
    assert_eq!(oracle["networkAttempts"], 0);
    let cases = inputs["syntax"].as_array().unwrap();
    let expected_cases = oracle["syntax"].as_array().unwrap();
    assert_eq!(cases.len(), expected_cases.len());
    let mut painter = Painter::default();
    let mut lexer = Highlighter::new();
    let mut receipt = Vec::new();
    for (case, expected) in cases.iter().zip(expected_cases) {
        assert_eq!(case["id"], expected["id"]);
        assert_eq!(case["language"], expected["language"]);
        let source = case["code"].as_str().unwrap();
        let tag = case["language"].as_str().unwrap();
        let supported = case["expectNative"].as_bool().unwrap();
        assert_eq!(supported_language(tag).is_some(), supported, "{tag}");
        let raw_tokens: Vec<_> = supported_language(tag).map_or_else(Vec::new, |lang| {
            let (tokens, provisional) = lexer.highlight_checked(lang, source);
            assert!(!provisional);
            tokens
                .into_iter()
                .map(|(range, token)| {
                    json!({
                        "start": range.start, "end": range.end, "capture": token.name(),
                    })
                })
                .collect()
        });
        let light = painter.spans(tag, source, true, Theme::Light);
        let dark = painter.spans(tag, source, true, Theme::Dark);
        valid_spans(source, &light);
        valid_spans(source, &dark);
        assert_eq!(!light.is_empty(), supported, "{}", case["id"]);
        assert_eq!(light.len(), dark.len());
        for (l, d) in light.iter().zip(dark.iter()) {
            assert_eq!((l.start, l.end), (d.start, d.end));
        }
        if supported {
            assert!(
                light.windows(2).any(|s| s[0].color != s[1].color),
                "{}",
                case["id"]
            );
            assert_ne!(light, dark, "{}", case["id"]);
        }
        let shiki = expected["spans"].as_array().unwrap();
        for s in shiki {
            assert!(source.is_char_boundary(s["start"].as_u64().unwrap() as usize));
            assert!(source.is_char_boundary(s["end"].as_u64().unwrap() as usize));
        }
        for anchor in case["matchInk"].as_array().unwrap() {
            let anchor = anchor.as_str().unwrap();
            let base = source.find(anchor).unwrap();
            for (offset, ch) in anchor.char_indices().filter(|(_, ch)| !ch.is_whitespace()) {
                for (theme, native) in [("light", &light), ("dark", &dark)] {
                    let shiki_color = shiki_color_at(shiki, base + offset, theme).unwrap();
                    assert_eq!(
                        native_color_at(native, base + offset).as_deref(),
                        Some(shiki_color),
                        "{} {theme} {anchor:?} at {ch:?}",
                        case["id"]
                    );
                }
            }
        }
        // These boundary anchors intentionally include both styled and base-foreground ink.
        // A complete anchor must retain every matching non-whitespace scalar of both palettes.
        if let Some(anchors) = case["matchReference"].as_array() {
            for anchor in anchors {
                let anchor = anchor.as_str().unwrap();
                let base = source.find(anchor).unwrap();
                for (offset, ch) in anchor.char_indices().filter(|(_, ch)| !ch.is_whitespace()) {
                    for (theme, native) in [("light", &light), ("dark", &dark)] {
                        assert_eq!(
                            native_color_at(native, base + offset).as_deref(),
                            shiki_color_at(shiki, base + offset, theme),
                            "{} {theme} {anchor:?} at {ch:?}",
                            case["id"]
                        );
                    }
                }
            }
        }
        let light_comparison = compare_theme(source, &light, shiki, "light");
        let dark_comparison = compare_theme(source, &dark, shiki, "dark");
        if let Some(metrics) = case.get("expectMetrics") {
            for (theme, comparison) in [("light", &light_comparison), ("dark", &dark_comparison)] {
                assert_eq!(
                    comparison["matchingNonWhitespaceScalars"], metrics[theme]["matching"],
                    "{} {theme}",
                    case["id"]
                );
                assert_eq!(
                    comparison["exactRangeAndColorMatches"], metrics[theme]["exactRanges"],
                    "{} {theme}",
                    case["id"]
                );
            }
        }
        if case["expectInkParity"] == true {
            assert_eq!(
                light_comparison["differences"],
                json!([]),
                "{} light",
                case["id"]
            );
            assert_eq!(
                dark_comparison["differences"],
                json!([]),
                "{} dark",
                case["id"]
            );
        }
        receipt.push(json!({
            "id": case["id"], "language": tag, "sourceBytes": source.len(),
            "nativeTokens": raw_tokens, "nativeLight": span_json(&light), "nativeDark": span_json(&dark),
            "shiki": shiki, "lightComparison": light_comparison, "darkComparison": dark_comparison,
        }));
    }
    let native: BTreeMap<_, _> = Lang::aliases()
        .map(|(tag, lang)| (tag, lang.name()))
        .collect();
    let shiki: BTreeMap<_, _> = oracle["registry"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            (
                entry["tag"].as_str().unwrap(),
                entry["grammar"].as_str().unwrap(),
            )
        })
        .collect();
    let all_tags: BTreeSet<_> = native.keys().chain(shiki.keys()).copied().collect();
    for group in LANGUAGES {
        for tag in *group {
            let expected = match *tag {
                "jsonc" => "jsonc",
                _ if group[0] == "bash" => "shellscript",
                _ => group[0],
            };
            assert_eq!(shiki[tag], expected, "Shiki grammar for {tag}");
        }
    }
    let mut inventory: BTreeMap<&str, Vec<Value>> = BTreeMap::new();
    for tag in all_tags {
        let native_grammar = native.get(tag).copied();
        let shiki_grammar = shiki.get(tag).copied();
        let classification = if let Some(selected) = supported_language(tag) {
            assert_eq!(Some(selected.name()), native_grammar);
            assert!(
                shiki_grammar.is_some(),
                "selected tag must exist in Shiki: {tag}"
            );
            "selected"
        } else {
            assert!(
                painter
                    .spans(tag, "const fixture = 42;", true, Theme::Light)
                    .is_empty()
            );
            match (native_grammar, shiki_grammar) {
                (Some(_), Some(_)) => "both-unselected",
                (Some(_), None) => "native-only",
                (None, Some(_)) => "shiki-only",
                (None, None) => unreachable!(),
            }
        };
        inventory.entry(classification).or_default().push(json!({
            "tag": tag, "nativeGrammar": native_grammar, "shikiGrammar": shiki_grammar,
        }));
    }
    let selected = &inventory["selected"];
    assert_eq!(
        selected.len(),
        LANGUAGES.iter().map(|g| g.len()).sum::<usize>()
    );
    let syntax_grammars: BTreeSet<_> = cases
        .iter()
        .filter(|case| case["expectNative"] == true)
        .map(|case| {
            let tag = case["language"].as_str().unwrap().to_ascii_lowercase();
            shiki[tag.as_str()]
        })
        .collect();
    let selected_grammars: BTreeSet<_> = selected
        .iter()
        .map(|entry| entry["shikiGrammar"].as_str().unwrap())
        .collect();
    assert_eq!(
        syntax_grammars, selected_grammars,
        "each enabled Shiki grammar needs a fixture"
    );
    if let Some(path) = std::env::var_os("EFFORT_HIGHLIGHT_NATIVE_BENCHMARK") {
        use std::hint::black_box;
        use std::time::Instant;
        let selected: Vec<_> = cases.iter().filter(|c| c["expectNative"] == true).collect();
        let mut measured = Painter::default();
        let mut batch = || {
            for case in &selected {
                let tag = case["language"].as_str().unwrap();
                let code = case["code"].as_str().unwrap();
                black_box(measured.spans(tag, code, true, Theme::Light));
                black_box(measured.spans(tag, code, true, Theme::Dark));
            }
        };
        let cold = Instant::now();
        batch();
        let first_batch_ms = cold.elapsed().as_secs_f64() * 1000.0;
        let iterations = 100;
        let warm = Instant::now();
        for _ in 0..iterations {
            batch();
        }
        let warm_total_ms = warm.elapsed().as_secs_f64() * 1000.0;
        let source_bytes: usize = selected
            .iter()
            .map(|c| c["code"].as_str().unwrap().len())
            .sum();
        std::fs::write(path, serde_json::to_string_pretty(&json!({
            "cases": selected.len(), "sourceBytesPerBatch": source_bytes,
            "firstBatchMs": first_batch_ms, "iterations": iterations, "warmTotalMs": warm_total_ms
        })).unwrap()).unwrap();
    }
    if let Some(path) = std::env::var_os("EFFORT_HIGHLIGHT_RECEIPT") {
        std::fs::write(
            path,
            serde_json::to_string_pretty(
                &json!({ "syntax": receipt, "fallbackInventory": inventory }),
            )
            .unwrap(),
        )
        .unwrap();
    }
}

// Exercise the exact paint-only API across the portable language matrix. The real code-block
// view is covered separately by its integration fixtures.
struct Fixture {
    source: String,
    key: String,
    spans: Rc<[ColorSpan]>,
    wrapped: bool,
    size: f32,
    paragraph_direction: bool,
}

fn fixture_runtime(state: Fixture, dark: bool) -> Runtime<Fixture> {
    let mut runtime = Runtime::new(
        state,
        |state, _| {
            let ink = text(state.source.clone())
                .key(format!("{}:code", state.key))
                .font(
                    TextStyle::new(state.size, 400.0)
                        .lh(state.size * 1.375)
                        .family(Family::Mono),
                )
                .color(Color::srgb(0x777777))
                .color_spans_shared(Rc::clone(&state.spans));
            let ink = if state.paragraph_direction {
                ink.dir_by_paragraph()
                    .font_features([(*b"liga", 0), (*b"clig", 0), (*b"calt", 0)])
            } else {
                ink
            };
            let ink = if state.wrapped {
                col().w_full().child(ink.wrap())
            } else {
                col()
                    .key(format!("{}:scroll", state.key))
                    .w_full()
                    .scroll_x()
                    .child(ink.nowrap())
            };
            let copy = row()
                .key(format!("{}:copy", state.key))
                .role("button")
                .label("Copy code")
                .focusable(true)
                .size(24.0, 24.0)
                .on_press(|state: &mut Fixture, tx: &mut Tx| tx.copy(state.source.clone()));
            col().size(220.0, 360.0).child(copy).child(ink)
        },
        (240.0, 380.0),
        Env::new(dark, 1.0),
    );
    runtime.frame(0.0);
    runtime
}

#[test]
fn paint_does_not_change_font_wrap_keys_or_copy_bytes() {
    let mut painter = Painter::default();
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    for case in fixtures["syntax"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|case| case["expectNative"] == true)
    {
        let id = case["id"].as_str().unwrap();
        let source = case["code"].as_str().unwrap();
        let tag = case["language"].as_str().unwrap();
        for host in ["local", "studio"] {
            let ordinal = usize::from(id == "long-wrap");
            let key = format!(
                "code-block:{host}:fixture:block%3Asample-a:message:fixture%3Amessage%2F1:{ordinal}"
            );
            for size in [16.0, 20.0] {
                for wrapped in [true, false] {
                    let mut rt = fixture_runtime(
                        Fixture {
                            source: source.to_owned(),
                            key: key.clone(),
                            spans: Rc::from([]),
                            wrapped,
                            size,
                            paragraph_direction: matches!(tag, "md" | "markdown")
                                || id == "bidi-quoted",
                        },
                        false,
                    );
                    let clipboard = rune::clipboard::memory();
                    rt.use_clipboard(&clipboard);
                    let code_key = format!("{key}:code");
                    let copy_key = format!("{key}:copy");
                    let scroll_key = format!("{key}:scroll");
                    if id == "long-wrap" && !wrapped {
                        assert!(rt.accessibility_action(
                            &scroll_key,
                            Action::SetScrollOffset,
                            Some(ActionData::SetScrollOffset(Point { x: 40.0, y: 0.0 }))
                        ));
                        rt.frame(0.0);
                        assert_eq!(rt.scroll_offset_f64(&scroll_key), Some((40.0, 0.0)));
                    }
                    assert!(rt.accessibility_action(&copy_key, Action::Focus, None));
                    rt.frame(0.0);
                    let scroll = rt.scroll_offset_f64(&scroll_key);
                    let before = rt
                        .elements()
                        .into_iter()
                        .find(|e| e.key.as_deref() == Some(&code_key))
                        .unwrap();
                    let plain_ax = rt.accessibility_json();
                    for theme in [Theme::Light, Theme::Dark] {
                        let spans = painter.spans(tag, source, true, theme);
                        rt.update(|state, _| state.spans = spans);
                        rt.frame(0.0);
                        let after = rt
                            .elements()
                            .into_iter()
                            .find(|e| e.key.as_deref() == Some(&code_key))
                            .unwrap();
                        assert_eq!(after.rect, before.rect, "{id}, {size}, {wrapped}");
                        assert_eq!(after.text_style, before.text_style);
                        assert_eq!(after.text, before.text);
                        assert_eq!(rt.scroll_offset_f64(&scroll_key), scroll);
                        assert_eq!(
                            rt.accessibility_json(),
                            plain_ax,
                            "paint changes no AX IDs or focus"
                        );
                        assert!(rt.accessibility_action(&copy_key, Action::Click, None));
                        rt.frame(0.0);
                        assert_eq!(
                            clipboard.text().map(|text| text.to_string()).as_deref(),
                            Some(source)
                        );
                    }
                }
            }
        }
    }
}
