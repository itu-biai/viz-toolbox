import { runAnalysis } from "../assets/js/analysis.js";

Deno.test("two-tap edge agrees with the analytic cosine transfer", () => {
  const data = Float32Array.from([
    0,
    0,
    0,
    1,
    2,
    2,
    2,
    2,
    0,
    0,
    0,
    1,
    2,
    2,
    2,
    2,
  ]);
  const image = {
    id: "i",
    data,
    width: 8,
    height: 2,
    pixelSpacing: { row: 1, column: .5 },
  };
  const analysis = { type: "mtf", images: ["i"], selections: { roi: "edge" } };
  const selections = new Map([["edge", {
    shape: "rect",
    x: 0,
    y: 0,
    w: 8,
    h: 2,
  }]]);
  const measure = () =>
    runAnalysis(analysis, new Map([["i", image]]), selections);
  const result = measure().perImage.i;
  for (const [i, f] of result.frequency.entries()) {
    if (Math.abs(result.mtf[i] - Math.cos(Math.PI * f * .5)) > 1e-10) {
      throw new Error("Incorrect modulation");
    }
  }
  if (
    Math.abs(result.f50 - 2 / 3) > 1e-4 ||
    Math.abs(result.f10 - 2 * Math.acos(.1) / Math.PI) > 1e-4
  ) throw new Error("Incorrect edge crossings");
  data.fill(0);
  if (measure().status !== "invalid") {
    throw new Error("Flat patches have no edge");
  }
});

Deno.test("ideal circular insert yields flat radial response", () => {
  const data = Float32Array.from(
    { length: 64 ** 2 },
    (_, i) =>
      Math.hypot(i % 64 - 31.5, Math.floor(i / 64) - 31.5) < 16 ? 100 : 0,
  );
  const result = runAnalysis(
    {
      type: "mtf",
      images: ["a"],
      parameters: { axis: "radial", frequencyUnit: "pixel" },
      selections: { roi: "disk" },
    },
    new Map([["a", { id: "a", data, width: 64, height: 64 }]]),
    new Map([["disk", { shape: "ellipse", x: 16, y: 16, w: 32, h: 32 }]]),
  );
  const { contrast, mtf, f50 } = result.perImage.a;
  if (
    contrast !== 100 || f50 !== null || mtf.some((v) => Math.abs(v - 1) > 1e-10)
  ) throw new Error("Invalid radial response");
});
