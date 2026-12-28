import { render } from "preact";
import { App } from "./App";
import { boot } from "./data/app";
import "./styles.css";

boot();
render(<App />, document.getElementById("app")!);

/* the classic app registered an empty worker; nothing here needs one */
void navigator.serviceWorker?.getRegistrations().then((list) => list.forEach((r) => void r.unregister()));
