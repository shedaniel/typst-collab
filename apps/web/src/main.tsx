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
import { App } from "./app/App";
import { initTheme } from "./lib/uiStore";
import { useIdentity } from "./lib/identity";
import { warmCompilerWhenIdle } from "./features/preview/warm";
import { startVersionWatch } from "./features/version/watch";

initTheme();
void useIdentity.getState().hydrate();
// the 28 MB compiler downloads while the user is still on the home page
warmCompilerWhenIdle();
startVersionWatch();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
