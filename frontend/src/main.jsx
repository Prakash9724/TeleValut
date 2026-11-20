import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { autoLockManager } from "./lib/preferences";

// Initialize preferences, auto-lock tracker, and theme synchronously
autoLockManager.init();

// Register PWA service worker
if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // ignore SW registration errors in non-HTTPS / local dev
    });
  });
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

