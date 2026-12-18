//! File inspector selection and read lifetime. The caller supplies the admitted route and the
//! capability of its exact owning connection. This module has no transport or filesystem I/O.

pub mod view;

use crate::model::Target;
#[cfg(test)]
use rune::Pixels;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Origin {
    #[cfg(test)]
    #[allow(dead_code)] // The separate File harness also exercises live selections.
    Live,
    ArchivedReport(String),
}

pub struct Selection {
    pub target: Target,
    pub effort: String,
    pub worker: String,
    pub origin: Origin,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Owner {
    Disconnected,
    Unsupported,
    ReadFile { host: String, epoch: u64 },
}

/// Retained by the adapter beside the pending invocation and returned with its result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Read {
    pub target: Target,
    pub path: String,
    pub owner_epoch: u64,
    generation: u64,
}

impl Read {
    pub fn generation(&self) -> u64 {
        self.generation
    }

    #[cfg(test)]
    #[allow(dead_code)] // Bridge arguments are asserted from the separate File harness.
    pub fn args(&self) -> [&str; 3] {
        [
            &self.target.session,
            self.target
                .worker
                .as_deref()
                .expect("File read has a worker"),
            &self.path,
        ]
    }
}

pub enum Content {
    Text {
        text: String,
        truncated: bool,
    },
    #[cfg(test)]
    #[allow(dead_code)] // Image coverage belongs to the separate File harness.
    Image(Pixels),
}

pub struct File {
    /// The canonical path returned by the scoped owner read.
    pub path: String,
    pub content: Content,
}

#[derive(Clone, Copy)]
pub enum Failure {
    Unavailable,
    UnsupportedType,
}

enum Body {
    Empty,
    Disconnected,
    Unsupported,
    Loading(Read),
    Unavailable(Failure),
    Ready(File),
}

struct OpenFile {
    selection: Selection,
    owner: Owner,
    body: Body,
    source: bool,
    view: u64,
}

#[derive(Clone, Copy)]
pub enum Action {
    Rendered,
    Source,
    Retry,
    CopyPath,
}

#[derive(Default)]
pub struct Inspector {
    open: Option<OpenFile>,
    generation: u64,
}

impl Inspector {
    /// Keep the inspector instance for the lifetime of the window so generations survive closing
    /// and reopening a tab. ArchivedReport carries the report path of the admitted archive row.
    pub fn open(&mut self, selection: Selection, owner: Owner) -> Option<Read> {
        self.close();
        let allowed = match &selection.origin {
            #[cfg(test)]
            Origin::Live => true,
            Origin::ArchivedReport(report) => report == &selection.path,
        };
        if !allowed || selection.target.worker.as_deref().is_none_or(str::is_empty) {
            return None;
        }
        self.open = Some(OpenFile {
            selection,
            owner,
            body: Body::Empty,
            source: false,
            view: self.advance(),
        });
        self.begin_read()
    }

    pub fn selection(&self) -> Option<&Selection> {
        Some(&self.open.as_ref()?.selection)
    }

    pub fn pending(&self) -> Option<&Read> {
        match &self.open.as_ref()?.body {
            Body::Loading(read) => Some(read),
            _ => None,
        }
    }

    pub fn close(&mut self) {
        self.open = None;
    }

    /// Use on a capability or connection change for the currently mounted route. A new owner
    /// clears the displayed data immediately and may refresh only that route's exact selection.
    pub fn owner_changed(&mut self, target: &Target, owner: Owner) -> Option<Read> {
        let file = self.open.as_mut()?;
        if file.selection.target != *target || file.owner == owner {
            return None;
        }
        if matches!(&owner, Owner::ReadFile { host, .. } if host != &target.host) {
            return None;
        }
        file.owner = owner;
        self.begin_read()
    }

    /// Integrations must attach the captured request from the actual responding connection.
    pub fn complete(&mut self, read: &Read, result: Result<File, Failure>) -> bool {
        let Some(open) = self.open.as_mut() else {
            return false;
        };
        if !matches!(&open.body, Body::Loading(pending) if pending == read) {
            return false;
        }
        open.body = match result {
            Ok(file) if !file.path.is_empty() => Body::Ready(file),
            Ok(_) => Body::Unavailable(Failure::Unavailable),
            Err(error) => Body::Unavailable(error),
        };
        true
    }

    /// Apply a UI action only to the same opened file that emitted it.
    pub fn act(&mut self, view: u64, action: Action) -> (Option<Read>, Option<String>) {
        let Some(open) = self.open.as_mut().filter(|file| file.view == view) else {
            return (None, None);
        };
        match action {
            Action::Retry if matches!(open.body, Body::Unavailable(_)) => (self.begin_read(), None),
            Action::Rendered | Action::Source if open.markdown() => {
                open.source = matches!(action, Action::Source);
                (None, None)
            }
            Action::CopyPath => (None, open.path_to_copy().map(str::to_owned)),
            _ => (None, None),
        }
    }

    fn begin_read(&mut self) -> Option<Read> {
        let generation = self.advance();
        let open = self.open.as_mut()?;
        let selection = &open.selection;
        if selection.path.is_empty() {
            open.body = Body::Empty;
            return None;
        }
        open.body = match &open.owner {
            Owner::ReadFile { host, epoch } if *host == selection.target.host => {
                let read = Read {
                    target: selection.target.clone(),
                    path: selection.path.clone(),
                    owner_epoch: *epoch,
                    generation,
                };
                open.body = Body::Loading(read.clone());
                return Some(read);
            }
            Owner::Unsupported => Body::Unsupported,
            Owner::Disconnected | Owner::ReadFile { .. } => Body::Disconnected,
        };
        None
    }

    fn advance(&mut self) -> u64 {
        self.generation = self
            .generation
            .checked_add(1)
            .expect("File generation exhausted");
        self.generation
    }
}

impl OpenFile {
    fn path_to_copy(&self) -> Option<&str> {
        match &self.body {
            Body::Ready(file) => Some(&file.path),
            _ => None,
        }
    }

    fn display_path(&self) -> &str {
        self.path_to_copy().unwrap_or(&self.selection.path)
    }

    fn markdown(&self) -> bool {
        matches!(
            &self.body,
            Body::Ready(File {
                content: Content::Text { .. },
                ..
            })
        ) && self
            .display_path()
            .rsplit_once('.')
            .is_some_and(|(_, ext)| {
                ["md", "mdx", "markdown", "mdown", "mkd"]
                    .iter()
                    .any(|v| ext.eq_ignore_ascii_case(v))
            })
    }
}
