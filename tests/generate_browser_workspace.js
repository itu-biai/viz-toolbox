// Recompute the Python parity workspace with the browser code and save it as
// browser.workspace.json, which the Python tests replay.
// Run: deno run --allow-read --allow-write tests/generate_browser_workspace.js
import { ANALYSIS_VERSION } from "../assets/js/analysis.js";
import {
  computeWorkspace,
  DECODER_VERSION,
} from "../assets/js/workspace-model.js";
import { loadParityImages, PARITY_DIR } from "./parity_images.js";

const source = JSON.parse(
  await Deno.readTextFile(new URL("python.workspace.json", PARITY_DIR)),
);
const images = await loadParityImages(source);
const workspace = computeWorkspace(
  {
    ...source,
    created: "2026-09-29T00:00:00Z",
    software: {
      name: "viz-toolbox",
      runtime: "browser",
      version: "test-fixture",
      analysisVersion: ANALYSIS_VERSION,
      decoderVersion: DECODER_VERSION,
    },
  },
  images,
);
await Deno.writeTextFile(
  new URL("browser.workspace.json", PARITY_DIR),
  JSON.stringify(workspace, null, 2) + "\n",
);
