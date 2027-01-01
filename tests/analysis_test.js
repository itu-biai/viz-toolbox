import {
  encodeNumbers,
  histogram,
  rasterize,
  runAnalysis,
  sampleProfile,
} from "../assets/js/analysis.js";
import { psnr, ssim } from "../assets/js/metrics.js";
import {
  migrateSession,
  validateWorkspace,
  workspaceToProtocol,
} from "../assets/js/workspace-model.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function ramp(width, height) {
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data[y * width + x] = x + 10 * y;
  }
  return data;
}

Deno.test("rectangles include pixels whose centres fall inside", () => {
  const integer = rasterize({ shape: "rect", x: 2, y: 3, w: 4, h: 2 }, 10, 10);
  assert(
    integer.x0 === 2 && integer.y0 === 3 && integer.count === 8,
    "integer rect",
  );
  const fractional = rasterize(
    { shape: "rect", x: 1.4, y: 1.6, w: 2.2, h: 1 },
    10,
    10,
  );
  assert(fractional.count === 3, `fractional rect gave ${fractional.count}`);
  const clipped = rasterize({ shape: "rect", x: -3, y: 8, w: 5, h: 5 }, 10, 10);
  assert(clipped.count === 4, "rect is clipped to the image");
});

Deno.test("ellipse and polygon use pixel centres", () => {
  const ellipse = rasterize({ shape: "ellipse", x: 0, y: 0, w: 4, h: 4 }, 8, 8);
  assert(ellipse.count === 12, `ellipse gave ${ellipse.count}`);
  const triangle = rasterize(
    { shape: "polygon", points: [[0, 0], [4, 0], [0, 4]] },
    8,
    8,
  );
  assert(triangle.count === 6, `triangle gave ${triangle.count}`);
});

Deno.test("histogram follows NumPy bin edges", () => {
  const { counts, edges } = histogram([0, 0.1, 0.5, 0.99, 1, 2, -1], 2, 0, 1);
  assert(counts[0] === 2 && counts[1] === 3, `counts ${counts}`);
  assert(edges.length === 3 && edges[2] === 1, "edges");
});

Deno.test("profile samples pixel centres and averages thickness", () => {
  const data = ramp(8, 8);
  const horizontal = sampleProfile(data, 8, 8, {
    x0: 0.5,
    y0: 2.5,
    x1: 6.5,
    y1: 2.5,
  });
  assert(horizontal.values.length === 7, "one sample per pixel of length");
  horizontal.values.forEach((value, index) =>
    assert(Math.abs(value - (index + 20)) < 1e-9, `sample ${index} = ${value}`)
  );
  const thick = sampleProfile(
    data,
    8,
    8,
    { x0: 0.5, y0: 3.5, x1: 6.5, y1: 3.5 },
    3,
  );
  assert(
    Math.abs(thick.values[2] - 32) < 1e-9,
    "thickness averages rows 2 to 4",
  );
});

Deno.test("nonfinite padding is excluded from PSNR and SSIM", () => {
  const a = ramp(16, 16);
  const b = a.map((value) => value + 1);
  const expected = psnr(a, b, { dataRange: 255 });
  a[0] = NaN;
  b[255] = NaN;
  assert(psnr(a, b, { dataRange: 255 }) === expected, "PSNR ignores NaN pairs");
  assert(
    Number.isFinite(ssim(a, b, 16, 16, { dataRange: 255 })),
    "SSIM finite",
  );
});

Deno.test("analyses reject incompatible geometry instead of resampling", () => {
  const images = new Map([
    ["a", { id: "a", name: "a", width: 8, height: 8, data: ramp(8, 8) }],
    ["b", { id: "b", name: "b", width: 4, height: 4, data: ramp(4, 4) }],
  ]);
  const result = runAnalysis(
    {
      id: "q",
      type: "quality",
      images: ["b"],
      reference: "a",
      selections: {},
      parameters: {},
    },
    images,
    new Map(),
  );
  assert(
    result.status === "invalid" && /Register/.test(result.message),
    result.message,
  );
});

Deno.test("contrast and difference analyses produce structured numbers", () => {
  const data = ramp(16, 16);
  const shifted = data.map((value) => value + 2);
  const images = new Map([
    ["ref", { id: "ref", name: "ref", width: 16, height: 16, data }],
    ["img", { id: "img", name: "img", width: 16, height: 16, data: shifted }],
  ]);
  const selections = new Map([
    ["s", { id: "s", name: "S", shape: "rect", x: 0, y: 8, w: 4, h: 4 }],
    ["b", { id: "b", name: "B", shape: "rect", x: 8, y: 0, w: 4, h: 4 }],
  ]);
  const contrast = runAnalysis(
    {
      id: "c",
      type: "contrast",
      images: ["img"],
      selections: { signal: "s", background: "b" },
      parameters: {},
    },
    images,
    selections,
  );
  assert(contrast.perImage.img.nSignal === 16, "signal pixel count");
  const difference = runAnalysis(
    {
      id: "d",
      type: "difference",
      images: ["img"],
      reference: "ref",
      selections: {},
      parameters: {},
    },
    images,
    selections,
  );
  assert(difference.perImage.img.mae === 2, "mean absolute error");
  assert(difference.perImage.img.meanSigned === 2, "signed mean");
  const encoded = encodeNumbers({ a: NaN, b: Infinity, c: [1, -Infinity] });
  assert(
    JSON.stringify(encoded) === '{"a":null,"b":"inf","c":[1,"-inf"]}',
    "nonfinite encoding",
  );
});

Deno.test("histograms read a colour channel, and greyscale images fall back to the value", () => {
  const red = new Float32Array([10, 20, 30, 40]);
  const green = new Float32Array([1, 2, 3, 4]);
  const blue = new Float32Array([0, 0, 0, 0]);
  const images = new Map([
    ["colour", {
      id: "colour",
      name: "colour",
      width: 2,
      height: 2,
      data: new Float32Array([5, 6, 7, 8]),
      channels: { red, green, blue },
    }],
    ["grey", {
      id: "grey",
      name: "grey",
      width: 2,
      height: 2,
      data: new Float32Array([9, 9, 9, 9]),
    }],
  ]);
  const run = (channel) =>
    runAnalysis(
      {
        id: "h",
        type: "statistics",
        images: ["colour", "grey"],
        selections: {},
        parameters: { channel },
      },
      images,
      new Map(),
    );
  const value = run("value");
  assert(value.perImage.colour.mean === 6.5, "value channel is luminance");
  const redResult = run("red");
  assert(redResult.perImage.colour.mean === 25, "red plane");
  assert(redResult.perImage.grey.mean === 9, "grey image falls back");
  assert(run("alpha").status === "invalid", "unknown channel is invalid");
});

Deno.test("single-tool sessions migrate to a workspace", () => {
  const image = (id, name) => ({
    id,
    name,
    sha256: "a".repeat(64),
    width: 512,
    height: 512,
    example: true,
  });
  const workspace = migrateSession({
    schemaVersion: 1,
    tool: "cnr",
    version: "abc",
    images: [image("img1", "gt.png"), image("img2", "TV.png")],
    settings: {
      gtId: "img1",
      sigRoi: { x: 10, y: 10, w: 20, h: 20 },
      bgRoi: {
        x: 1,
        y: 1,
        w: 3,
        h: 3,
        pts: [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 1, y: 4 }],
      },
      roiShape: "lasso",
    },
  });
  assert(workspace.analyses[0].type === "contrast", "contrast analysis");
  assert(workspace.selections[1].shape === "polygon", "lasso becomes polygon");
  assert(workspace.migratedFrom.tool === "cnr", "migration is recorded");

  const roi = migrateSession({
    schemaVersion: 1,
    tool: "roi",
    images: [image("img1", "gt.png")],
    settings: {
      gtId: "img1",
      roi: { x: 199.74, y: 179.77, w: 59.92, h: 59.92 },
    },
  });
  const rect = roi.selections[0];
  assert(
    rect.x === 199 && rect.y === 179 && rect.w === 59 && rect.h === 59,
    "legacy ROI keeps the floor pixel set",
  );
  const nps = migrateSession({
    schemaVersion: 1,
    tool: "nps",
    images: [image("img1", "gt.png")],
    settings: { roi: { x: 10.2, y: 5.5, w: 40, h: 40 }, roiShape: "rect" },
  });
  const tile = nps.selections[0];
  assert(
    tile.x === 11 && tile.w === 39 && tile.y === 6 && tile.h === 39,
    "legacy NPS tiling",
  );

  const profile = migrateSession({
    schemaVersion: 1,
    tool: "profile",
    images: [image("img1", "gt.png")],
    settings: { line: { x0: 0, y0: 0, x1: 10, y1: 0 } },
  });
  assert(
    profile.selections[0].x0 === 0.5,
    "legacy profile shifts to pixel centres",
  );

  const protocol = workspaceToProtocol(workspace);
  assert(protocol.roles.map((role) => role.id).join() === "gt,TV", "roles");
  assert(protocol.analyses[0].images.join() === "gt,TV", "role bindings");
});

Deno.test("workspace validation catches dangling references", () => {
  let rejected = false;
  try {
    validateWorkspace({
      format: "viz-toolbox-workspace",
      schemaVersion: 1,
      software: { name: "viz-toolbox" },
      images: [],
      selections: [],
      analyses: [{
        id: "a",
        type: "quality",
        images: ["missing"],
        selections: {},
        parameters: {},
      }],
    });
  } catch {
    rejected = true;
  }
  assert(rejected, "dangling image id accepted");
});

Deno.test("protocol roles keep the image value offset", () => {
  const protocol = workspaceToProtocol({
    images: [{ id: "ct", name: "ct.png", valueOffset: -32768 }],
    selections: [],
    analyses: [],
  });
  assert(protocol.roles[0].valueOffset === -32768, "role value offset");
});

Deno.test("nonzero mask intersects an area and excludes padding", () => {
  const images = new Map(
    [["mask", [0, 1, 255, NaN, 1]], ["data", [1, 2, 4, 8, 16]]].map((
      [id, data],
    ) => [id, { id, data, width: 5, height: 1 }]),
  );
  const result = runAnalysis(
    {
      type: "masked-statistics",
      reference: "mask",
      images: ["data"],
      selections: { roi: "r" },
    },
    images,
    new Map([["r", { shape: "rect", x: 0, y: 0, w: 4, h: 1 }]]),
  );
  if (result.perImage.data.mean !== 3 || result.perImage.data.n !== 2) {
    throw new Error(JSON.stringify(result));
  }
});
