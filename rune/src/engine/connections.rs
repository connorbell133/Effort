//! Sanitized inventory read from the private local owner. Relays resolve the selected
//! generation themselves; this client has no access to the stored credential.

use std::collections::BTreeMap;

use serde_json::Value;

pub mod editing;
pub mod setup;

pub const READ: &str = "hosts.connections.read";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Inventory {
    Disabled,
    /// The owner refused the read, or its public shape did not match the contract.
    Unavailable,
    Ready(Snapshot),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub owner_id: String,
    pub rows: BTreeMap<String, Row>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Row {
    pub url: Option<String>,
    pub revision: u64,
    pub password_present: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Selector {
    pub owner_id: String,
    pub revision: u64,
}

pub fn revision(value: &Value) -> Option<u64> {
    value.as_u64().filter(|n| *n <= 9_007_199_254_740_991)
}

pub(crate) fn valid_name(name: &str) -> bool {
    let alnum = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    name != "local"
        && name.len() <= 32
        && name.bytes().next().is_some_and(alnum)
        && name.bytes().all(|b| alnum(b) || b == b'-')
}

fn valid_owner_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, b)| match index {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}

/// Match the gateway's WHATWG address rules and the owner's bound on canonical origins.
pub fn normalize_origin(input: &str) -> Option<String> {
    let url = url::Url::parse(
        input.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')),
    )
    .ok()?;
    if !url.username().is_empty()
        || url.password().is_some_and(|value| !value.is_empty())
        || url.query().is_some_and(|value| !value.is_empty())
        || url.fragment().is_some_and(|value| !value.is_empty())
        || url.path() != "/"
    {
        return None;
    }
    match url.scheme() {
        "https" => {}
        "http"
            if url.host_str().is_some_and(|name| {
                matches!(name, "localhost" | "127.0.0.1" | "[::1]") || name.ends_with(".ts.net")
            }) => {}
        _ => return None,
    }
    let origin = url.origin().ascii_serialization();
    (origin.len() <= 2048).then_some(origin)
}

impl Inventory {
    pub(crate) fn parse(value: &Value) -> Option<Self> {
        match (value["status"].as_str()?, value.as_object()?.len()) {
            ("disabled", 1) => Some(Self::Disabled),
            ("ready", 3) => Snapshot::parse(value).map(Self::Ready),
            _ => None,
        }
    }
}

impl Snapshot {
    fn parse(value: &Value) -> Option<Self> {
        let owner_id = value["ownerId"].as_str()?.to_owned();
        if !valid_owner_id(&owner_id) {
            return None;
        }
        let mut rows = BTreeMap::new();
        for row in value["rows"].as_array()? {
            let name = row["name"].as_str()?;
            if row.as_object()?.len() != 4 || !valid_name(name) {
                return None;
            }
            let url = match row.get("url")? {
                Value::Null => None,
                Value::String(url) if normalize_origin(url).as_ref() == Some(url) => {
                    Some(url.clone())
                }
                _ => return None,
            };
            let password_present = row["passwordPresent"].as_bool()?;
            if url.is_none() && password_present {
                return None;
            }
            let row = Row {
                url,
                revision: revision(&row["revision"])?,
                password_present,
            };
            if rows.insert(name.to_owned(), row).is_some() {
                return None;
            }
        }
        Some(Self { owner_id, rows })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_origins_match_the_form_and_owner_rules() {
        for (raw, origin) in [
            (
                "  HTTPS://STUDIO.TS.NET:443/  ",
                Some("https://studio.ts.net"),
            ),
            ("HTTP://127.1:80/?#", Some("http://127.0.0.1")),
            ("http://[0:0::1]:8445/", Some("http://[::1]:8445")),
            (
                "http://studio.ts.net:8080",
                Some("http://studio.ts.net:8080"),
            ),
            ("https://büro.test", Some("https://xn--bro-hoa.test")),
            ("https://studio.test/./", Some("https://studio.test")),
            ("http://127.0.0.2", None),
            ("http://studio.ts.net.example", None),
            ("https://studio.ts.net/api", None),
            ("https://studio.ts.net/?key=synthetic", None),
            ("https://studio.ts.net/#fixture", None),
            ("https://fixture:secret@studio.ts.net", None),
            ("ftp://studio.ts.net", None),
        ] {
            assert_eq!(normalize_origin(raw).as_deref(), origin, "{raw}");
        }
    }
}
