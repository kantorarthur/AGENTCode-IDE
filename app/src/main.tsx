import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./lib/monaco";
import "./styles.css";
import { applyTheme } from "./lib/theme";
import { useStore } from "./store";

// Before the first paint, so the window never flashes the wrong theme.
applyTheme(useStore.getState().theme);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
