//! Code-fence eligibility and exact identity, shared by drawing and activation.

use crate::model::{Target, encode_key};

const SHELL_LANGUAGES: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "shell",
    "console",
    "shellsession",
    "fish",
];

// JavaScript's trim and \s use WhiteSpace plus LineTerminator. Rust includes NEL and omits BOM.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000D}' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
            | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

fn lines(code: &str) -> impl Iterator<Item = &str> {
    code.strip_suffix('\n').unwrap_or(code).split('\n')
}

fn prompt_body(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches(js_space).strip_prefix(['!', '$'])?;
    rest.starts_with(js_space)
        .then(|| rest.trim_start_matches(js_space))
}

pub fn eligible(code: &str, language: &str) -> bool {
    let mut nonblank = lines(code)
        .map(|line| line.trim_end_matches(js_space))
        .filter(|line| !line.is_empty())
        .peekable();
    nonblank.peek().is_some()
        && (SHELL_LANGUAGES
            .iter()
            .any(|tag| language.eq_ignore_ascii_case(tag))
            || nonblank.all(|line| prompt_body(line).is_some_and(|body| !body.is_empty())))
}

pub fn normalize(code: &str) -> String {
    lines(code)
        .map(|line| prompt_body(line).unwrap_or(line))
        .collect::<Vec<_>>()
        .join("\n")
        .trim_matches(js_space)
        .to_owned()
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Fence {
    pub source: Target,
    pub message: String,
    pub ordinal: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Control {
    pub id: String,
    pub name: &'static str,
    pub help: String,
}

impl Fence {
    pub fn control(
        &self,
        worker_name: &str,
        capable: bool,
        code: &str,
        language: &str,
    ) -> Option<Control> {
        if !capable || self.source.worker.is_none() || !eligible(code, language) {
            return None;
        }
        Some(Control {
            id: format!("{}:run", self.key()),
            name: "Run in a new shell block",
            help: format!(
                "Runs {} in a new shell block, using the source worker's working directory when available.",
                self.source_help(Some(worker_name), Some(language)),
            ),
        })
    }
}

pub(super) fn worker_help(source: &Target, name: Option<&str>) -> String {
    format!(
        "{} in {} on host {} (worker {:?})",
        name.filter(|name| !name.is_empty())
            .unwrap_or("Worker")
            .escape_debug(),
        source.session.escape_debug(),
        source.host.escape_debug(),
        source.worker.as_deref().unwrap_or_default(),
    )
}

impl Fence {
    pub fn key(&self) -> String {
        let base = encode_key(
            &format!("{}:message", self.source.key("code-block")),
            [&self.message],
        );
        format!("{base}:{}", self.ordinal)
    }

    /// Recover display metadata from a journal key when its transcript message is unavailable.
    pub(super) fn from_key(source: &Target, key: &str) -> Option<Self> {
        let prefix = format!("{}:message:", source.key("code-block"));
        let (message, ordinal) = key.strip_prefix(&prefix)?.rsplit_once(':')?;
        let fence = Self {
            source: source.clone(),
            message: message
                .replace("%3A", ":")
                .replace("%2F", "/")
                .replace("%25", "%"),
            ordinal: ordinal.parse().ok()?,
        };
        (fence.key() == key && fence.ordinal < usize::MAX).then_some(fence)
    }

    pub(super) fn source_help(&self, name: Option<&str>, language: Option<&str>) -> String {
        format!(
            "{} in message {:?} from {}",
            super::view::display_name(self.ordinal, language),
            self.message,
            worker_help(&self.source, name),
        )
    }
}
