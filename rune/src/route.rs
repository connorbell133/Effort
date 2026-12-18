//! Effort's links, `/$host/$effort[/$block]`, read as the renderer reads them
//! (`packages/ui/src/lib/linkNotFound.logic.ts`, `shared/hostIds.ts`).
//!
//! A link opens only what it names on the host it names. Each ID's `@host` suffix, when it names
//! a configured connection, says whose it is, as the gateway routes it; a link whose host segment
//! disagrees with its IDs opens nothing on either host (EFT-317). Segments are percent-decoded
//! whole, so dotted names (`v1.2`) and `:`, `@` or `/` inside an ID stay part of it (EFT-315).

use crate::Shell;
use crate::model::{HostState, LinkError, Selection, Target};

/// `HOST_NAME`: a connection's name. `local` is this Mac and never a connection.
fn connection_name(name: &str) -> bool {
    let mut chars = name.chars();
    name != "local"
        && name.len() <= 32
        && chars
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// `idHost`: the connection after an ID's last `@` when one by that name is configured, else
/// this Mac (a plain Rex session may be named `release@qa` with no connection `qa`).
fn id_host<'a>(id: &str, hosts: &'a [(String, HostState)]) -> &'a str {
    let suffix = id.rfind('@').filter(|at| *at >= 1).map(|at| &id[at + 1..]);
    suffix
        .filter(|s| connection_name(s))
        .and_then(|s| hosts.iter().find(|(h, _)| h == s))
        .map_or("local", |(h, _)| h.as_str())
}

/// `decodeURIComponent`, which refuses a stray `%` or bytes that are not UTF-8.
fn decode(segment: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(segment.len());
    let mut rest = segment.as_bytes();
    while let Some((&b, tail)) = rest.split_first() {
        if b == b'%' {
            let hex = std::str::from_utf8(tail.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(hex, 16).ok()?);
            rest = &tail[2..];
        } else {
            bytes.push(b);
            rest = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

/// `encodeURIComponent`.
#[cfg(test)]
fn encode(id: &str) -> String {
    let mut out = String::new();
    for b in id.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' => {
                out.push(b as char)
            }
            b'\'' | b'(' | b')' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The link the renderer opens `target` at: a connection's IDs carry its `@host`, as the gateway
/// qualifies them. Only the tests build links so far; notification routes (EFT-366) will.
#[cfg(test)]
pub fn link(target: &Target) -> String {
    let qualify = |id: &str| {
        if target.host == "local" {
            encode(id)
        } else {
            encode(&format!("{id}@{}", target.host))
        }
    };
    let mut path = format!("/{}/{}", encode(&target.host), qualify(&target.session));
    if let Some(worker) = &target.worker {
        path.push('/');
        path.push_str(&qualify(worker));
    }
    path
}

/// What a link names, checked against the configured hosts before anything is read. `Err` holds
/// what the window shows instead: the link as it named it, and why nothing was opened. A target
/// that comes back `Ok` is still resolved against the board by [`crate::model::Navigator::open`].
pub fn parse(path: &str, hosts: &[(String, HostState)]) -> Result<Target, (Target, LinkError)> {
    let raw: Vec<&str> = path.strip_prefix('/').unwrap_or(path).split('/').collect();
    let unreadable = || {
        let target = Target {
            host: raw.first().copied().unwrap_or_default().to_owned(),
            session: raw.get(1..).map(|r| r.join("/")).unwrap_or_default(),
            worker: None,
        };
        (target, LinkError::PageNotFound)
    };
    if !(2..=3).contains(&raw.len()) || raw.iter().any(|s| s.is_empty()) {
        return Err(unreadable());
    }
    let Some(parts) = raw.iter().map(|s| decode(s)).collect::<Option<Vec<_>>>() else {
        return Err(unreadable());
    };
    let host = parts[0].as_str();
    let mut target = Target {
        host: host.to_owned(),
        session: parts[1].clone(),
        worker: parts.get(2).cloned(),
    };
    // `HostLink`: a segment no connection can have, or one this window has no connection to.
    if host != "local" && !(connection_name(host) && hosts.iter().any(|(h, _)| h == host)) {
        return Err((target, LinkError::HostNotFound));
    }
    let ids = std::iter::once(&target.session).chain(&target.worker);
    if ids.clone().any(|id| id_host(id, hosts) != host) {
        return Err((target, LinkError::HostMismatch));
    }
    if host != "local" {
        let suffix = format!("@{host}");
        for id in std::iter::once(&mut target.session).chain(&mut target.worker) {
            id.truncate(id.len() - suffix.len());
        }
    }
    Ok(target)
}

impl Shell {
    /// Opens a link as a navigation of its own (Back returns from it). A link the route refuses
    /// selects nothing and reads nothing on any host: the engine's selection is left as it was,
    /// and no view shows it.
    pub fn follow(&mut self, path: &str, tx: &mut rune::Tx) {
        match selection(path, &self.nav.hosts) {
            Selection::Open(target) => self.open(target, tx),
            page @ (Selection::Project(..) | Selection::NewEffort(_) | Selection::AddProject) => {
                self.open_provision_page(page, tx);
            }
            page => {
                self.remember(tx);
                self.go(page, tx);
            }
        }
    }

    /// `EFFORT_RUNE_LINK`: the link a launch names, as a URL names a browser tab's first page.
    /// Followed once, with nothing before it to go back to.
    pub fn follow_launch_link(&mut self, tx: &mut rune::Tx) -> bool {
        static ONCE: std::sync::Once = std::sync::Once::new();
        let mut link = None;
        ONCE.call_once(|| link = std::env::var("EFFORT_RUNE_LINK").ok());
        let Some(link) = link else {
            return false;
        };
        self.go(selection(&link, &self.nav.hosts), tx);
        true
    }
}

fn selection(link: &str, hosts: &[(String, HostState)]) -> Selection {
    use crate::model::ProjectRef;
    let (path, query) = link.split_once('?').unwrap_or((link, ""));
    let query = |name| {
        query.split('&').find_map(|field| {
            let (key, value) = field.split_once('=')?;
            (key == name)
                .then(|| decode(&value.replace('+', " ")))
                .flatten()
        })
    };
    if path == "/projects/add" {
        return Selection::AddProject;
    }
    if path == "/new" {
        let project = query("project").and_then(|key| {
            // The renderer serializes the picker key as a JSON string in the search params.
            let key = serde_json::from_str::<String>(&key).unwrap_or(key);
            ProjectRef::parse(&key)
        });
        return Selection::NewEffort(project);
    }
    if let Some(segment) = path.strip_prefix("/projects/") {
        let key = (!segment.contains('/')).then(|| decode(segment)).flatten();
        if let Some(project) = key.as_deref().and_then(ProjectRef::parse) {
            if hosts.iter().any(|(host, _)| *host == project.host) {
                return Selection::Project(project, query("lead").as_deref() == Some("true"));
            }
            return Selection::Unresolved(
                Target::session(&project.host, &project.key),
                LinkError::HostNotFound,
            );
        }
        return Selection::Unresolved(
            Target::session("projects", key.as_deref().unwrap_or(segment)),
            LinkError::PageNotFound,
        );
    }
    match parse(path, hosts) {
        Ok(target) => Selection::Open(target),
        Err((target, error)) => Selection::Unresolved(target, error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosts() -> Vec<(String, HostState)> {
        vec![
            ("local".into(), HostState::Available),
            ("studio".into(), HostState::Available),
            ("offline".into(), HostState::Unavailable),
        ]
    }

    fn refused(path: &str) -> LinkError {
        parse(path, &hosts()).expect_err(path).1
    }

    #[test]
    fn add_project_opens_a_page_without_naming_a_host_or_checkout() {
        assert_eq!(selection("/projects/add", &hosts()), Selection::AddProject);
    }

    #[test]
    fn opens_what_the_link_names_on_its_own_host() {
        let ok = |path: &str| parse(path, &hosts()).expect(path);
        assert_eq!(ok("/local/atlas"), Target::session("local", "atlas"));
        assert_eq!(ok("/local/v1.2"), Target::session("local", "v1.2"));
        assert_eq!(
            ok("/local/x.lock/a.b"),
            Target::worker("local", "x.lock", "a.b")
        );
        assert_eq!(
            ok("/local/Effort%20App/block%3Aab12"),
            Target::worker("local", "Effort App", "block:ab12")
        );
        assert_eq!(
            ok("/studio/atlas%40studio/b%40studio"),
            Target::worker("studio", "atlas", "b")
        );
        // A suffix that names no connection is part of a local name.
        assert_eq!(
            ok("/local/release@qa"),
            Target::session("local", "release@qa")
        );
        // Unavailable is the board's verdict, not the route's: the navigator says so.
        assert_eq!(
            ok("/offline/atlas@offline"),
            Target::session("offline", "atlas")
        );
    }

    #[test]
    fn an_unknown_host_never_falls_back_to_a_local_namesake() {
        assert_eq!(refused("/otherhost/atlas"), LinkError::HostNotFound);
        assert_eq!(
            refused("/otherhost/atlas@otherhost"),
            LinkError::HostNotFound
        );
        assert_eq!(refused("/LOCAL/atlas"), LinkError::HostNotFound);
        assert_eq!(refused("/Other%20Host/atlas"), LinkError::HostNotFound);
        let (target, _) = parse("/otherhost/atlas/a", &hosts()).unwrap_err();
        assert_eq!(target, Target::worker("otherhost", "atlas", "a"));
    }

    #[test]
    fn ids_of_another_host_open_nothing() {
        assert_eq!(refused("/studio/atlas"), LinkError::HostMismatch);
        assert_eq!(refused("/local/atlas@studio"), LinkError::HostMismatch);
        assert_eq!(refused("/studio/atlas@studio/a"), LinkError::HostMismatch);
        assert_eq!(refused("/local/atlas/a@studio"), LinkError::HostMismatch);
    }

    #[test]
    fn unreadable_links_are_no_page() {
        for path in [
            "/local/%E0%A4%A",
            "/local/%ZZ",
            "/local",
            "/",
            "/local//a",
            "/a/b/c/d",
        ] {
            assert_eq!(refused(path), LinkError::PageNotFound, "{path}");
        }
    }

    #[test]
    fn links_round_trip_with_separators_and_dots() {
        for target in [
            Target::worker("local", "v1.2", "block:ab/12"),
            Target::worker("studio", "a@b%c d", "block:x@y"),
            Target::session("studio", "main"),
        ] {
            assert_eq!(parse(&link(&target), &hosts()), Ok(target.clone()));
        }
        assert_eq!(
            link(&Target::worker("studio", "Effort App", "block:ab12")),
            "/studio/Effort%20App%40studio/block%3Aab12%40studio"
        );
    }
}
