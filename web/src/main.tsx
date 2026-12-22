import { render } from "preact";
import { App } from "./App";
import { registerAudioPrefetchWorker } from "./lib/audioPrefetchWorker";
import { initVisualActivity } from "./lib/visualActivity";
import "./styles/base.css";
import "./styles/transport.css";
import "./styles/library.css";
import "./styles/lyrics.css";
import "./styles/cava.css";
import "./styles/vinyl.css";

const root = document.getElementById("app");
if (root) {
  registerAudioPrefetchWorker();
  initVisualActivity();
  render(<App />, root);
}
