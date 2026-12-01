import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { autoLockManager } from "./lib/preferences";
import { initWebVitals } from "./lib/vitals";

// Initialize preferences, auto-lock tracker, and theme synchronously
autoLockManager.init();

// Initialize Core Web Vitals monitor
initWebVitals();

// Register PWA service worker
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // ignore SW registration errors in non-HTTPS / local dev
    });
  });
}

const root = ReactDOM.createRoot(document.getElementById("root"));

// In production mode, render directly without StrictMode overhead for true native performance
if (import.meta.env.PROD) {
  root.render(<App />);
} else {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
