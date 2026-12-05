fn main() {
    // The app's version is the one in app/package.json, which tauri.conf.json and the core's
    // CMakeLists.txt read too. The Rust code gets it as AGENTCODE_VERSION; Cargo.toml's is unused.
    println!("cargo:rerun-if-changed=../package.json");
    let text = std::fs::read_to_string("../package.json").expect("cannot read app/package.json");
    let package: serde_json::Value = serde_json::from_str(&text).expect("app/package.json is not valid JSON");
    let version = package["version"].as_str().expect("app/package.json has no version");
    println!("cargo:rustc-env=AGENTCODE_VERSION={version}");
    tauri_build::build()
}
