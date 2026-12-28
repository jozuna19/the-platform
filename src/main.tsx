import { render } from "preact";
import { App } from "./App";
import { boot, pwa } from "./data/app";
import "./styles.css";

boot();
render(<App />, document.getElementById("app")!);

/* offline app shell (sw.js); the dev server serves sources, so only production builds register it */
if (import.meta.env.PROD) {
  const register = () => void pwa.register();
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
