import { runAnalysis } from "../assets/js/analysis.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

for (const hann of [false, true]) {
  Deno.test(`pixel NPS retains frequency and Parseval scaling (Hann ${hann})`, () => {
    const size = 64;
    const data = Float32Array.from(
      { length: size * size },
      (_, i) => Math.sin(2 * Math.PI * 8 * (i % size) / size),
    );
    const image = {
      id: "a",
      name: "sinusoid",
      width: size,
      height: size,
      data,
      pixelSpacing: { row: 0.5, column: 0.5 },
    };
    const images = new Map([["a", image]]);
    const selections = new Map([["r", {
      id: "r",
      name: "r",
      shape: "rect",
      x: 0,
      y: 0,
      w: size,
      h: size,
    }]]);
    const analysis = {
      id: "n",
      type: "nps",
      images: ["a"],
      selections: { rois: ["r"] },
      parameters: {
        size,
        hann,
        frequencyUnit: "pixel",
        pixelSpacing: { row: 3, column: 3 },
      },
    };
    const pixelResult = runAnalysis(analysis, images, selections);
    assert(pixelResult.status === "ok", pixelResult.message);
    const pixel = pixelResult.perImage.a;
    assert(Math.abs(pixel.peakFrequency - 8 / size) < 1e-12, "pixel peak");
    assert(
      Math.abs(pixel.integratedVariance - pixel.weightedVariance) < 1e-12,
      "Parseval",
    );
    analysis.parameters = { size, hann, frequencyUnit: "mm" };
    const physical = runAnalysis(analysis, images, selections).perImage.a;
    assert(
      Math.abs(physical.peakFrequency - 2 * pixel.peakFrequency) < 1e-12,
      "physical peak",
    );
    physical.nps.forEach((v, i) =>
      assert(Math.abs(v - 0.25 * pixel.nps[i]) < 1e-9, "power units")
    );
    assert(
      Math.abs(physical.integratedVariance - pixel.integratedVariance) < 1e-12,
      "variance units",
    );
    assert(image.pixelSpacing.row === 0.5, "metadata preserved");
    image.pixelSpacing = null;
    assert(
      runAnalysis(analysis, images, selections).status === "invalid",
      "mm requires spacing",
    );
    analysis.parameters.frequencyUnit = "pixel";
    assert(
      runAnalysis(analysis, images, selections).status === "ok",
      "pixel needs no spacing",
    );
    analysis.parameters.frequencyUnit = "invalid";
    assert(
      runAnalysis(analysis, images, selections).status === "invalid",
      "invalid unit rejected",
    );
  });
}
