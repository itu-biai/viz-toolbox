import {
  applyWindow2d,
  computeHistogram,
  computeStats,
  differenceMetrics,
  fft2dReal,
  hannWindow,
  npsEnsemble,
  psnr,
  radialAverage,
  roiContrastMetrics,
  ssim,
  statsOf,
} from "../assets/js/metrics.js";

const fixtures = JSON.parse(
  await Deno.readTextFile(
    new URL("./fixtures/reference.json", import.meta.url),
  ),
);

function assertNear(actual, expected, tolerance = 1e-5) {
  if (expected === null) {
    if (Number.isFinite(actual)) {
      throw new Error(`Expected nonfinite, got ${actual}`);
    }
    return;
  }
  const error = Math.abs(actual - expected);
  const limit = tolerance * Math.max(1, Math.abs(expected));
  if (!(error <= limit)) {
    throw new Error(`Expected ${expected}, got ${actual}, error ${error}`);
  }
}

for (const fixture of fixtures.cases) {
  Deno.test(`reference metrics: ${fixture.name}`, () => {
    const reference = Float32Array.from(fixture.reference);
    const candidate = Float32Array.from(fixture.candidate);
    const expected = fixture.expected;

    assertNear(psnr(reference, candidate, { dataRange: 255 }), expected.psnr);
    assertNear(
      ssim(reference, candidate, fixture.width, fixture.height, {
        dataRange: 255,
      }),
      expected.ssim,
    );

    const diff = differenceMetrics(candidate, reference);
    for (const key of ["mae", "rmse", "maxErr"]) {
      assertNear(diff[key], expected[key]);
    }

    const signal = [];
    const background = [];
    for (let y = 12; y < 28; y++) {
      for (let x = 12; x < 28; x++) {
        signal.push(candidate[y * fixture.width + x]);
      }
    }
    for (let y = 36; y < 52; y++) {
      for (let x = 36; x < 52; x++) {
        background.push(candidate[y * fixture.width + x]);
      }
    }

    const metrics = roiContrastMetrics(signal, background);
    for (const key of ["cnr", "snr", "cv", "nsd"]) {
      assertNear(metrics[key], expected[key]);
    }
    assertNear(statsOf(signal).std, expected.signal.std);
    assertNear(computeStats(background).mean, expected.background.mean);

    const histogram = computeHistogram(candidate, 16);
    for (let i = 0; i < histogram.length; i++) {
      assertNear(histogram[i], expected.histogram16[i], 0);
    }
  });
}

Deno.test("NPS FFT and radial average match NumPy", () => {
  const fixture = fixtures.nps;
  const { re, im } = fft2dReal(fixture.data, fixture.size);
  const power = new Float64Array(re.length);
  for (let i = 0; i < power.length; i++) {
    power[i] = (re[i] ** 2 + im[i] ** 2) / power.length;
  }
  assertNear(power.reduce((sum, value) => sum + value, 0), fixture.powerSum);
  const { nps } = radialAverage(power, fixture.size);
  for (let i = 0; i < nps.length; i++) {
    assertNear(nps[i], fixture.radial[i]);
  }

  const windowed = applyWindow2d(
    fixture.data,
    fixture.size,
    hannWindow(fixture.size),
  );
  if (!windowed.every(Number.isFinite)) {
    throw new Error("Windowed data is invalid");
  }
});

for (const [name, expected] of Object.entries(fixtures.physicalNps.cases)) {
  Deno.test(`physical NPS matches NumPy: ${name}`, () => {
    const fixture = fixtures.physicalNps;
    const patches = fixture.patches.map((rows) =>
      Float64Array.from(rows.flat())
    );
    const actual = npsEnsemble(
      patches,
      fixture.size,
      fixture.dx,
      fixture.dy,
      {
        detrend: name.startsWith("plane") ? "plane" : "mean",
        hann: name.endsWith("hann"),
      },
    );
    for (let i = 0; i < actual.nps.length; i++) {
      assertNear(actual.nps[i], expected.radial[i]);
    }
    assertNear(actual.integratedVariance, expected.integratedVariance);
    assertNear(actual.roiVariance, expected.roiVariance);
    assertNear(actual.weightedVariance, expected.weightedVariance);
    assertNear(actual.integratedVariance, actual.weightedVariance);
  });
}

Deno.test("white noise NPS has the expected physical scale", () => {
  let seed = 49233;
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return (seed + 0.5) / 4294967296;
  };
  const sigma = 8;
  const dx = 0.8;
  const dy = 0.7;
  const patches = Array.from({ length: 128 }, () => {
    const patch = new Float64Array(32 * 32);
    for (let i = 0; i < patch.length; i += 2) {
      const radius = Math.sqrt(-2 * Math.log(random())) * sigma;
      const angle = 2 * Math.PI * random();
      patch[i] = radius * Math.cos(angle);
      patch[i + 1] = radius * Math.sin(angle);
    }
    return patch;
  });
  const result = npsEnsemble(patches, 32, dx, dy, {
    detrend: "mean",
    hann: false,
  });
  const measured = result.nps.slice(2, -2);
  const mean = measured.reduce((sum, value) => sum + value, 0) /
    measured.length;
  const expected = sigma * sigma * dx * dy;
  if (Math.abs(mean - expected) / expected > 0.1) {
    throw new Error(`White noise NPS ${mean} differs from ${expected}`);
  }
  assertNear(result.integratedVariance, result.roiVariance);
});

Deno.test("metric inputs are validated", () => {
  if (!Number.isNaN(psnr(new Float32Array(1), new Float32Array(2)))) {
    throw new Error("PSNR accepted different lengths");
  }
  if (!Number.isNaN(ssim(new Float32Array(4), new Float32Array(4), 2, 2))) {
    throw new Error("SSIM accepted a grid smaller than its window");
  }
});

Deno.test("1024 pixel grid matches scikit-image without resizing", () => {
  const width = 1024;
  const reference = new Float32Array(width * width);
  const candidate = new Float32Array(width * width);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      reference[index] = (x + y) % 256;
      candidate[index] = reference[index] + 1;
    }
  }
  assertNear(
    psnr(reference, candidate, { dataRange: 255 }),
    fixtures.native1024.psnr,
  );
  assertNear(
    ssim(reference, candidate, width, width, { dataRange: 255 }),
    fixtures.native1024.ssim,
  );
});
