//! compile_commands.json for clangd, written under .agentic_ide/lsp so the project is untouched.
//!
//! CMake projects: CMake's own CMAKE_EXPORT_COMPILE_COMMANDS does not work with the Visual Studio
//! generator, so the IDE configures a private build folder and reads include paths, defines and the
//! language standard of every source from the CMake File API, which every generator writes.
//! Other projects: every C/C++ file gets C++23 (or C17) with the usual include folders.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const MAXIMUM_FILES: usize = 5000;
const SKIPPED_FOLDERS: [&str; 9] = ["build", "out", "bin", "target", "node_modules", "dist", ".git", ".agentic_ide", "cmake-build-debug"];
const C_EXTENSIONS: [&str; 1] = ["c"];
const CXX_EXTENSIONS: [&str; 6] = ["cpp", "cc", "cxx", "c++", "cppm", "ixx"];

fn extension_of(path: &Path) -> String {
    path.extension().map(|extension| extension.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn sources(folder: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    let mut entries: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
    entries.sort();
    for path in entries {
        if found.len() >= MAXIMUM_FILES {
            return;
        }
        let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        if path.is_dir() {
            if !name.starts_with('.') && !SKIPPED_FOLDERS.contains(&name.as_str()) {
                sources(&path, found);
            }
        } else {
            let extension = extension_of(&path);
            if C_EXTENSIONS.contains(&extension.as_str()) || CXX_EXTENSIONS.contains(&extension.as_str()) {
                found.push(path);
            }
        }
    }
}

fn entry(directory: &Path, file: &Path, arguments: Vec<String>) -> Value {
    json!({
        "directory": directory.to_string_lossy(),
        "file": file.to_string_lossy(),
        "arguments": arguments,
    })
}

/// Without a build system: the file's folder, its include/ and the project's include/ and src/.
pub fn from_folders(root: &Path) -> Vec<Value> {
    let mut files = Vec::new();
    sources(root, &mut files);
    let shared: Vec<PathBuf> = [root.to_path_buf(), root.join("include"), root.join("src")].into_iter().filter(|folder| folder.is_dir()).collect();
    files
        .iter()
        .map(|file| {
            let is_c = C_EXTENSIONS.contains(&extension_of(file).as_str());
            let mut arguments = vec![if is_c { "clang" } else { "clang++" }.to_string(), if is_c { "-std=c17" } else { "-std=c++23" }.to_string(), "-Wall".into(), "-Wextra".into()];
            let mut includes: Vec<PathBuf> = Vec::new();
            if let Some(folder) = file.parent() {
                includes.push(folder.to_path_buf());
                includes.push(folder.join("include"));
            }
            includes.extend(shared.iter().cloned());
            let mut seen = Vec::new();
            for include in includes.into_iter().filter(|include| include.is_dir()) {
                if !seen.contains(&include) {
                    arguments.push(format!("-I{}", include.to_string_lossy()));
                    seen.push(include);
                }
            }
            arguments.push("-c".into());
            arguments.push(file.to_string_lossy().into_owned());
            entry(file.parent().unwrap_or(root), file, arguments)
        })
        .collect()
}

fn read_json(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
    serde_json::from_str(&text).map_err(|error| format!("Invalid CMake reply {}: {error}", path.display()))
}

/// Writes the File API query that makes the next configure describe every target.
pub fn request_codemodel(build_dir: &Path) -> Result<(), String> {
    let query = build_dir.join(".cmake/api/v1/query");
    std::fs::create_dir_all(&query).map_err(|error| error.to_string())?;
    std::fs::write(query.join("codemodel-v2"), "").map_err(|error| error.to_string())
}

/// From the CMake File API reply in build_dir: one entry per source of every target.
pub fn from_cmake_reply(build_dir: &Path) -> Result<Vec<Value>, String> {
    let reply = build_dir.join(".cmake/api/v1/reply");
    let mut indexes: Vec<PathBuf> = std::fs::read_dir(&reply)
        .map_err(|_| "CMake wrote no File API reply".to_string())?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with("index-") && name.ends_with(".json")))
        .collect();
    indexes.sort();
    let index = read_json(indexes.last().ok_or("CMake wrote no reply index")?)?;
    let codemodel_file = index["objects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|object| object["kind"] == "codemodel")
        .and_then(|object| object["jsonFile"].as_str())
        .ok_or("The CMake reply has no codemodel")?;
    let codemodel = read_json(&reply.join(codemodel_file))?;
    let source_root = PathBuf::from(codemodel["paths"]["source"].as_str().unwrap_or_default());
    let configurations = codemodel["configurations"].as_array().cloned().unwrap_or_default();
    let configuration = configurations
        .iter()
        .find(|configuration| configuration["name"] == "Debug")
        .or_else(|| configurations.first())
        .ok_or("The CMake codemodel has no configuration")?;

    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for target_entry in configuration["targets"].as_array().into_iter().flatten() {
        let Some(file) = target_entry["jsonFile"].as_str() else { continue };
        let target = read_json(&reply.join(file))?;
        let target_sources = target["sources"].as_array().cloned().unwrap_or_default();
        for group in target["compileGroups"].as_array().into_iter().flatten() {
            let language = group["language"].as_str().unwrap_or("CXX");
            let is_c = language == "C";
            if language != "C" && language != "CXX" {
                continue;
            }
            let standard = group["languageStandard"]["standard"].as_str().unwrap_or(if is_c { "17" } else { "23" });
            let mut arguments = vec![if is_c { "clang" } else { "clang++" }.to_string(), format!("-std={}{standard}", if is_c { "c" } else { "c++" })];
            for include in group["includes"].as_array().into_iter().flatten() {
                let Some(path) = include["path"].as_str() else { continue };
                let flag = if include["isSystem"].as_bool().unwrap_or(false) { "-isystem" } else { "-I" };
                arguments.push(flag.to_string());
                arguments.push(path.to_string());
            }
            for define in group["defines"].as_array().into_iter().flatten() {
                if let Some(define) = define["define"].as_str() {
                    arguments.push(format!("-D{define}"));
                }
            }
            // Compiler-specific fragments (MSVC's /W4, GCC's -O2) are left out: clangd reads clang flags.
            for index in group["sourceIndexes"].as_array().into_iter().flatten().filter_map(Value::as_u64) {
                let Some(path) = target_sources.get(index as usize).and_then(|source| source["path"].as_str()) else { continue };
                let path = if Path::new(path).is_absolute() { PathBuf::from(path) } else { source_root.join(path) };
                if !seen.insert(path.clone()) {
                    continue;
                }
                let mut file_arguments = arguments.clone();
                file_arguments.push("-c".into());
                file_arguments.push(path.to_string_lossy().into_owned());
                entries.push(entry(build_dir, &path, file_arguments));
            }
        }
    }
    if entries.is_empty() {
        return Err("The CMake project has no C or C++ sources".to_string());
    }
    Ok(entries)
}

/// Writes compile_commands.json only when it changed (clangd reloads it when it does).
pub fn write(folder: &Path, entries: &[Value]) -> Result<bool, String> {
    std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    let path = folder.join("compile_commands.json");
    let text = serde_json::to_string_pretty(entries).map_err(|error| error.to_string())?;
    if std::fs::read_to_string(&path).ok().as_deref() == Some(text.as_str()) {
        return Ok(false);
    }
    let temporary = folder.join("compile_commands.json.tmp");
    std::fs::write(&temporary, &text).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &path).map_err(|error| error.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_give_every_source_its_include_paths() {
        let root = std::env::temp_dir().join(format!("agentic_compile_db_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("include")).unwrap();
        std::fs::create_dir_all(root.join("lists")).unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("main.cpp"), "").unwrap();
        std::fs::write(root.join("lists/list.c"), "").unwrap();
        std::fs::write(root.join("build/generated.cpp"), "").unwrap();

        let entries = from_folders(&root);
        assert_eq!(entries.len(), 2);
        let main = entries.iter().find(|entry| entry["file"].as_str().unwrap().ends_with("main.cpp")).unwrap();
        let arguments: Vec<&str> = main["arguments"].as_array().unwrap().iter().map(|argument| argument.as_str().unwrap()).collect();
        assert_eq!(arguments[0], "clang++");
        assert!(arguments.contains(&"-std=c++23"));
        assert!(arguments.contains(&format!("-I{}", root.join("include").display()).as_str()));
        let list = entries.iter().find(|entry| entry["file"].as_str().unwrap().ends_with("list.c")).unwrap();
        assert_eq!(list["arguments"][0], "clang");
        assert_eq!(list["arguments"][1], "-std=c17");

        assert!(write(&root.join("db"), &entries).unwrap());
        assert!(!write(&root.join("db"), &entries).unwrap(), "unchanged content is not rewritten");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cmake_reply_gives_includes_defines_and_standard() {
        if crate::toolchain::find_tool("cmake").is_none() {
            return;
        }
        let root = std::env::temp_dir().join(format!("agentic_compile_db_cmake_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("include")).unwrap();
        std::fs::write(
            root.join("CMakeLists.txt"),
            "cmake_minimum_required(VERSION 3.20)\nproject(demo C CXX)\nadd_executable(app main.cpp util.c)\ntarget_include_directories(app PRIVATE include)\ntarget_compile_definitions(app PRIVATE FAST=1)\nset_target_properties(app PROPERTIES CXX_STANDARD 20)\n",
        )
        .unwrap();
        std::fs::write(root.join("main.cpp"), "int main() {}\n").unwrap();
        std::fs::write(root.join("util.c"), "int util(void) { return 1; }\n").unwrap();

        let build = root.join("lsp-build");
        request_codemodel(&build).unwrap();
        let status = std::process::Command::new("cmake").args(["-S", ".", "-B", "lsp-build"]).current_dir(&root).output().unwrap();
        assert!(status.status.success(), "{}", String::from_utf8_lossy(&status.stderr));

        let entries = from_cmake_reply(&build).unwrap();
        let main = entries.iter().find(|entry| entry["file"].as_str().unwrap().ends_with("main.cpp")).unwrap();
        let arguments: Vec<&str> = main["arguments"].as_array().unwrap().iter().map(|argument| argument.as_str().unwrap()).collect();
        assert!(arguments.contains(&"-std=c++20"), "{arguments:?}");
        assert!(arguments.contains(&"-DFAST=1"));
        assert!(arguments.iter().any(|argument| argument.ends_with("include")));
        let util = entries.iter().find(|entry| entry["file"].as_str().unwrap().ends_with("util.c")).unwrap();
        assert_eq!(util["arguments"][0], "clang");
        let _ = std::fs::remove_dir_all(root);
    }
}
