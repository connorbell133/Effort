//! The merged private Run owner contract. Only the local Unix owner is eligible.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub const RUN: &str = "window.run";
pub const LOOKUP: &str = "window.run.lookup";

/// Match Node's os.hostname() once when the local transport is created. The fixed
/// system executable reads the machine identity and receives no code or user input.
pub(super) fn local_owner() -> Option<String> {
    let output = std::process::Command::new("/bin/hostname").output().ok()?;
    let hostname = std::str::from_utf8(&output.stdout)
        .ok()?
        .strip_suffix('\n')?;
    (output.status.success() && !hostname.is_empty() && !hostname.contains(['\n', '\0']))
        .then(|| hostname.to_owned())
}

pub(crate) fn params(effort: &str, block: &str, command: &str, require_cwd: bool) -> Value {
    json!({"effort": effort, "block": block, "command": command, "requireCwd": require_cwd})
}

pub(crate) fn valid(params: &Value) -> bool {
    let effort = params["effort"].as_str().unwrap_or_default();
    let command = params["command"].as_str().unwrap_or_default();
    !effort.is_empty()
        && !effort.starts_with('-')
        && !effort.starts_with("block:")
        && !effort.contains(['/', '\\', '\0'])
        && effort.encode_utf16().nth(8192).is_none()
        && resource(&params["block"], "block:", 64).is_some()
        && !command.is_empty()
        && !command.contains('\0')
        && command.encode_utf16().nth(32_768).is_none()
}

/// Match operationFingerprint on the exact wire input, including its assigned request ID.
pub(super) fn fingerprint(params: &Value, id: &str) -> String {
    // The keys are already in the owner's canonical order.
    let canonical = json!({
        "block": params["block"],
        "command": params["command"],
        "effort": params["effort"],
        "requestId": id,
        "requireCwd": params["requireCwd"],
    });
    format!("{:x}", Sha256::digest(canonical.to_string().as_bytes()))
}

pub(super) fn valid_fingerprint(value: &Value) -> bool {
    value.as_str().is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// Resources from a correlated, successful Run result. No display name is a resource ID.
pub fn output_block(result: &Value) -> Option<&str> {
    if result["status"] != "done" || result.as_object()?.len() != 2 {
        return None;
    }
    let value = result["value"].as_object()?;
    resource(value.get("session")?, "session:", 128)?;
    let block = resource(value.get("block")?, "block:", 64)?;
    if let Some(window) = value.get("window") {
        resource(window, "window:", 64)?;
    }
    (value.len() == 2 + usize::from(value.contains_key("window"))).then_some(block)
}

fn resource<'a>(value: &'a Value, prefix: &str, max: usize) -> Option<&'a str> {
    let id = value.as_str()?;
    let tail = id.strip_prefix(prefix)?;
    (!tail.is_empty()
        && tail.len() <= max
        && tail
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
    .then_some(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprint_matches_node_for_exact_unicode_and_explicit_cwd_policy() {
        let text = "line café 雪 🫖 \"quote\"\\back\t/\n\u{1}\u{2028}end";
        let input = params("fixture", "block:sample-a", text, false);
        assert!(valid(&input));
        assert_eq!(
            fingerprint(&input, "unicode"),
            "6d0f8e431e1e7096bffbfe664dfe2598ef84dc2eeea5ded31c1aec6a5c4a65dc"
        );
        assert_ne!(
            fingerprint(&input, "unicode"),
            fingerprint(&params("fixture", "block:sample-a", text, true), "unicode")
        );
    }
}
