import {
  edgeTransfer,
  npsEnsemble,
  psnr,
  roiContrastMetrics,
  ssim,
  ssimMap,
} from "./metrics.js";
import {
  anchorScores,
  eligibleAnchors,
  GUARD_DEFAULTS,
  pairMargins,
  ROBUSTNESS_METRICS,
  searchMargins,
  summarizeAnchors,
  translationGrid,
} from "./roi-robustness.js";

export const ANALYSIS_VERSION = 1;

export const ANALYSIS_TYPES = {
  quality: {
    label: "PSNR / SSIM",
    roles: { roi: "optional" },
    needsReference: true,
    parameters: {
      dataRange: { mode: "reference", value: null },
      winSize: 7,
      K1: 0.01,
      K2: 0.03,
    },
  },
  "local-quality": {
    label: "Local SSIM map",
    roles: { roi: "optional" },
    needsReference: true,
    parameters: {
      dataRange: { mode: "reference", value: null },
      winSize: 7,
      K1: 0.01,
      K2: 0.03,
      threshold: 0.8,
    },
  },
  contrast: {
    label: "ROI contrast (CNR, SNR)",
    roles: { signal: "required", background: "required" },
    needsReference: false,
    parameters: {},
  },
  statistics: {
    label: "Histogram and statistics",
    roles: { roi: "optional" },
    needsReference: false,
    parameters: {
      bins: 64,
      range: { mode: "shared", min: null, max: null },
      channel: "value",
    },
  },
  profile: {
    label: "Line profile",
    roles: { line: "required" },
    needsReference: false,
    parameters: { thickness: 1 },
  },
  mtf: {
    label: "Edge MTF / disk TTF",
    roles: { roi: "required" },
    needsReference: false,
    parameters: { axis: "x", frequencyUnit: "mm" },
  },
  nps: {
    label: "Noise power spectrum",
    roles: { rois: "list" },
    needsReference: false,
    parameters: {
      size: 32,
      detrend: "mean",
      hann: false,
      pool: false,
      pixelSpacing: null,
      frequencyUnit: "mm",
    },
  },
  difference: {
    label: "Difference",
    roles: { roi: "optional" },
    needsReference: true,
    parameters: { mode: "absolute", gain: 1, colormap: "magma" },
  },
  zoom: {
    label: "Zoom",
    roles: { region: "required" },
    needsReference: false,
    parameters: { factor: 4 },
  },
  "roi-robustness": {
    label: "ROI robustness",
    roles: { roi: "optional" },
    needsReference: true,
    parameters: {
      metric: "ssim",
      dataRange: { mode: "reference", value: null },
      winSize: 7,
      K1: 0.01,
      K2: 0.03,
      radius: 8,
      tolerance: 1e-6,
      guardBand: null,
      grid: {
        side: 64,
        stride: 32,
        maxAnchors: 8,
        minimumFraction: 0.95,
        lower: null,
        upper: null,
      },
    },
  },
};

ANALYSIS_TYPES["masked-statistics"] = {
  ...ANALYSIS_TYPES.statistics,
  needsReference: true,
  label: "Mask statistics",
};

export function defaultParameters(type) {
  return structuredClone(ANALYSIS_TYPES[type].parameters);
}

export function withDefaults(type, parameters = {}) {
  const defaults = defaultParameters(type);
  const merged = { ...defaults, ...parameters };
  for (const [key, value] of Object.entries(defaults)) {
    if (
      value && typeof value === "object" && !Array.isArray(value) &&
      parameters[key] && typeof parameters[key] === "object"
    ) {
      merged[key] = { ...value, ...parameters[key] };
    }
  }
  return merged;
}

function pointInPolygon(px, py, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (
      (yi > py) !== (yj > py) &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

export function selectionBounds(selection) {
  if (selection.shape === "polygon") {
    const xs = selection.points.map((point) => point[0]);
    const ys = selection.points.map((point) => point[1]);
    return {
      left: Math.min(...xs),
      top: Math.min(...ys),
      right: Math.max(...xs),
      bottom: Math.max(...ys),
    };
  }
  if (selection.shape === "line") {
    return {
      left: Math.min(selection.x0, selection.x1),
      top: Math.min(selection.y0, selection.y1),
      right: Math.max(selection.x0, selection.x1),
      bottom: Math.max(selection.y0, selection.y1),
    };
  }
  return {
    left: selection.x,
    top: selection.y,
    right: selection.x + selection.w,
    bottom: selection.y + selection.h,
  };
}

/**
 * A pixel (i, j) belongs to an area selection when its centre (i + 0.5,
 * j + 0.5) lies inside the shape. Rectangles are half-open.
 */
export function rasterize(selection, width, height) {
  if (!selection || selection.shape === "line") {
    throw new Error("Only rect, ellipse and polygon selections have an area.");
  }
  const bounds = selectionBounds(selection);
  const x0 = Math.max(0, Math.floor(bounds.left));
  const y0 = Math.max(0, Math.floor(bounds.top));
  const x1 = Math.min(width, Math.ceil(bounds.right));
  const y1 = Math.min(height, Math.ceil(bounds.bottom));
  const w = Math.max(0, x1 - x0);
  const h = Math.max(0, y1 - y0);
  const mask = new Uint8Array(w * h);
  let inside;
  if (selection.shape === "rect") {
    const right = selection.x + selection.w;
    const bottom = selection.y + selection.h;
    inside = (px, py) =>
      px >= selection.x && px < right && py >= selection.y && py < bottom;
  } else if (selection.shape === "ellipse") {
    const a = selection.w / 2;
    const b = selection.h / 2;
    const cx = selection.x + a;
    const cy = selection.y + b;
    inside = (px, py) => {
      if (!(a > 0) || !(b > 0)) return false;
      const dx = (px - cx) / a;
      const dy = (py - cy) / b;
      return dx * dx + dy * dy <= 1;
    };
  } else if (selection.shape === "polygon") {
    inside = (px, py) => pointInPolygon(px, py, selection.points);
  } else {
    throw new Error(`Unknown selection shape: ${selection.shape}.`);
  }
  let count = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (inside(x0 + x + 0.5, y0 + y + 0.5)) {
        mask[y * w + x] = 1;
        count++;
      }
    }
  }
  return { x0, y0, w, h, mask, count };
}

export function maskedValues(data, width, raster) {
  const values = [];
  let excluded = 0;
  for (let y = 0; y < raster.h; y++) {
    for (let x = 0; x < raster.w; x++) {
      if (!raster.mask[y * raster.w + x]) continue;
      const value = data[(raster.y0 + y) * width + raster.x0 + x];
      if (Number.isFinite(value)) values.push(value);
      else excluded++;
    }
  }
  return { values: Float64Array.from(values), excluded };
}

export function crop(data, width, x0, y0, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    out.set(
      data.subarray((y0 + y) * width + x0, (y0 + y) * width + x0 + w),
      y * w,
    );
  }
  return out;
}

function bilinear(data, width, height, x, y) {
  const ix = Math.min(width - 1, Math.max(0, x - 0.5));
  const iy = Math.min(height - 1, Math.max(0, y - 0.5));
  const x0 = Math.floor(ix);
  const y0 = Math.floor(iy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = ix - x0;
  const fy = iy - y0;
  return data[y0 * width + x0] * (1 - fx) * (1 - fy) +
    data[y0 * width + x1] * fx * (1 - fy) +
    data[y1 * width + x0] * (1 - fx) * fy +
    data[y1 * width + x1] * fx * fy;
}

/**
 * Samples round(length) + 1 points from (x0, y0) to (x1, y1) with bilinear
 * interpolation between pixel centres. A thickness of t averages t parallel
 * samples spaced one pixel apart across the line.
 */
export function sampleProfile(data, width, height, line, thickness = 1) {
  const dx = line.x1 - line.x0;
  const dy = line.y1 - line.y0;
  const length = Math.hypot(dx, dy);
  const count = Math.max(2, Math.round(length) + 1);
  const nx = length > 0 ? dx / length : 1;
  const ny = length > 0 ? dy / length : 0;
  const values = new Float64Array(count);
  const distance = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const cx = line.x0 + dx * t;
    const cy = line.y0 + dy * t;
    let sum = 0;
    for (let k = 0; k < thickness; k++) {
      const offset = k - (thickness - 1) / 2;
      sum += bilinear(data, width, height, cx - ny * offset, cy + nx * offset);
    }
    values[i] = sum / thickness;
    distance[i] = length * t;
  }
  return { values, distance, length };
}

export const CHANNELS = ["value", "red", "green", "blue"];

/**
 * Pixel plane for a histogram channel. Greyscale images carry no colour
 * planes, so every channel of theirs is the measured value.
 */
export function channelData(image, channel) {
  return channel === "value" ? image.data : image.channels?.[channel] ??
    image.data;
}

function linspace(start, stop, count) {
  const step = (stop - start) / (count - 1);
  const out = new Float64Array(count);
  for (let i = 0; i < count; i++) out[i] = start + i * step;
  out[count - 1] = stop;
  return out;
}

/** Equal-width histogram with NumPy semantics: out-of-range values are ignored and the last bin is closed. */
export function histogram(values, bins, min, max) {
  const counts = new Float64Array(bins);
  const edges = linspace(min, max, bins + 1);
  const norm = bins / (max - min);
  for (const value of values) {
    if (!(value >= min && value <= max)) continue;
    let index = Math.floor((value - min) * norm);
    if (index === bins) index--;
    if (value < edges[index]) index--;
    else if (index !== bins - 1 && value >= edges[index + 1]) index++;
    counts[index]++;
  }
  return { counts: Array.from(counts), edges: Array.from(edges) };
}

function summary(values) {
  if (!values.length) {
    return { n: 0, mean: NaN, std: NaN, min: NaN, max: NaN };
  }
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    sum += value;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const mean = sum / values.length;
  let squares = 0;
  for (const value of values) squares += (value - mean) ** 2;
  return {
    n: values.length,
    mean,
    std: Math.sqrt(squares / values.length),
    min,
    max,
  };
}

function finiteRange(data) {
  let min = Infinity;
  let max = -Infinity;
  for (const value of data) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return Number.isFinite(min) ? { min, max } : null;
}

export function resolveDataRange(setting, reference, candidate) {
  if (setting.mode === "fixed") return setting.value;
  const referenceRange = finiteRange(reference);
  if (!referenceRange) return NaN;
  if (setting.mode === "pair") {
    const candidateRange = finiteRange(candidate) ?? referenceRange;
    return Math.max(referenceRange.max, candidateRange.max) -
      Math.min(referenceRange.min, candidateRange.min);
  }
  return referenceRange.max - referenceRange.min;
}

class InvalidAnalysis extends Error {}

function invalid(message) {
  throw new InvalidAnalysis(message);
}

function sameSpacing(a, b) {
  if (!a || !b) return true;
  const close = (u, v) => Math.abs(u - v) <= 1e-6 * Math.max(1, Math.abs(u));
  return close(a.row, b.row) && close(a.column, b.column);
}

export function checkCompatible(images) {
  const [first, ...rest] = images;
  for (const image of rest) {
    if (image.width !== first.width || image.height !== first.height) {
      invalid(
        `${image.name} is ${image.width}×${image.height} but ${first.name} is ${first.width}×${first.height}. Register or resample them first.`,
      );
    }
    if (!sameSpacing(image.pixelSpacing, first.pixelSpacing)) {
      invalid(
        `${image.name} and ${first.name} have different pixel spacing. Register or resample them first.`,
      );
    }
  }
}

function areaSelection(selections, id, role, required) {
  if (!id) {
    if (required) invalid(`Choose a selection for ${role}.`);
    return null;
  }
  const selection = selections.get(id);
  if (!selection) invalid(`Selection ${id} for ${role} does not exist.`);
  if (selection.shape === "line") {
    invalid(`${selection.name} is a line; ${role} needs an area.`);
  }
  return selection;
}

function qualityFor(image, reference, selection, parameters) {
  const dataRange = resolveDataRange(
    parameters.dataRange,
    reference.data,
    image.data,
  );
  if (!(dataRange > 0)) invalid("The PSNR/SSIM data range must be positive.");
  const options = {
    dataRange,
    winSize: parameters.winSize,
    K1: parameters.K1,
    K2: parameters.K2,
  };
  const result = {
    dataRange,
    psnr: psnr(image.data, reference.data, options),
    ssim: ssim(image.data, reference.data, image.width, image.height, options),
    roiPsnr: null,
    roiSsim: null,
  };
  if (selection) {
    const raster = rasterize(selection, image.width, image.height);
    const a = [];
    const b = [];
    for (let y = 0; y < raster.h; y++) {
      for (let x = 0; x < raster.w; x++) {
        if (!raster.mask[y * raster.w + x]) continue;
        const index = (raster.y0 + y) * image.width + raster.x0 + x;
        a.push(image.data[index]);
        b.push(reference.data[index]);
      }
    }
    result.roiPsnr = psnr(Float64Array.from(a), Float64Array.from(b), options);
    if (selection.shape === "rect") {
      result.roiSsim = ssim(
        crop(image.data, image.width, raster.x0, raster.y0, raster.w, raster.h),
        crop(
          reference.data,
          image.width,
          raster.x0,
          raster.y0,
          raster.w,
          raster.h,
        ),
        raster.w,
        raster.h,
        options,
      );
    }
  }
  return result;
}

function localQualityFor(image, reference, roi, parameters) {
  const dataRange = resolveDataRange(
    parameters.dataRange,
    reference.data,
    image.data,
  );
  if (!Number.isFinite(dataRange) || !(dataRange > 0)) {
    invalid("The SSIM data range must be finite and positive.");
  }
  const raster = roi ? rasterize(roi, image.width, image.height) : {
    x0: 0,
    y0: 0,
    w: image.width,
    h: image.height,
    mask: null,
  };
  const { x0, y0, w, h, mask } = raster;
  if (w < parameters.winSize || h < parameters.winSize) {
    return {
      summary: {
        error: "No complete SSIM window fits inside the image or ROI.",
      },
    };
  }
  const a = crop(image.data, image.width, x0, y0, w, h);
  const b = crop(reference.data, reference.width, x0, y0, w, h);
  if (mask) {
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) a[i] = b[i] = NaN;
    }
  }
  const values = ssimMap(a, b, w, h, { ...parameters, dataRange });
  const scores = [];
  let worstIndex = -1;
  let below = 0;
  for (let i = 0; i < values.length; i++) {
    const score = values[i];
    if (!Number.isFinite(score)) continue;
    scores.push(score);
    if (worstIndex < 0 || score < values[worstIndex]) worstIndex = i;
    if (score < parameters.threshold) below++;
  }
  if (!scores.length) {
    return {
      summary: {
        error:
          "No finite SSIM windows remain. Check the ROI size and image padding.",
      },
    };
  }
  const stats = summary(scores);
  scores.sort((a, b) => a - b);
  const rank = 0.05 * (scores.length - 1);
  const lower = Math.floor(rank);
  const p05 = scores[lower] +
    (scores[Math.ceil(rank)] - scores[lower]) * (rank - lower);
  const tailCount = Math.max(1, Math.ceil(scores.length * 0.05));
  let tailSum = 0;
  for (let i = 0; i < tailCount; i++) tailSum += scores[i];
  return {
    summary: {
      dataRange,
      ...stats,
      p05,
      lowerTailMean: tailSum / tailCount,
      belowThresholdPercent: 100 * below / scores.length,
      worstX: x0 + worstIndex % w + 0.5,
      worstY: y0 + Math.floor(worstIndex / w) + 0.5,
    },
    map: { x0, y0, width: w, height: h, values },
  };
}

function differenceFor(image, reference, selection) {
  const raster = selection
    ? rasterize(selection, image.width, image.height)
    : { x0: 0, y0: 0, w: image.width, h: image.height, mask: null };
  let n = 0;
  let excluded = 0;
  let sum = 0;
  let sumAbs = 0;
  let sumSq = 0;
  let maxErr = 0;
  for (let y = 0; y < raster.h; y++) {
    for (let x = 0; x < raster.w; x++) {
      if (raster.mask && !raster.mask[y * raster.w + x]) continue;
      const index = (raster.y0 + y) * image.width + raster.x0 + x;
      const delta = image.data[index] - reference.data[index];
      if (!Number.isFinite(delta)) {
        excluded++;
        continue;
      }
      n++;
      sum += delta;
      sumAbs += Math.abs(delta);
      sumSq += delta * delta;
      maxErr = Math.max(maxErr, Math.abs(delta));
    }
  }
  return {
    n,
    excluded,
    meanSigned: n ? sum / n : NaN,
    mae: n ? sumAbs / n : NaN,
    rmse: n ? Math.sqrt(sumSq / n) : NaN,
    maxErr: n ? maxErr : NaN,
  };
}

export function extractPatches(image, selection, size) {
  const raster = rasterize(selection, image.width, image.height);
  const patches = [];
  for (let y = 0; y + size <= raster.h; y += size) {
    for (let x = 0; x + size <= raster.w; x += size) {
      const patch = new Float64Array(size * size);
      let valid = true;
      for (let yy = 0; yy < size && valid; yy++) {
        for (let xx = 0; xx < size; xx++) {
          const value =
            image.data[(raster.y0 + y + yy) * image.width + raster.x0 + x + xx];
          if (
            !raster.mask[(y + yy) * raster.w + x + xx] ||
            !Number.isFinite(value)
          ) {
            valid = false;
            break;
          }
          patch[yy * size + xx] = value;
        }
      }
      if (valid) patches.push(patch);
    }
  }
  return patches;
}

function npsSummary(spectrum) {
  return {
    roiCount: spectrum.roiCount,
    frequency: spectrum.freq,
    nps: spectrum.nps,
    roiVariance: spectrum.roiVariance,
    weightedVariance: spectrum.weightedVariance,
    integratedVariance: spectrum.integratedVariance,
    noiseMagnitude: spectrum.noiseMagnitude,
    peakFrequency: spectrum.peakFrequency,
    averageFrequency: spectrum.averageFrequency,
  };
}

function spacingFor(image, parameters) {
  if (parameters.frequencyUnit === "pixel") return { row: 1, column: 1 };
  const spacing = parameters.pixelSpacing ?? image.pixelSpacing;
  if (!spacing || !(spacing.row > 0) || !(spacing.column > 0)) {
    invalid(
      `${image.name} has no pixel spacing. Enter it in the NPS parameters.`,
    );
  }
  return spacing;
}

function validateSsimParameters(parameters) {
  if (
    !Number.isInteger(parameters.winSize) || parameters.winSize < 3 ||
    parameters.winSize % 2 === 0
  ) {
    invalid("SSIM window must be an odd integer of at least 3 pixels.");
  }
  if (
    ![parameters.K1, parameters.K2].every((value) =>
      Number.isFinite(value) && value > 0
    )
  ) {
    invalid("SSIM stability constants must be finite and positive.");
  }
  if (!["reference", "pair", "fixed"].includes(parameters.dataRange?.mode)) {
    invalid("Unknown SSIM data range mode.");
  }
}

/** Pixel rectangle covered by a rectangle selection, from its rasterized mask. */
function selectionRect(selection, width, height) {
  if (selection.shape !== "rect") {
    invalid("ROI robustness moves a rectangle; choose a rectangle ROI.");
  }
  const raster = rasterize(selection, width, height);
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < raster.h; y++) {
    for (let x = 0; x < raster.w; x++) {
      if (!raster.mask[y * raster.w + x]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) invalid("The ROI contains no pixels.");
  return {
    x: raster.x0 + x0,
    y: raster.y0 + y0,
    w: x1 - x0 + 1,
    h: y1 - y0 + 1,
  };
}

function robustnessAnchors(images, reference, roi, parameters) {
  const { width, height } = reference;
  const radius = parameters.radius;
  if (roi) {
    const rect = selectionRect(roi, width, height);
    if (
      rect.x - radius < 0 || rect.y - radius < 0 ||
      rect.x + rect.w + radius > width || rect.y + rect.h + radius > height
    ) {
      invalid("The ROI moved by the search radius must stay inside the image.");
    }
    return { mode: "selection", anchors: [rect], eligibleAnchors: null };
  }
  const grid = parameters.grid;
  if (
    !Number.isInteger(grid.side) || grid.side < 1 ||
    !Number.isInteger(grid.stride) || grid.stride < 1 ||
    !Number.isInteger(grid.maxAnchors) || grid.maxAnchors < 1 ||
    !(grid.minimumFraction >= 0 && grid.minimumFraction <= 1)
  ) {
    invalid(
      "Grid scan needs integer side, stride and anchor count, and a fraction in [0, 1].",
    );
  }
  const { anchors, count } = eligibleAnchors(
    reference.data,
    images.map((image) => image.data),
    width,
    height,
    grid,
    radius,
  );
  return { mode: "grid", anchors, eligibleAnchors: count };
}

function psnrDb(mse, dataRange) {
  if (!Number.isFinite(mse)) return NaN;
  return mse === 0 ? Infinity : 10 * Math.log10((dataRange * dataRange) / mse);
}

function robustnessFor(images, reference, roi, parameters) {
  if (images.length !== 2) {
    invalid("Choose exactly two images to compare: A, then B.");
  }
  const metric = parameters.metric;
  if (!ROBUSTNESS_METRICS.includes(metric)) {
    invalid(`Unknown robustness metric ${metric}.`);
  }
  validateSsimParameters(parameters);
  const radius = parameters.radius;
  if (!Number.isInteger(radius) || radius < 0 || radius > 64) {
    invalid("Search radius must be an integer from 0 to 64 pixels.");
  }
  const tolerance = parameters.tolerance;
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    invalid("Tie tolerance must be finite and non-negative.");
  }
  const guardBand = parameters.guardBand ?? GUARD_DEFAULTS[metric];
  if (!Number.isFinite(guardBand) || guardBand < 0) {
    invalid("Guard band must be finite and non-negative.");
  }
  const dataRanges = images.map((image) =>
    resolveDataRange(parameters.dataRange, reference.data, image.data)
  );
  if (!dataRanges.every((range) => Number.isFinite(range) && range > 0)) {
    invalid("The data range must be finite and positive.");
  }
  const { mode, anchors, eligibleAnchors } = robustnessAnchors(
    images,
    reference,
    roi,
    parameters,
  );
  const minimum = metric === "psnr" ? 1 : parameters.winSize;
  if (anchors.some((anchor) => anchor.w < minimum || anchor.h < minimum)) {
    invalid("The ROI is smaller than the SSIM window.");
  }
  const offsets = translationGrid(radius);
  const origin = offsets.findIndex(([dx, dy]) => dx === 0 && dy === 0);
  const scores = images.map((image, index) =>
    anchorScores(
      image.data,
      reference.data,
      reference.width,
      reference.height,
      anchors,
      offsets,
      metric,
      {
        dataRange: dataRanges[index],
        winSize: parameters.winSize,
        K1: parameters.K1,
        K2: parameters.K2,
      },
    )
  );
  const margins = pairMargins(scores[0], scores[1], metric);
  const display = (value, index) =>
    metric === "psnr" ? psnrDb(value, dataRanges[index]) : value;
  const records = anchors.map((anchor, a) => {
    const result = searchMargins(margins[a], offsets, tolerance, guardBand);
    const witness = result.status === "reversed"
      ? offsets.findIndex(([dx, dy]) => dx === result.dx && dy === result.dy)
      : -1;
    return {
      ...anchor,
      ...result,
      scoreA: display(scores[0][a][origin], 0),
      scoreB: display(scores[1][a][origin], 1),
      witnessScoreA: witness < 0 ? null : display(scores[0][a][witness], 0),
      witnessScoreB: witness < 0 ? null : display(scores[1][a][witness], 1),
      margins: margins[a],
    };
  });
  return {
    metric,
    mode,
    searchRadius: radius,
    tolerance,
    guardBand,
    dataRange: dataRanges,
    eligibleAnchors,
    anchors: records,
    summary: summarizeAnchors(records),
  };
}

function diskProfile(image, roi, unit) {
  if (roi.shape !== "ellipse" || roi.w !== roi.h || roi.w < 16) {
    invalid("Fit a circular ellipse at least 16 pixels across to the insert.");
  }
  const spacing = unit === "pixel" ? 1 : image.pixelSpacing?.column;
  if (!(spacing > 0) || unit === "mm" && image.pixelSpacing.row !== spacing) {
    invalid(
      "Disk TTF requires square pixels with known spacing or cycles/pixel.",
    );
  }
  const radius = roi.w / 2, cx = roi.x + radius, cy = roi.y + radius;
  const half = Math.floor(radius / 2), outer = radius + half;
  if (
    cx < outer || cy < outer || image.width - cx < outer ||
    image.height - cy < outer
  ) invalid("The disk and its surrounding ring must fit inside the image.");
  const values = new Float64Array(2 * half);
  const counts = new Uint32Array(values.length);
  for (let y = Math.floor(cy - outer); y < cy + outer; y++) {
    for (let x = Math.floor(cx - outer); x < cx + outer; x++) {
      const dx = x + .5 - cx, dy = y + .5 - cy;
      const bin = Math.floor(Math.sqrt(dx * dx + dy * dy) - radius + half);
      if (bin >= 0 && bin < values.length) {
        values[bin] += image.data[y * image.width + x];
        counts[bin]++;
      }
    }
  }
  return checkedTransfer(values.map((sum, i) => sum / counts[i]), spacing);
}

function measureEdge(image, roi, parameters) {
  const { axis, frequencyUnit } = parameters;
  if (
    !["x", "y", "radial"].includes(axis) ||
    !["mm", "pixel"].includes(frequencyUnit)
  ) {
    invalid("Unknown edge axis or frequency unit.");
  }
  if (axis === "radial") return diskProfile(image, roi, frequencyUnit);
  if (roi.shape !== "rect") {
    invalid("Choose a rectangle covering a straight edge.");
  }
  const { x, y, w, h } = selectionRect(roi, image.width, image.height);
  const vertical = axis === "x";
  const spacing = frequencyUnit === "pixel"
    ? 1
    : image.pixelSpacing?.[vertical ? "column" : "row"];
  if (!(spacing > 0)) invalid("Enter pixel spacing or choose cycles/pixel.");
  const size = vertical ? w : h, lines = vertical ? h : w;
  if (size < 8 || lines < 2) {
    invalid("Use at least 8 samples across the edge and 2 along it.");
  }
  const profile = new Float64Array(size);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      profile[vertical ? i : j] += image.data[(y + j) * image.width + x + i];
    }
  }
  for (let i = 0; i < size; i++) profile[i] /= lines;
  return checkedTransfer(profile, spacing);
}

function checkedTransfer(profile, spacing) {
  if (!profile.every(Number.isFinite) || profile[0] === profile.at(-1)) {
    invalid("The edge must be finite and have different endpoint means.");
  }
  return edgeTransfer(profile, spacing);
}

const RUNNERS = {
  mtf({ images, selections, bindings, parameters }) {
    const roi = areaSelection(selections, bindings.roi, "roi", true);
    return {
      perImage: Object.fromEntries(
        images.map((image) => [image.id, measureEdge(image, roi, parameters)]),
      ),
    };
  },
  "local-quality"(
    { images, reference, selections, bindings, parameters, includeMaps },
  ) {
    const roi = areaSelection(selections, bindings.roi, "roi", false);
    if (
      !Number.isInteger(parameters.winSize) || parameters.winSize < 3 ||
      parameters.winSize % 2 === 0
    ) {
      invalid("SSIM window must be an odd integer of at least 3 pixels.");
    }
    if (
      !Number.isFinite(parameters.threshold) || parameters.threshold < -1 ||
      parameters.threshold > 1
    ) {
      invalid("SSIM threshold must be between -1 and 1.");
    }
    if (
      ![parameters.K1, parameters.K2].every((value) =>
        Number.isFinite(value) && value > 0
      )
    ) {
      invalid("SSIM stability constants must be finite and positive.");
    }
    if (!["reference", "pair", "fixed"].includes(parameters.dataRange?.mode)) {
      invalid("Unknown SSIM data range mode.");
    }
    const perImage = {};
    const maps = {};
    for (const image of images) {
      const result = localQualityFor(image, reference, roi, parameters);
      perImage[image.id] = result.summary;
      if (includeMaps && result.map) maps[image.id] = result.map;
    }
    return { perImage, ...(includeMaps ? { maps } : {}) };
  },
  quality({ images, reference, selections, bindings, parameters }) {
    const roi = areaSelection(selections, bindings.roi, "roi", false);
    return {
      perImage: Object.fromEntries(images.map((image) => [
        image.id,
        qualityFor(image, reference, roi, parameters),
      ])),
    };
  },
  contrast({ images, selections, bindings }) {
    const signal = areaSelection(selections, bindings.signal, "signal", true);
    const background = areaSelection(
      selections,
      bindings.background,
      "background",
      true,
    );
    return {
      perImage: Object.fromEntries(images.map((image) => {
        const s = maskedValues(
          image.data,
          image.width,
          rasterize(signal, image.width, image.height),
        );
        const b = maskedValues(
          image.data,
          image.width,
          rasterize(background, image.width, image.height),
        );
        return [image.id, {
          ...roiContrastMetrics(s.values, b.values),
          nSignal: s.values.length,
          nBackground: b.values.length,
          excluded: s.excluded + b.excluded,
        }];
      })),
    };
  },
  "masked-statistics"(options) {
    if (options.images.includes(options.reference)) {
      invalid("Exclude the mask from measured images.");
    }
    return RUNNERS.statistics(options);
  },
  statistics({ images, reference, selections, bindings, parameters }) {
    const roi = areaSelection(selections, bindings.roi, "roi", false);
    const channel = parameters.channel ?? "value";
    if (!CHANNELS.includes(channel)) {
      invalid(`Unknown histogram channel ${channel}.`);
    }
    const samples = images.map((image) => {
      const raster = roi ? rasterize(roi, image.width, image.height) : {
        x0: 0,
        y0: 0,
        w: image.width,
        h: image.height,
        mask: new Uint8Array(image.width * image.height).fill(1),
      };
      if (reference) {
        for (let y = 0; y < raster.h; y++) {
          for (let x = 0; x < raster.w; x++) {
            const value =
              reference.data[(y + raster.y0) * image.width + x + raster.x0];
            if (!Number.isFinite(value) || value === 0) {
              raster.mask[y * raster.w + x] = 0;
            }
          }
        }
      }
      return maskedValues(channelData(image, channel), image.width, raster);
    });
    let { min, max } = parameters.range;
    if (parameters.range.mode !== "fixed") {
      min = Infinity;
      max = -Infinity;
      for (const { values } of samples) {
        for (const value of values) {
          if (value < min) min = value;
          if (value > max) max = value;
        }
      }
      if (!Number.isFinite(min)) invalid("The selection has no finite pixels.");
      if (min === max) {
        min -= 0.5;
        max += 0.5;
      }
    }
    if (!(max > min)) invalid("The histogram range must have max above min.");
    const bins = parameters.bins;
    if (!Number.isInteger(bins) || bins < 1) {
      invalid("Histogram bins must be a positive integer.");
    }
    return {
      range: { min, max },
      perImage: Object.fromEntries(images.map((image, index) => {
        const { counts, edges } = histogram(
          samples[index].values,
          bins,
          min,
          max,
        );
        return [image.id, {
          ...summary(samples[index].values),
          excluded: samples[index].excluded,
          counts,
          edges,
        }];
      })),
    };
  },
  profile({ images, selections, bindings, parameters }) {
    const line = selections.get(bindings.line);
    if (!line || line.shape !== "line") invalid("Choose a line selection.");
    const thickness = parameters.thickness;
    if (!Number.isInteger(thickness) || thickness < 1) {
      invalid("Profile thickness must be a positive integer.");
    }
    let axis = null;
    const perImage = {};
    for (const image of images) {
      const profile = sampleProfile(
        image.data,
        image.width,
        image.height,
        line,
        thickness,
      );
      if (!axis) {
        const spacing = image.pixelSpacing;
        const physical = spacing
          ? Math.hypot(
            (line.x1 - line.x0) * spacing.column,
            (line.y1 - line.y0) * spacing.row,
          )
          : null;
        axis = {
          distancePx: Array.from(profile.distance),
          distanceMm: physical === null
            ? null
            : Array.from(profile.distance, (d) =>
              profile.length > 0 ? (d / profile.length) * physical : 0),
        };
      }
      perImage[image.id] = { values: Array.from(profile.values) };
    }
    return { axis, perImage };
  },
  nps({ images, selections, bindings, parameters }) {
    if (!["mm", "pixel"].includes(parameters.frequencyUnit)) {
      invalid("NPS frequency unit must be mm or pixel.");
    }
    const ids = Array.isArray(bindings.rois)
      ? bindings.rois
      : bindings.rois
      ? [bindings.rois]
      : [];
    if (!ids.length) invalid("Choose at least one ROI for the NPS.");
    const rois = ids.map((id) => areaSelection(selections, id, "rois", true));
    const size = parameters.size;
    if (!Number.isInteger(size) || size < 2 || (size & (size - 1)) !== 0) {
      invalid("NPS patch size must be a power of two.");
    }
    const options = { detrend: parameters.detrend, hann: parameters.hann };
    const perImage = {};
    const pooledPatches = [];
    let pooledSpacing = null;
    for (const image of images) {
      const spacing = spacingFor(image, parameters);
      const patches = rois.flatMap((roi) => extractPatches(image, roi, size));
      if (!patches.length) {
        perImage[image.id] = {
          error: `No complete ${size}×${size} patch fits inside the ROIs.`,
        };
        continue;
      }
      if (pooledSpacing && !sameSpacing(pooledSpacing, spacing)) {
        invalid("Pooled NPS images must share pixel spacing.");
      }
      pooledSpacing = spacing;
      pooledPatches.push(...patches);
      perImage[image.id] = npsSummary(
        npsEnsemble(patches, size, spacing.column, spacing.row, options),
      );
    }
    const result = { perImage };
    if (parameters.pool && pooledPatches.length) {
      result.pooled = npsSummary(
        npsEnsemble(
          pooledPatches,
          size,
          pooledSpacing.column,
          pooledSpacing.row,
          options,
        ),
      );
    }
    return result;
  },
  difference({ images, reference, selections, bindings }) {
    const roi = areaSelection(selections, bindings.roi, "roi", false);
    return {
      perImage: Object.fromEntries(images.map((image) => [
        image.id,
        differenceFor(image, reference, roi),
      ])),
    };
  },
  zoom({ selections, bindings }) {
    areaSelection(selections, bindings.region, "region", true);
    return { perImage: {} };
  },
  "roi-robustness"({ images, reference, selections, bindings, parameters }) {
    const roi = areaSelection(selections, bindings.roi, "roi", false);
    return robustnessFor(images, reference, roi, parameters);
  },
};

/**
 * Runs one analysis.
 * @param {Object} analysis - Workspace analysis record
 * @param {Map<string, Object>} images - id to {id, name, width, height, data, pixelSpacing, unit}
 * @param {Map<string, Object>} selections - id to selection record
 * @param {Object} options - includeMaps requests transient Float64 map buffers for display
 * @returns {Object} results record with status ok or invalid
 */
export function runAnalysis(
  analysis,
  images,
  selections,
  { includeMaps = false } = {},
) {
  try {
    const spec = ANALYSIS_TYPES[analysis.type];
    if (!spec) invalid(`Unknown analysis type ${analysis.type}.`);
    const bound = analysis.images.map((id) => {
      const image = images.get(id);
      if (!image) invalid(`Image ${id} is not loaded.`);
      return image;
    });
    if (!bound.length) invalid("Choose at least one image.");
    let reference = null;
    if (spec.needsReference) {
      reference = images.get(analysis.reference);
      if (!reference) invalid("Choose a reference image.");
    }
    checkCompatible(reference ? [reference, ...bound] : bound);
    const output = RUNNERS[analysis.type]({
      images: bound,
      reference,
      selections,
      bindings: analysis.selections ?? {},
      parameters: withDefaults(analysis.type, analysis.parameters),
      includeMaps,
    });
    return { status: "ok", ...output };
  } catch (error) {
    if (error instanceof InvalidAnalysis) {
      return { status: "invalid", message: error.message };
    }
    throw error;
  }
}

/** Converts NaN to null and infinities to "inf" or "-inf" so results survive JSON. */
export function encodeNumbers(value) {
  if (typeof value === "number") {
    if (Number.isNaN(value)) return null;
    if (value === Infinity) return "inf";
    if (value === -Infinity) return "-inf";
    return value;
  }
  if (ArrayBuffer.isView(value)) return Array.from(value, encodeNumbers);
  if (Array.isArray(value)) return value.map(encodeNumbers);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encodeNumbers(item)]),
    );
  }
  return value;
}

export function decodeNumber(value) {
  if (value === null) return NaN;
  if (value === "inf") return Infinity;
  if (value === "-inf") return -Infinity;
  return value;
}
