//! Opens one recorded report in an admitted archive. The File state is separate from the
//! transcript, and only the selected owner may authorize and read the report.

use rune::{El, Shadow, Tx, col, icon, row, text};

use super::ArchiveView;
use crate::Shell;
use crate::engine::{HostStatus, Read, Update};
use crate::file_inspector::{Action, Content, Failure, File, Origin, Owner, Selection};
use crate::model::Target;
use crate::theme::{self, Palette, XS};

impl Shell {
    pub(crate) fn archive_report_path(&self, target: &Target) -> Option<&str> {
        if !self
            .dashboard
            .portfolio
            .iter()
            .any(|row| row.effort && row.host == target.host && row.name == target.session)
        {
            return None;
        }
        match &self.settings.as_ref()?.page {
            crate::settings::Page::Archived(page) => page.report_path(target),
            _ => None,
        }
    }

    fn archive_report_owner(&self, target: &Target) -> Owner {
        match self
            .live
            .as_ref()
            .and_then(|live| live.client.archive_report_support(&target.host))
        {
            Some((HostStatus::Ready | HostStatus::RexDown, Some(epoch))) => Owner::ReadFile {
                host: target.host.clone(),
                epoch,
            },
            Some((HostStatus::Ready | HostStatus::RexDown | HostStatus::Unsupported, _)) => {
                Owner::Unsupported
            }
            _ => Owner::Disconnected,
        }
    }

    pub(crate) fn open_archived_report(&mut self, target: &Target, tx: &mut Tx) {
        let Some(path) = self.archive_report_path(target).map(str::to_owned) else {
            return;
        };
        if self
            .archived_chat
            .current()
            .is_none_or(|archive| archive.row.target != *target)
        {
            self.open_archived_chat(target, tx);
        }
        let Some(archive) = self
            .archived_chat
            .current()
            .filter(|archive| archive.row.target == *target)
        else {
            return;
        };
        // The read-only report chip remains available while its File is shown.
        // Selecting it again focuses the existing File instead of replacing its scroll.
        if self
            .archived_report
            .selection()
            .is_some_and(|file| file.target == *target && file.path == path)
        {
            tx.focus_when_shown(target.key("archived-report-file-close"), true);
            return;
        }
        let selection = Selection {
            target: target.clone(),
            effort: target.session.clone(),
            worker: archive.row.block_name.clone(),
            origin: Origin::ArchivedReport(path.clone()),
            path,
        };
        let owner = self.archive_report_owner(target);
        self.clear_archived_report();
        let request = self.archived_report.open(selection, owner);
        self.dispatch_archived_report(request);
        tx.instant();
        tx.focus_when_shown(target.key("archived-report-file-close"), true);
    }

    pub(crate) fn clear_archived_report(&mut self) {
        if self.archived_report.selection().is_some() {
            self.archived_report.close();
            if let Some(live) = &mut self.live {
                live.client.cancel_archive_report();
            }
        }
    }

    pub(crate) fn close_archived_report(&mut self, tx: &mut Tx) {
        let Some(target) = self
            .archived_report
            .selection()
            .map(|file| file.target.clone())
        else {
            return;
        };
        self.clear_archived_report();
        tx.instant();
        tx.focus_when_shown(target.key("archived-report-show"), true);
    }

    /// Reconnect waits for the refreshed archive inventory, including the exact recorded path.
    pub(crate) fn reconcile_archived_report(&mut self) {
        let Some(file) = self.archived_report.selection() else {
            return;
        };
        if self.archive_report_path(&file.target) != Some(&file.path) {
            self.clear_archived_report();
            return;
        }
        let target = file.target.clone();
        let owner = self.archive_report_owner(&target);
        let request = self.archived_report.owner_changed(&target, owner);
        self.dispatch_archived_report(request);
    }

    pub(crate) fn archived_report_update(&mut self, update: &Update) {
        match update {
            Update::ArchiveReport {
                target,
                path,
                generation,
                report,
            } => {
                let Some(request) = self.match_archive_report(target, path, *generation) else {
                    return;
                };
                let result = match report {
                    Some(report) => Ok(File {
                        path: report.path.clone(),
                        content: Content::Text {
                            text: report.text.clone(),
                            truncated: report.truncated,
                        },
                    }),
                    None => Err(Failure::UnsupportedType),
                };
                self.archived_report.complete(&request, result);
            }
            Update::Failed {
                host,
                read:
                    Read::ArchiveReport {
                        target,
                        path,
                        generation,
                    },
                ..
            } if host == &target.host => {
                if let Some(request) = self.match_archive_report(target, path, *generation) {
                    self.archived_report
                        .complete(&request, Err(Failure::Unavailable));
                }
            }
            Update::Failed {
                host,
                read: Read::Board { session },
                code,
            } if code == "ambiguous_session"
                && self.archived_report.selection().is_some_and(|file| {
                    file.target.host == *host && file.target.session == *session
                }) =>
            {
                self.clear_archived_report();
            }
            Update::Host {
                host,
                status: status @ (HostStatus::Disconnected | HostStatus::Unsupported),
            } => {
                if let Some(file) = self
                    .archived_report
                    .selection()
                    .filter(|file| file.target.host == *host)
                {
                    let target = file.target.clone();
                    let owner = if *status == HostStatus::Unsupported {
                        Owner::Unsupported
                    } else {
                        Owner::Disconnected
                    };
                    self.archived_report.owner_changed(&target, owner);
                }
            }
            _ => {}
        }
    }

    fn match_archive_report(
        &self,
        target: &Target,
        path: &str,
        generation: u64,
    ) -> Option<crate::file_inspector::Read> {
        let request = self.archived_report.pending()?;
        (request.target == *target
            && request.path == path
            && request.generation() == generation
            && self.archive_report_path(target) == Some(path))
        .then(|| request.clone())
    }

    fn dispatch_archived_report(&mut self, request: Option<crate::file_inspector::Read>) {
        let Some(request) = request else { return };
        let Some(live) = &mut self.live else { return };
        for update in
            live.client
                .read_archive_report(&request.target, &request.path, request.generation())
        {
            self.archived_report_update(&update);
        }
    }

    fn archived_report_action(&mut self, view: u64, action: Action, tx: &mut Tx) {
        // Validate the current inventory even for a deferred press on a kept element.
        self.reconcile_archived_report();
        let (request, copy) = self.archived_report.act(view, action);
        self.dispatch_archived_report(request);
        if let Some(path) = copy {
            tx.copy(path);
        }
        tx.instant();
    }
}

pub(crate) fn panel(
    s: &Shell,
    archive: &ArchiveView,
    width: f32,
    sheet: bool,
    p: &Palette,
) -> Option<El> {
    let selected = s.archived_report.selection()?;
    let target = &archive.row.target;
    let filename = selected.path.rsplit('/').next()?;
    let context = format!(
        "{} in effort {} on host {}",
        archive.row.block_name, target.session, target.host
    );
    let content = crate::file_inspector::view::region(
        &s.archived_report,
        p,
        |body, view| report_markdown(s, body, target, &context, view, p),
        |path, body, view| {
            let name = path.rsplit('/').next().unwrap_or("").to_ascii_lowercase();
            let language = match name.as_str() {
                "dockerfile" | "makefile" => name.as_str(),
                _ => name
                    .rsplit_once('.')
                    .filter(|(stem, _)| !stem.is_empty())
                    .map_or("text", |(_, ext)| ext),
            };
            let language = match language {
                "mdx" | "mdown" | "mkd" => "markdown",
                other => other,
            };
            crate::code_block::view::block(
                s,
                format!("{}:{view}", target.key("file-source-frame")),
                crate::code_block::view::Surface::File {
                    source_key: Some(target.key("file-source-code")),
                },
                0,
                language,
                body,
                true,
                &context,
                p,
            )
        },
        Shell::archived_report_action,
    )?;
    let header = row()
        .h(theme::TOPBAR_H)
        .px(8.0)
        .center_y()
        .child(
            row()
                .key(target.key("archived-report-file"))
                .role("heading")
                .level(2)
                .label(format!("File: {filename}"))
                .description(format!("Read-only report for {context}."))
                .min_w(0.0)
                .h(24.0)
                .px(6.0)
                .gap(4.0)
                .center_y()
                .radius(6.0)
                .fill(p.accent)
                .child(icon(&theme::FILE_TEXT, 12.0).color(p.fg).a11y_hidden())
                .child(
                    text(filename)
                        .font(XS)
                        .color(p.fg)
                        .min_w(0.0)
                        .truncate()
                        .a11y_hidden(),
                ),
        )
        .child(
            row()
                .key(target.key("archived-report-file-close"))
                .role("button")
                .label("Close File")
                .description(format!(
                    "Closes this report and leaves the archived chat for {context} open."
                ))
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .hover_fill(p.accent)
                .size(24.0, 24.0)
                .center()
                .radius(6.0)
                .child(icon(&theme::X, 12.0).color(p.muted).a11y_hidden())
                .on_press(Shell::close_archived_report),
        );
    let panel = col()
        .key(target.key("archived-report-panel"))
        .label("Workspace panel: File")
        .w(width)
        .h_full()
        .shrink_by(0.0)
        .border_layout()
        .fill(p.bg)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border)
        .child(header)
        .child(content);
    Some(if sheet {
        panel
            .role("dialog")
            .pin(None, Some(0.0), Some(0.0), Some(0.0))
            .box_shadow(Shadow {
                x: 0.0,
                y: 10.0,
                blur: 15.0,
                spread: -3.0,
                color: rune::Color::BLACK.alpha(0.05),
                inset: false,
            })
            .modal_tx(true, Shell::close_archived_report)
    } else {
        panel
            .role("complementary")
            .on_escape(Shell::close_archived_report)
    })
}

fn report_markdown(
    s: &Shell,
    body: &str,
    target: &Target,
    context: &str,
    view: u64,
    p: &Palette,
) -> El {
    let identity = format!("archived-report:{view}");
    let prose = |text_body: &str| {
        text(text_body)
            .font(theme::MESSAGE)
            .color(p.fg)
            .wrap()
            .selectable(true)
    };
    crate::transcript_markdown::view::render::<Shell>(
        body,
        target,
        Some(&identity),
        context,
        p,
        |ordinal, source| match crate::code_block::parts(source).as_slice() {
            [
                crate::code_block::Part::Code {
                    language,
                    code,
                    settled,
                },
            ] => crate::code_block::view::block(
                s,
                format!("{}:{view}:{ordinal}", target.key("file-code-block")),
                crate::code_block::view::Surface::File { source_key: None },
                ordinal,
                language,
                code,
                *settled,
                context,
                p,
            ),
            _ => prose(source),
        },
    )
    .unwrap_or_else(|| prose(body))
}
