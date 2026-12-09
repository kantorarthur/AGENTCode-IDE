//! Reading and saving project files for the editor. Every path is relative to the project
//! root and must stay inside it, so a crafted path cannot read or overwrite other files.

use serde::Serialize;
use tokio::io::AsyncReadExt;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_EDITABLE_BYTES: u64 = 5 << 20;
/// Bytes checked for a NUL byte, the usual sign of a binary file.
const BINARY_PROBE_BYTES: usize = 8 << 10;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFile {
    pub path: String,
    pub content: String,
    pub modified_ms: u64,
    /// Binary, not UTF-8, or cut at 5 MB: shown as best as possible, but saving it would damage the file.
    pub read_only: bool,
    /// Why the file is read-only, for the editor header.
    pub note: Option<String>,
}

/// Resolves a project-relative path, rejecting absolute paths, `..` and symlinks that leave the project.
fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative_path = Path::new(relative);
    let only_normal_parts = relative_path.components().all(|component| matches!(component, Component::Normal(_)));
    if relative.is_empty() || !only_normal_parts {
        return Err(format!("Not a path inside the project: {relative}"));
    }

    let root = root.canonicalize().map_err(|error| format!("Cannot open the project folder: {error}"))?;
    let target = root.join(relative_path);
    let parent = target.parent().ok_or("Invalid path")?;
    let real_parent = parent.canonicalize().map_err(|error| format!("Cannot open {relative}: {error}"))?;
    let escapes = !real_parent.starts_with(&root) || target.canonicalize().is_ok_and(|real| !real.starts_with(&root));
    if escapes {
        return Err(format!("Not a path inside the project: {relative}"));
    }
    Ok(target)
}

async fn modified_ms(path: &Path) -> Result<u64, String> {
    let metadata = tokio::fs::metadata(path).await.map_err(|error| error.to_string())?;
    let modified = metadata.modified().map_err(|error| error.to_string())?;
    Ok(modified.duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_millis() as u64).unwrap_or(0))
}

pub async fn read(root: &Path, relative: &str) -> Result<OpenedFile, String> {
    let path = resolve(root, relative)?;
    let metadata = tokio::fs::metadata(&path).await.map_err(|error| format!("Cannot open {relative}: {error}"))?;
    let too_large = metadata.len() > MAX_EDITABLE_BYTES;

    let mut bytes = Vec::new();
    let file = tokio::fs::File::open(&path).await.map_err(|error| format!("Cannot open {relative}: {error}"))?;
    file.take(MAX_EDITABLE_BYTES)
        .read_to_end(&mut bytes)
        .await
        .map_err(|error| format!("Cannot open {relative}: {error}"))?;

    let binary = bytes[..bytes.len().min(BINARY_PROBE_BYTES)].contains(&0);
    let (content, valid_text) = match String::from_utf8(bytes) {
        Ok(text) => (text, true),
        Err(error) => (String::from_utf8_lossy(error.as_bytes()).into_owned(), false),
    };
    let note = if binary {
        Some("Binary file, shown as text. Read-only.".to_string())
    } else if !valid_text {
        Some("Not UTF-8 text; unreadable characters are replaced. Read-only.".to_string())
    } else if too_large {
        Some("Larger than 5 MB; only the first 5 MB are shown. Read-only.".to_string())
    } else {
        None
    };
    Ok(OpenedFile {
        path: relative.to_string(),
        content,
        modified_ms: modified_ms(&path).await?,
        read_only: note.is_some(),
        note,
    })
}

/// Saves the file. When expected_modified_ms is given and the file changed on disk since then
/// (another editor, an accepted agent diff), nothing is written and the error starts with "conflict:".
pub async fn write(root: &Path, relative: &str, content: &str, expected_modified_ms: Option<u64>) -> Result<u64, String> {
    let path = resolve(root, relative)?;
    if let Some(expected) = expected_modified_ms {
        if path.exists() && modified_ms(&path).await? != expected {
            return Err(format!("conflict: {relative} changed on disk since you opened it"));
        }
    }

    // A link stays a link: the file it points to is saved (resolve checked that it is in the project).
    let path = path.canonicalize().unwrap_or(path);
    // Temporary file + rename: a crash never leaves a half-written source file.
    let temporary = path.with_extension(format!("{}.agentic-save", path.extension().and_then(|extension| extension.to_str()).unwrap_or("tmp")));
    tokio::fs::write(&temporary, content.as_bytes()).await.map_err(|error| format!("Cannot save {relative}: {error}"))?;
    // A script stays executable.
    #[cfg(unix)]
    if let Ok(metadata) = tokio::fs::metadata(&path).await {
        let _ = tokio::fs::set_permissions(&temporary, metadata.permissions()).await;
    }
    if let Err(error) = tokio::fs::rename(&temporary, &path).await {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(format!("Cannot save {relative}: {error}"));
    }
    modified_ms(&path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn project(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("agentic_ide_files_{name}_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::create_dir_all(root.join("src")).await.unwrap();
        tokio::fs::write(root.join("src/main.cpp"), "int main()\n{\n}\n").await.unwrap();
        root
    }

    #[tokio::test]
    async fn reads_and_saves_inside_the_project() {
        let root = project("rw").await;
        let opened = read(&root, "src/main.cpp").await.unwrap();
        assert!(opened.content.starts_with("int main"));

        let saved = write(&root, "src/main.cpp", "int main()\n{\n    return 0;\n}\n", Some(opened.modified_ms)).await.unwrap();
        assert!(saved >= opened.modified_ms);
        assert!(read(&root, "src/main.cpp").await.unwrap().content.contains("return 0"));
        assert!(!root.join("src/main.cpp.agentic-save").exists());
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn saving_keeps_the_mode_and_the_link() {
        use std::os::unix::fs::PermissionsExt;
        let root = project("mode").await;
        std::fs::write(root.join("run.sh"), "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(root.join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("run.sh", root.join("link.sh")).unwrap();

        write(&root, "run.sh", "#!/bin/sh\necho 1\n", None).await.unwrap();
        assert_eq!(std::fs::metadata(root.join("run.sh")).unwrap().permissions().mode() & 0o777, 0o755);
        write(&root, "link.sh", "#!/bin/sh\necho 2\n", None).await.unwrap();
        assert!(std::fs::symlink_metadata(root.join("link.sh")).unwrap().is_symlink());
        assert_eq!(std::fs::read_to_string(root.join("run.sh")).unwrap(), "#!/bin/sh\necho 2\n");
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn binary_and_large_files_open_read_only() {
        let root = project("binary").await;
        tokio::fs::write(root.join("logo.png"), [0x89u8, b'P', b'N', b'G', 0, 0, 0xff, 0xfe]).await.unwrap();
        tokio::fs::write(root.join("latin1.txt"), [b'c', b'a', 0xe9, b'\n']).await.unwrap();
        tokio::fs::write(root.join("big.log"), vec![b'x'; (MAX_EDITABLE_BYTES + 10) as usize]).await.unwrap();

        let image = read(&root, "logo.png").await.unwrap();
        assert!(image.read_only);
        assert!(image.note.unwrap().starts_with("Binary"));
        let latin = read(&root, "latin1.txt").await.unwrap();
        assert!(latin.read_only);
        assert_eq!(latin.content, "ca\u{fffd}\n");
        let big = read(&root, "big.log").await.unwrap();
        assert!(big.read_only);
        assert_eq!(big.content.len() as u64, MAX_EDITABLE_BYTES);
        let source = read(&root, "src/main.cpp").await.unwrap();
        assert!(!source.read_only);
        assert!(source.note.is_none());
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn rejects_paths_outside_the_project() {
        let root = project("escape").await;
        for bad in ["../secret.txt", "/etc/passwd", "src/../../x", ""] {
            assert!(read(&root, bad).await.is_err(), "{bad} should be rejected");
            assert!(write(&root, bad, "x", None).await.is_err(), "{bad} should be rejected");
        }
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn refuses_to_overwrite_a_file_changed_on_disk() {
        let root = project("conflict").await;
        let opened = read(&root, "src/main.cpp").await.unwrap();
        let error = write(&root, "src/main.cpp", "mine", Some(opened.modified_ms + 1)).await.unwrap_err();
        assert!(error.starts_with("conflict:"));
        assert!(read(&root, "src/main.cpp").await.unwrap().content.starts_with("int main"));
        let _ = tokio::fs::remove_dir_all(&root).await;
    }
}
