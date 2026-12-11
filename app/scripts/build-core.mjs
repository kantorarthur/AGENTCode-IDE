// Builds the C++ core in Release mode and copies it to src-tauri/binaries with the
// target-triple suffix Tauri expects for sidecars (e.g. agentcore-x86_64-pc-windows-msvc.exe).

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const coreDirectory = join(appDirectory, "..", "core");
const buildDirectory = join(coreDirectory, "build");
const isWindows = process.platform === "win32";

function run(command, args) {
  console.log(`> ${command} ${args.join(" ")}`);
  execFileSync(command, args, { stdio: "inherit" });
}

const configure = ["-S", coreDirectory, "-B", buildDirectory, "-DCMAKE_BUILD_TYPE=Release", "-DAGENTCORE_BUILD_TESTS=OFF", "-DAGENTCORE_BUILD_BENCHMARKS=OFF"];
if (process.platform === "darwin") {
  // The same oldest macOS as bundle.macOS.minimumSystemVersion in tauri.macos.conf.json.
  configure.push("-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0");
}
run("cmake", configure);
run("cmake", ["--build", buildDirectory, "--config", "Release", "--target", "agentcore", "--parallel"]);

const executableName = isWindows ? "agentcore.exe" : "agentcore";
const candidates = [join(buildDirectory, "Release", executableName), join(buildDirectory, executableName)];
const builtCore = candidates.find((candidate) => existsSync(candidate));
if (!builtCore) {
  throw new Error(`agentcore was built but not found in ${buildDirectory}`);
}

const hostLine = execFileSync("rustc", ["-vV"], { encoding: "utf8" })
  .split("\n")
  .find((line) => line.startsWith("host:"));
if (!hostLine) {
  throw new Error("Cannot read the Rust target triple from `rustc -vV`");
}
const targetTriple = hostLine.slice("host:".length).trim();

const binariesDirectory = join(appDirectory, "src-tauri", "binaries");
mkdirSync(binariesDirectory, { recursive: true });
const destination = join(binariesDirectory, `agentcore-${targetTriple}${isWindows ? ".exe" : ""}`);
copyFileSync(builtCore, destination);
console.log(`Copied ${builtCore} -> ${destination}`);
