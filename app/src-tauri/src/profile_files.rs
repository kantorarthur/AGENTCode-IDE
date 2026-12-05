//! Editing language profiles from the IDE. "Edit" opens the user's copy of a profile
//! (<app data>/profiles/<id>.json); when there is none yet, the built-in text is the starting
//! point and saving creates the copy, which then replaces the built-in profile. "Reset" deletes
//! the copy. A profile that does not load is never saved, so a typo cannot take a language away.

use crate::core_bridge::CoreBridge;
use serde::Serialize;
use serde_json::json;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProfileFile {
    pub id: String,
    pub path: String,
    pub content: String,
    /// True when the user's copy exists (it replaces the built-in profile).
    pub custom: bool,
    /// True when a built-in profile has this id (Reset goes back to it).
    pub builtin: bool,
}

fn validate_id(id: &str) -> Result<(), String> {
    let valid = !id.is_empty() && id.len() <= 40 && id.chars().all(|character| character.is_ascii_lowercase() || character.is_ascii_digit() || matches!(character, '-' | '_'));
    if valid {
        Ok(())
    } else {
        Err(format!("'{id}' is not a profile id"))
    }
}

fn user_file(profiles_directory: &Path, id: &str) -> PathBuf {
    profiles_directory.join(format!("{id}.json"))
}

async fn builtin_text(core: &CoreBridge, id: &str) -> Option<String> {
    let answer = core.call("profiles.builtin", json!({ "id": id })).await.ok()?;
    answer["text"].as_str().map(str::to_string)
}

pub async fn open(core: &CoreBridge, profiles_directory: &Path, id: &str) -> Result<ProfileFile, String> {
    validate_id(id)?;
    let path = user_file(profiles_directory, id);
    let builtin = builtin_text(core, id).await;
    let (content, custom) = match std::fs::read_to_string(&path) {
        Ok(content) => (content, true),
        Err(_) => (builtin.clone().ok_or_else(|| format!("There is no profile with the id {id}"))?, false),
    };
    Ok(ProfileFile { id: id.to_string(), path: path.to_string_lossy().into_owned(), content, custom, builtin: builtin.is_some() })
}

pub async fn save(core: &CoreBridge, profiles_directory: &Path, id: &str, content: &str) -> Result<(), String> {
    validate_id(id)?;
    let name = format!("{id}.json");
    let check = core.call("profiles.check", json!({ "text": content, "name": name })).await?;
    let error = check["error"].as_str().unwrap_or("");
    if !error.is_empty() {
        return Err(format!("Not saved: {error}"));
    }
    let value: serde_json::Value = serde_json::from_str(content).map_err(|error| error.to_string())?;
    if value["id"].as_str() != Some(id) {
        return Err(format!("Not saved: the \"id\" in this file must stay \"{id}\""));
    }
    std::fs::create_dir_all(profiles_directory).map_err(|error| error.to_string())?;
    let path = user_file(profiles_directory, id);
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, content).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &path).map_err(|error| error.to_string())
}

/// Deletes the user's copy, so the built-in profile is used again.
pub fn reset(profiles_directory: &Path, id: &str) -> Result<(), String> {
    validate_id(id)?;
    match std::fs::remove_file(user_file(profiles_directory, id)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[tokio::test]
    async fn edit_save_and_reset_a_profile() {
        let Some(core_path) = crate::core_bridge::locate_core() else { return };
        let core = Arc::new(CoreBridge::spawn(core_path).await.unwrap());
        let directory = std::env::temp_dir().join(format!("agentic_profiles_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);

        let opened = open(&core, &directory, "cpp").await.unwrap();
        assert!(!opened.custom && opened.builtin && opened.content.contains("clangd"));

        // A broken or renamed profile is refused and nothing is written.
        assert!(save(&core, &directory, "cpp", "{ broken").await.unwrap_err().contains("invalid JSON"));
        let renamed = opened.content.replacen("\"id\": \"cpp\"", "\"id\": \"cxx\"", 1);
        assert!(save(&core, &directory, "cpp", &renamed).await.unwrap_err().contains("must stay"));
        assert!(!user_file(&directory, "cpp").exists());

        let changed = opened.content.replacen("--clang-tidy=false", "--clang-tidy=true", 1);
        save(&core, &directory, "cpp", &changed).await.unwrap();
        let reopened = open(&core, &directory, "cpp").await.unwrap();
        assert!(reopened.custom && reopened.content.contains("--clang-tidy=true"));
        let detection = core.call("profiles.list", json!({ "profiles_dir": directory })).await.unwrap();
        assert_eq!(detection["errors"].as_array().unwrap().len(), 0);

        reset(&directory, "cpp").unwrap();
        assert!(!open(&core, &directory, "cpp").await.unwrap().custom);
        assert!(open(&core, &directory, "../x").await.is_err());
        let _ = std::fs::remove_dir_all(directory);
    }
}
