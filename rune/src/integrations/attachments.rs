//! Files attached to a draft, as the desktop's `saveUpload` (`apps/desktop/src/main/uploads.ts`)
//! and the renderer's `shared/attachments.ts` handle them. A picked file is copied, when the draft
//! is sent, into `<rex-effort state>/<effort>/uploads/<block>/`, and the message carries each copy's
//! path after its text. The copy is made at send, so a file removed after it was picked refuses
//! that send and leaves the draft and the attachments in place.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

/// `MAX_UPLOAD_BYTES`: the largest file one upload takes.
pub const MAX_UPLOAD_BYTES: u64 = 25 * 1024 * 1024;

/// One file attached to a draft: where it was picked, and its copy once a send made one, so a
/// retried send reuses it (`uploadOnce`).
#[derive(Clone, Debug, PartialEq)]
pub struct Attachment {
    /// Unique within its draft, and kept when another file leaves, so each row keeps its key.
    pub id: u64,
    pub source: PathBuf,
    pub size: u64,
    pub saved: Option<PathBuf>,
    /// A pasted image has no file: its PNG is held here until a send writes it.
    pub pasted: Option<Arc<[u8]>>,
}

fn too_large(name: &str) -> String {
    format!(
        "Files over {} cannot be attached: {name}.",
        format_size(MAX_UPLOAD_BYTES)
    )
}

impl Attachment {
    /// A picked file, or why it cannot be attached (`attach`: too large, or not a file).
    pub fn pick(id: u64, source: PathBuf) -> Result<Self, String> {
        let name = file_name(&source);
        let meta = fs::metadata(&source).map_err(|e| format!("{name}: {}.", e.kind()))?;
        if !meta.is_file() {
            return Err(format!("{name} is not a file."));
        }
        if meta.len() > MAX_UPLOAD_BYTES {
            return Err(too_large(&name));
        }
        Ok(Self {
            id,
            source,
            size: meta.len(),
            saved: None,
            pasted: None,
        })
    }

    /// An image pasted into the draft, named as Chromium names one, or why it is refused.
    pub fn paste(id: u64, name: String, png: Arc<[u8]>) -> Result<Self, String> {
        if png.len() as u64 > MAX_UPLOAD_BYTES {
            return Err(too_large(&name));
        }
        Ok(Self {
            id,
            source: name.into(),
            size: png.len() as u64,
            saved: None,
            pasted: Some(png),
        })
    }

    pub fn name(&self) -> String {
        file_name(&self.source)
    }
}

fn file_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |n| n.to_string_lossy().into_owned(),
    )
}

/// rex-effort's state folder (`STATE_DIR`): `REX_EFFORT_STATE`, else `~/.local/state/rex-effort`.
pub fn state_root() -> PathBuf {
    // Tests never write into the person's own state.
    #[cfg(test)]
    {
        std::env::temp_dir().join(format!("rune-uploads-{}", std::process::id()))
    }
    #[cfg(not(test))]
    {
        let home = std::env::var_os("HOME").unwrap_or_default();
        match std::env::var("REX_EFFORT_STATE") {
            Ok(dir) if dir == "~" => home.into(),
            Ok(dir) if dir.starts_with("~/") => Path::new(&home).join(&dir[2..]),
            Ok(dir) if !dir.is_empty() => dir.into(),
            _ => Path::new(&home).join(".local/state/rex-effort"),
        }
    }
}

/// `safeName`: one path segment, no separators or dotfiles, at most 100 characters.
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let (mut s, mut run) = (String::new(), false);
    for c in base.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
            s.push(c);
            run = false;
        } else if !run {
            s.push('-');
            run = true;
        }
    }
    let s = s.trim_start_matches(['.', '-']).trim_end_matches('-');
    if s.len() <= 100 {
        return if s.is_empty() {
            "file".into()
        } else {
            s.into()
        };
    }
    let ext = s.rfind('.').filter(|&dot| dot > 0 && s.len() - dot <= 10);
    let ext = ext.map_or("", |dot| &s[dot..]);
    format!("{}{ext}", &s[..100 - ext.len()])
}

/// `uploadDir`: `block:00000004-…` uploads to `<root>/<effort>/uploads/00000004`.
pub fn upload_dir(root: &Path, effort: &str, block: &str) -> PathBuf {
    let short: String = block
        .strip_prefix("block:")
        .unwrap_or(block)
        .chars()
        .take(8)
        .collect();
    root.join(safe_name(effort))
        .join("uploads")
        .join(safe_name(&short))
}

/// `saveUpload`: copies `a` into the block's uploads under a stamp, never over an
/// existing file, and answers the copy's path. Its own copy is kept on `a` for a retried send.
pub fn save(
    root: &Path,
    effort: &str,
    block: &str,
    a: &mut Attachment,
    stamp: &str,
) -> Result<PathBuf, String> {
    if let Some(saved) = &a.saved {
        return Ok(saved.clone());
    }
    let name = a.name();
    // The kind, not the OS error text: "permission denied", never "(os error 13)".
    let unavailable = |e: io::Error| match e.kind() {
        io::ErrorKind::NotFound => format!("{name} is no longer available."),
        kind => format!("{name} cannot be read ({kind})."),
    };
    let bytes = match &a.pasted {
        Some(png) => png.to_vec(),
        None => fs::read(&a.source).map_err(unavailable)?,
    };
    if bytes.len() as u64 > MAX_UPLOAD_BYTES {
        return Err(format!("{name}: larger than {} MB", MAX_UPLOAD_BYTES >> 20));
    }
    let dir = upload_dir(root, effort, block);
    let failed = |e: io::Error| format!("{name} could not be saved for sending ({}).", e.kind());
    fs::create_dir_all(&dir).map_err(failed)?;
    let file = safe_name(&name);
    for n in 1.. {
        let path = dir.join(if n == 1 {
            format!("{stamp}-{file}")
        } else {
            format!("{stamp}-{n}-{file}")
        });
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut out) => {
                out.write_all(&bytes).map_err(failed)?;
                a.saved = Some(path.clone());
                return Ok(path);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(failed(e)),
        }
    }
    unreachable!("the loop returns")
}

/// The stamp that orders a block's uploads: seconds since 1970. The desktop writes local
/// `YYYYMMDD-HHMMSS`; both are only ever read back as part of the path.
pub fn stamp(now: SystemTime) -> String {
    now.duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
        .to_string()
}

/// The message a send carries: `text`, then the copy of each attachment (`uploadOnce`: copied
/// once, so a retried send reuses them). The first file that cannot be copied refuses it.
pub fn message(
    list: &mut [Attachment],
    effort: &str,
    block: &str,
    text: &str,
) -> Result<String, String> {
    // shortcut: copies on the UI thread, at most 25 MB a file; move to a task if sends stutter.
    let (root, stamp) = (state_root(), stamp(SystemTime::now()));
    let paths = list
        .iter_mut()
        .map(|a| save(&root, effort, block, a, &stamp))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(compose_message(text, &paths))
}

/// `composeMessage`: the text, then each uploaded path on its own line.
pub fn compose_message(text: &str, paths: &[PathBuf]) -> String {
    std::iter::once(text.trim().to_owned())
        .chain(paths.iter().map(|p| p.display().to_string()))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// `pasteAttaches`: a paste attaches its files when it has no text, or text that only names them
/// (a Finder copy). Some sources write the paths themselves as that text.
pub fn paste_attaches(files: &[PathBuf], text: &str) -> bool {
    !files.is_empty()
        && text.lines().filter(|line| !line.is_empty()).all(|line| {
            files
                .iter()
                .any(|f| f.as_os_str() == line || file_name(f) == line)
        })
}

/// `formatSize`: KB rounded up, MB with one decimal.
pub fn format_size(bytes: u64) -> String {
    if bytes == 0 {
        return "0 bytes".into();
    }
    let kb = bytes.div_ceil(1024).max(1);
    if kb < 1024 {
        format!("{kb} KB")
    } else {
        format!("{:.1} MB", bytes as f64 / 1024.0 / 1024.0)
    }
}
