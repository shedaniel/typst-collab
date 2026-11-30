import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/newsreader";
import "@fontsource-variable/newsreader/wght-italic.css";
import "@fontsource-variable/jetbrains-mono";
import "./styles/tokens.css";
import "./styles/base.css";
import "./ui/ui.css";
import "./app/chrome.css";
import "./app/app.css";
import "./styles/mobile.css";
import { App } from "./app/App";
import { initTheme } from "./lib/uiStore";
import { initViewport } from "./lib/viewport";
import { bootAuth } from "./lib/auth";
import { startVersionWatch } from "./features/version/watch";

initTheme();
initViewport();
// mode first (none / accounts), then identity; the 28 MB compiler is warmed once there is a session to fetch it with (auth/Gate)
void bootAuth();
startVersionWatch();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
