import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import packageJson from "./package.json";

// Tauri expects a fixed dev port and does not want Vite to clear its terminal output.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  // The app's version, shown in Settings > About; app/package.json is the only place it is set.
  define: { __APP_VERSION__: JSON.stringify(packageJson.version) },
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
    // The profile editor validates against the profile schema, which lives with the core.
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), "../core/profiles"] },
  },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 6000,
  },
});
