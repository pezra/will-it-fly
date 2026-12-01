import { initErrorReporting, reportError } from "./sentry";

// A side-effect module, imported first by `main.tsx`. ES module evaluation finishes this module,
// including its top-level await, before the modules imported after it run.
initErrorReporting();

// Temporal is built in on Chrome and Firefox. Where it's missing, the polyfill is its own chunk,
// downloaded only there.
if (typeof Temporal === "undefined") {
  try {
    await import("temporal-polyfill/global");
  } catch (error) {
    reportError(error);
    const app = document.getElementById("app");
    if (app !== null) app.textContent = "Couldn't start. Check your connection and reload.";
    throw error;
  }
}
