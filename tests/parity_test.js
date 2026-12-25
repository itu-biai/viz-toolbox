import {
  compareWorkspaces,
  computeWorkspace,
  validateWorkspace,
} from "../assets/js/workspace-model.js";
import { loadParityImages, PARITY_DIR } from "./parity_images.js";

for (const name of ["python.workspace.json", "browser.workspace.json"]) {
  Deno.test(`browser analyses reproduce ${name}`, async () => {
    const workspace = validateWorkspace(
      JSON.parse(await Deno.readTextFile(new URL(name, PARITY_DIR))),
    );
    const images = await loadParityImages(workspace);
    const replayed = computeWorkspace(workspace, images);
    const differences = compareWorkspaces(workspace, replayed);
    if (differences.length) {
      throw new Error(
        differences.slice(0, 10).map((entry) => entry.join(" ")).join("\n"),
      );
    }
  });
}
