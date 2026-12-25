import { encodeNumbers, runAnalysis } from "../assets/js/analysis.js";
import { ssim, ssimMap } from "../assets/js/metrics.js";
import { AnalysisRunner } from "../assets/js/workspace-runner.js";
import { localMapValue } from "../assets/js/local-quality-view.js";
import {
  computeWorkspace,
  createWorkspace,
  validateWorkspace,
  workspaceToProtocol,
} from "../assets/js/workspace-model.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const fixtures = JSON.parse(
  await Deno.readTextFile(
    new URL("fixtures/local_quality.json", import.meta.url),
  ),
);
const fixture = fixtures[1];
function setup() {
  const { width, height } = fixture;
  const data = Float32Array.from(fixture.reference);
  const candidate = Float32Array.from(
    fixture.candidate,
    (v) => v === null ? NaN : v,
  );
  const images = new Map([
    ["ref", { id: "ref", name: "Reference", width, height, data }],
    ["img", { id: "img", name: "Candidate", width, height, data: candidate }],
  ]);
  const analysis = {
    id: "local",
    type: "local-quality",
    images: ["img"],
    reference: "ref",
    selections: {},
    parameters: { dataRange: { mode: "fixed", value: 255 } },
  };
  return { images, analysis };
}

for (const f of fixtures) {
  Deno.test(`local SSIM ${f.winSize}px map agrees pixelwise with scikit-image`, () => {
    const a = Float32Array.from(f.reference);
    const b = Float32Array.from(f.candidate, (v) => v === null ? NaN : v);
    const options = { dataRange: f.dataRange, winSize: f.winSize };
    const actual = ssimMap(a, b, f.width, f.height, options);
    actual.forEach((value, index) => {
      const expected = f.scores[index];
      assert(
        expected === null
          ? Number.isNaN(value)
          : Math.abs(value - expected) < 1e-9,
        `pixel ${index}: ${value} vs ${expected}`,
      );
    });
    assert(
      Math.abs(ssim(a, b, f.width, f.height, options) - f.mean) < 1e-9,
      "map mean matches global SSIM",
    );
    assert(actual.some((v) => v < 0), "negative SSIM scores are retained");
  });
}

Deno.test("local summaries retain the lower tail and lowest window coordinates", () => {
  const { images, analysis } = setup();
  const result = runAnalysis(analysis, images, new Map(), {
    includeMaps: true,
  });
  assert(result.status === "ok", "valid result");
  const values = fixture.scores.filter((v) => v !== null).sort((a, b) => a - b);
  const summary = result.perImage.img;
  assert(summary.n === values.length, "only valid windows counted");
  assert(Math.abs(summary.mean - fixture.mean) < 1e-9, "mean SSIM");
  const rank = 0.05 * (values.length - 1);
  const percentile = values[Math.floor(rank)] * (1 - rank % 1) +
    values[Math.ceil(rank)] * (rank % 1);
  assert(Math.abs(summary.p05 - percentile) < 1e-9, "interpolated percentile");
  const tail = values.slice(0, Math.ceil(values.length * 0.05));
  assert(
    Math.abs(
      summary.lowerTailMean - tail.reduce((sum, v) => sum + v, 0) / tail.length,
    ) < 1e-9,
    "worst 5% mean",
  );
  assert(
    summary.belowThresholdPercent ===
      100 * values.filter((v) => v < 0.8).length /
        values.length,
    "strict threshold percentage",
  );
  assert(
    Math.abs(
      localMapValue(
        result.maps.img,
        summary.worstX - 0.5,
        summary.worstY - 0.5,
      ) - summary.min,
    ) < 1e-9,
    "worst coordinates point to minimum",
  );
});

Deno.test("local maps exclude windows crossing any ROI boundary", () => {
  const { images, analysis } = setup();
  const rois = [
    { id: "roi", name: "ROI", shape: "rect", x: 6, y: 5, w: 10, h: 10 },
    { id: "roi", name: "ROI", shape: "ellipse", x: 4, y: 4, w: 12, h: 12 },
    {
      id: "roi",
      name: "ROI",
      shape: "polygon",
      points: [[4, 4], [17, 4], [17, 16]],
    },
  ];
  for (const roi of rois) {
    const result = runAnalysis(
      {
        ...analysis,
        selections: { roi: "roi" },
        parameters: { ...analysis.parameters, winSize: 3 },
      },
      images,
      new Map([["roi", roi]]),
      { includeMaps: true },
    );
    const map = result.maps.img;
    assert(result.perImage.img.n > 0, `valid ${roi.shape} windows`);
    assert(
      Number.isNaN(localMapValue(map, map.x0, map.y0)),
      "ROI border excluded",
    );
    assert(Number.isNaN(localMapValue(map, 0, 0)), "outside ROI excluded");
    if (roi.shape === "rect") {
      assert(
        result.perImage.img.n === 64,
        "rect only counts complete 3x3 windows",
      );
    }
  }
});

Deno.test("invalid settings and empty local maps report useful errors", () => {
  const { images, analysis } = setup();
  for (
    const parameters of [
      { winSize: 4 },
      { winSize: null },
      { threshold: 2 },
      { threshold: null },
      { threshold: true },
      { K1: 0 },
      { K1: true },
      { dataRange: null },
      { dataRange: { mode: "unknown" } },
      { dataRange: { mode: "fixed", value: 0 } },
      { dataRange: { mode: "fixed", value: Infinity } },
    ]
  ) {
    assert(
      runAnalysis(
        { ...analysis, parameters: { ...analysis.parameters, ...parameters } },
        images,
        new Map(),
      ).status === "invalid",
      JSON.stringify(parameters),
    );
  }
  const small = runAnalysis(
    { ...analysis, parameters: { ...analysis.parameters, winSize: 99 } },
    images,
    new Map(),
    { includeMaps: true },
  );
  assert(small.perImage.img.error.includes("No complete"), "oversized window");
  images.get("img").data.fill(NaN);
  const empty = runAnalysis(analysis, images, new Map(), { includeMaps: true });
  assert(empty.perImage.img.error.includes("No finite"), "all padding");
  assert(!empty.maps.img, "empty maps are not drawn");
});

Deno.test("identical images have unit SSIM with strict threshold and deterministic ties", () => {
  const { images, analysis } = setup();
  images.get("img").data = images.get("ref").data.slice();
  const result = runAnalysis(
    { ...analysis, parameters: { ...analysis.parameters, threshold: 1 } },
    images,
    new Map(),
  );
  const s = result.perImage.img;
  assert(
    s.mean === 1 && s.min === 1 && s.p05 === 1 && s.std === 0,
    "perfect match",
  );
  assert(s.belowThresholdPercent === 0, "threshold is strict");
  assert(s.worstX === 3.5 && s.worstY === 3.5, "first valid center wins ties");
});

Deno.test("workspace and protocol exports keep reproducible local summaries without map arrays", () => {
  const { images, analysis } = setup();
  const workspace = createWorkspace("test");
  workspace.images = [...images.values()].map(({ data: _data, ...image }) => ({
    ...image,
    sha256: "a".repeat(64),
  }));
  workspace.analyses = [analysis];
  const computed = computeWorkspace(validateWorkspace(workspace), images);
  assert(computed.analyses[0].results.perImage.img.n > 0, "computed summary");
  assert(!computed.analyses[0].results.maps, "no maps in stored results");
  assert(
    workspaceToProtocol(computed).analyses[0].type === "local-quality",
    "protocol retains analysis",
  );
  assert(
    JSON.stringify(encodeNumbers(computed)).length < 4000,
    "compact workspace",
  );
});

Deno.test("main-thread analysis fallback retains typed map buffers", async () => {
  const { images, analysis } = setup();
  const runner = new AnalysisRunner(null);
  images.forEach((image) => runner.putImage(image));
  const result = await runner.run("local", analysis, []);
  assert(
    result.maps.img.values instanceof Float64Array,
    "map is not expanded to JSON",
  );
  assert(result.perImage.img.n > 0, "summary survives encoding");
});
