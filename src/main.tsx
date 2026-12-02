// First, so every module after it can use Temporal. It uses the browser's own where there is one.
import "temporal-polyfill/global";
import { render } from "preact";
import { App } from "./ui/App";
import { currentDebugParams } from "./ui/debugParams";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { initErrorReporting } from "./ui/sentry";
import "./ui/styles.css";

initErrorReporting();

const debug = currentDebugParams();
render(
  <ErrorBoundary>
    <App debug={debug} />
  </ErrorBoundary>,
  document.getElementById("app")!,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .catch((error: unknown) => console.warn("Service worker registration failed", error));
  });
}
