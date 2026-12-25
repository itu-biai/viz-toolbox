import { withPngDpi } from "../assets/js/figure.js";
import {
  createWorkspace,
  decodeWorkspaceLink,
  encodeWorkspaceLink,
} from "../assets/js/workspace-model.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

Deno.test("share links round trip a workspace without its results", async () => {
  const workspace = createWorkspace("abc123");
  workspace.images.push({
    id: "img1",
    name: "görüntü.tif",
    sha256: "a".repeat(64),
    width: 1024,
    height: 768,
  });
  workspace.selections.push({
    id: "sel1",
    name: "Liver",
    shape: "rect",
    x: 13,
    y: 29,
    w: 55,
    h: 61,
  });
  workspace.analyses.push({
    id: "a1",
    type: "statistics",
    images: ["img1"],
    reference: null,
    selections: { roi: "sel1" },
    parameters: { bins: 64, channel: "red" },
    results: { status: "ok", perImage: {} },
  });
  workspace.layout.panels.push({
    analysis: "a1",
    display: { percent: true, skipLowBins: 2 },
  });
  const packed = await encodeWorkspaceLink(workspace);
  assert(/^[A-Za-z0-9_-]+$/.test(packed), "link text is URL safe");
  const restored = await decodeWorkspaceLink(packed);
  assert(restored.images[0].name === "görüntü.tif", "Unicode name survives");
  assert(restored.selections[0].x === 13, "native coordinates survive");
  assert(restored.analyses[0].parameters.channel === "red", "parameters");
  assert(!("results" in restored.analyses[0]), "results are left out");
  assert(restored.layout.panels[0].display.skipLowBins === 2, "display");
});

Deno.test("damaged share links are rejected", async () => {
  let message = "";
  try {
    await decodeWorkspaceLink("not-a-workspace");
  } catch (error) {
    message = error.message;
  }
  assert(message.startsWith("Invalid workspace"), `got ${message}`);
});

Deno.test("PNG exports record 300 DPI in a single pHYs chunk", () => {
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    ),
    (character) => character.charCodeAt(0),
  );
  const stamped = withPngDpi(withPngDpi(png));
  const text = String.fromCharCode(...stamped);
  assert(text.split("pHYs").length === 2, "exactly one pHYs chunk");
  const at = text.indexOf("pHYs") + 4;
  const view = new DataView(stamped.buffer);
  assert(view.getUint32(at) === 11811, "pixels per metre at 300 DPI");
  assert(stamped[at + 8] === 1, "unit is metres");
});
