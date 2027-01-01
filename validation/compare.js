import {
  differenceMetrics,
  npsEnsemble,
  psnr,
  roiContrastMetrics,
  ssim,
} from "../assets/js/metrics.js";

const [bundleDir, reportPath] = Deno.args;
if (!bundleDir || !reportPath) {
  throw new Error(
    "Usage: deno run --allow-read --allow-write validation/compare.js BUNDLE_DIR REPORT_PATH",
  );
}

const bundle = JSON.parse(
  await Deno.readTextFile(`${bundleDir}/reference.json`),
);
const { manifest, shape, expected, hashes, versions } = bundle;
const [height, width] = shape;
const measurements = {};
const errors = {};

async function sourceHash(path) {
  const bytes = await Deno.readFile(path);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function loadImage(name) {
  const bytes = await Deno.readFile(`${bundleDir}/${name}.f32`);
  const data = new Float32Array(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength / 4,
  );
  if (data.length !== width * height) {
    throw new Error(`Invalid image dimensions for ${name}`);
  }
  return data;
}

function extractRoi(image, [x, y, roiWidth, roiHeight]) {
  const output = new Float32Array(roiWidth * roiHeight);
  for (let row = 0; row < roiHeight; row++) {
    output.set(
      image.subarray((y + row) * width + x, (y + row) * width + x + roiWidth),
      row * roiWidth,
    );
  }
  return output;
}

function extractPatches(image) {
  return manifest.npsPatches.map(([x, y]) =>
    extractRoi(image, [x, y, manifest.npsSize, manifest.npsSize])
  );
}

function recordError(metric, actual, reference) {
  const absolute = Math.abs(actual - reference);
  if (
    !Number.isFinite(absolute) ||
    absolute > 1e-5 * Math.max(1, Math.abs(reference))
  ) throw new Error(`${metric} outside tolerance: ${actual} vs ${reference}`);
  const relative = absolute / Math.max(Math.abs(reference), 1e-12);
  const previous = errors[metric] ?? { absolute: 0, relative: 0 };
  errors[metric] = {
    absolute: Math.max(previous.absolute, absolute),
    relative: Math.max(previous.relative, relative),
  };
}

function compare(name, actual, reference) {
  for (
    const metric of [
      "psnr",
      "ssim",
      "mae",
      "rmse",
      "maxErr",
      "cnr",
      "snr",
      "cv",
      "nsd",
    ]
  ) {
    recordError(metric, actual[metric], reference[metric]);
  }
  for (
    const metric of ["integratedVariance", "roiVariance", "weightedVariance"]
  ) {
    recordError(`nps.${metric}`, actual.nps[metric], reference.nps[metric]);
  }
  for (let index = 0; index < reference.nps.radial.length; index++) {
    recordError(
      "nps.radial",
      actual.nps.radial[index],
      reference.nps.radial[index],
    );
  }
  measurements[name] = actual;
}

const reference = await loadImage(manifest.reference);
for (const name of manifest.candidates) {
  const candidate = await loadImage(name);
  const difference = differenceMetrics(candidate, reference);
  const contrast = roiContrastMetrics(
    extractRoi(candidate, manifest.signalRoi),
    extractRoi(candidate, manifest.backgroundRoi),
  );
  const spectrum = npsEnsemble(
    extractPatches(candidate),
    manifest.npsSize,
    ...manifest.pixelSpacing,
    { hann: true, detrend: "mean" },
  );
  compare(name, {
    psnr: psnr(candidate, reference, { dataRange: manifest.dataRange }),
    ssim: ssim(candidate, reference, width, height, {
      dataRange: manifest.dataRange,
    }),
    ...difference,
    cnr: contrast.cnr,
    snr: contrast.snr,
    cv: contrast.cv,
    nsd: contrast.nsd,
    nps: {
      integratedVariance: spectrum.integratedVariance,
      roiVariance: spectrum.roiVariance,
      weightedVariance: spectrum.weightedVariance,
      radial: Array.from(spectrum.nps),
    },
  }, expected[name]);
}

const format = (value) => Number(value).toExponential(3);
const lines = [
  "# Validation on bundled reconstruction examples",
  "",
  "This report compares the toolbox metric implementation with independent NumPy and scikit-image calculations on the repository's example images. It is an internal agreement check, not validation on a public CT collection. Regenerate it with `make validate`.",
  "",
  `Image size: ${width} x ${height} native pixels. Reference: ${manifest.reference}. Pixel spacing for NPS: ${
    manifest.pixelSpacing.join(" x ")
  } mm. Data range for PSNR and SSIM: ${manifest.dataRange}.`,
  `Signal ROI: ${manifest.signalRoi.join(", ")}. Background ROI: ${
    manifest.backgroundRoi.join(", ")
  }. NPS uses ${manifest.npsPatches.length} non-overlapping ${manifest.npsSize} x ${manifest.npsSize} patches with mean detrending and a Hann window.`,
  "",
  "## Agreement",
  "",
  "| Metric | Maximum absolute error | Maximum relative error |",
  "| --- | ---: | ---: |",
  ...Object.entries(errors).map(([metric, error]) =>
    `| ${metric} | ${format(error.absolute)} | ${format(error.relative)} |`
  ),
  "",
  "## Example method comparison",
  "",
  "| Image | PSNR (dB) | SSIM | CNR | SNR | NPS variance |",
  "| --- | ---: | ---: | ---: | ---: | ---: |",
  ...manifest.candidates.map((name) => {
    const result = measurements[name];
    return `| ${name} | ${result.psnr.toFixed(4)} | ${
      result.ssim.toFixed(6)
    } | ${result.cnr.toFixed(4)} | ${result.snr.toFixed(4)} | ${
      result.nps.integratedVariance.toFixed(4)
    } |`;
  }),
  "",
  "## Provenance",
  "",
  `Reference package versions: ${
    Object.entries(versions).map(([name, version]) => `${name} ${version}`)
      .join(", ")
  }.`,
  `Metric source SHA-256: ${await sourceHash("assets/js/metrics.js")}.`,
  `Reference script SHA-256: ${await sourceHash("validation/prepare.py")}.`,
  `Comparison script SHA-256: ${await sourceHash("validation/compare.js")}.`,
  "",
  "| Source image | SHA-256 |",
  "| --- | --- |",
  ...Object.entries(hashes).map(([name, hash]) => `| ${name} | ${hash} |`),
  "",
  "The reference calculations and toolbox calculations use the same decoded native luminance samples. SSIM uses a 7 x 7 uniform window, sample covariance and a cropped border. CNR and SNR use population standard deviation in the background ROI. NPS uses physical-area scaling, Hann power correction and four-patch ensemble averaging. These choices matter when comparing with ImageJ/Fiji or ImQuest defaults.",
  "",
];

await Deno.writeTextFile(
  reportPath,
  reportPath.endsWith(".json")
    ? JSON.stringify(measurements)
    : lines.join("\n"),
);
console.log(`Wrote ${reportPath}`);
