import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./lib/monaco";
import "./styles.css";
import { applyTheme } from "./lib/theme";
import { useStore } from "./store";
import { startLogging } from "./lib/logging";
import { startUpdateChecks } from "./lib/updates";

// Before the first paint, so the window never flashes the wrong theme.
applyTheme(useStore.getState().theme);
startLogging();
startUpdateChecks();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
