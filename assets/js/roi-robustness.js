/**
 * ROI robustness audit: does a pairwise score comparison keep its order when
 * the shared ROI moves by a few pixels? Mirrors src/viz_toolbox/roi_robustness.py
 * operation by operation, so browser and Python margins agree to rounding.
 */
import { ssimMap } from "./metrics.js";

export const ROBUSTNESS_METRICS = ["ssim", "psnr", "ssim-lower-tail"];

/** Default guard bands around the tie tolerance, in metric units. */
export const GUARD_DEFAULTS = {
  ssim: 2e-7,
  psnr: 2e-5,
  "ssim-lower-tail": 2e-7,
};

/** Integer offsets (dx, dy) in row-major order: dy outer, dx inner. */
export function translationGrid(radius) {
  const offsets = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) offsets.push([dx, dy]);
  }
  return offsets;
}

/** Zero-padded summed-area table, summed down columns first like NumPy cumsum(0).cumsum(1). */
export function summedArea(values, width, height) {
  const stride = width + 1;
  const table = new Float64Array(stride * (height + 1));
  const columns = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      columns[x] += values[y * width + x];
      row += columns[x];
      table[(y + 1) * stride + x + 1] = row;
    }
  }
  return table;
}

function rectSum(table, width, x, y, w, h) {
  const stride = width + 1;
  return table[(y + h) * stride + x + w] - table[y * stride + x + w] -
    table[(y + h) * stride + x] + table[y * stride + x];
}

function indicator(length, test) {
  const out = new Float64Array(length);
  for (let i = 0; i < length; i++) out[i] = test(i) ? 1 : 0;
  return out;
}

/**
 * Candidate top-left corners on a stride grid whose every translated crop is
 * finite in all images and keeps at least minimumFraction of reference pixels
 * strictly inside (lower, upper). Scores are never consulted.
 */
export function eligibleAnchors(
  reference,
  candidates,
  width,
  height,
  grid,
  radius,
) {
  const { side, stride, maxAnchors, minimumFraction } = grid;
  const lower = grid.lower ?? -Infinity;
  const upper = grid.upper ?? Infinity;
  const arrays = [reference, ...candidates];
  const invalid = summedArea(
    indicator(
      reference.length,
      (i) => !arrays.every((a) => Number.isFinite(a[i])),
    ),
    width,
    height,
  );
  const unsaturated = summedArea(
    indicator(
      reference.length,
      (i) => reference[i] > lower && reference[i] < upper,
    ),
    width,
    height,
  );
  const offsets = translationGrid(radius);
  const selected = [];
  for (let y = radius; y <= height - side - radius; y += stride) {
    for (let x = radius; x <= width - side - radius; x += stride) {
      const ok = offsets.every(([dx, dy]) =>
        rectSum(invalid, width, x + dx, y + dy, side, side) === 0 &&
        rectSum(unsaturated, width, x + dx, y + dy, side, side) >=
          minimumFraction * side * side
      );
      if (ok) selected.push({ x, y, w: side, h: side });
    }
  }
  const count = selected.length;
  if (count <= maxAnchors) return { anchors: selected, count };
  // Same positions as numpy.linspace(0, count - 1, maxAnchors).astype(int).
  const step = (count - 1) / (maxAnchors - 1);
  const picked = [];
  for (let i = 0; i < maxAnchors; i++) {
    const last = maxAnchors > 1 && i === maxAnchors - 1;
    picked.push(selected[Math.trunc(last ? count - 1 : i * step || 0)]);
  }
  return { anchors: picked, count };
}

/** Higher-is-better PSNR margin of A over B from MSEs; two perfect matches tie. */
export function psnrMargin(mseA, mseB) {
  if (!(mseA >= 0) || !(mseB >= 0)) return NaN;
  if (mseA === 0 && mseB === 0) return 0;
  if (mseA === 0) return Infinity;
  if (mseB === 0) return -Infinity;
  return 10 * (Math.log10(mseB) - Math.log10(mseA));
}

/**
 * Tie-aware search for the smallest Chebyshev shift that reverses the order
 * at the origin. Ties of the minimal radius pick the smallest (dy, dx).
 */
export function searchMargins(margins, offsets, tolerance, guardBand = 0) {
  const origin = offsets.findIndex(([dx, dy]) => dx === 0 && dy === 0);
  const baselineMargin = margins[origin];
  const base = {
    baselineMargin,
    reversalRadius: null,
    dx: null,
    dy: null,
    witnessMargin: null,
  };
  if (margins.some(Number.isNaN)) {
    return {
      status: "invalid",
      ...base,
      minMargin: NaN,
      maxMargin: NaN,
      ambiguousOffsets: 0,
    };
  }
  const minMargin = Math.min(...margins);
  const maxMargin = Math.max(...margins);
  const ambiguousOffsets =
    margins.filter((m) =>
      Number.isFinite(m) && Math.abs(Math.abs(m) - tolerance) <= guardBand
    ).length;
  const extremes = { minMargin, maxMargin };
  if (guardBand > 0 && ambiguousOffsets) {
    return {
      status: "numerically_ambiguous",
      ...base,
      ...extremes,
      ambiguousOffsets,
    };
  }
  const sign = (baselineMargin > tolerance ? 1 : 0) -
    (baselineMargin < -tolerance ? 1 : 0);
  if (sign === 0) {
    return {
      status: "baseline_tie",
      ...base,
      ...extremes,
      ambiguousOffsets: 0,
    };
  }
  let best = -1;
  let bestRadius = Infinity;
  for (let i = 0; i < margins.length; i++) {
    if (!(margins[i] * sign < -tolerance)) continue;
    const [dx, dy] = offsets[i];
    const radius = Math.max(Math.abs(dx), Math.abs(dy));
    const better = radius < bestRadius || (radius === bestRadius && (
      dy < offsets[best][1] ||
      (dy === offsets[best][1] && dx < offsets[best][0])
    ));
    if (better) {
      best = i;
      bestRadius = radius;
    }
  }
  if (best < 0) {
    return {
      status: "none_within_search",
      ...base,
      ...extremes,
      ambiguousOffsets: 0,
    };
  }
  return {
    status: "reversed",
    baselineMargin,
    reversalRadius: bestRadius,
    dx: offsets[best][0],
    dy: offsets[best][1],
    witnessMargin: margins[best],
    ...extremes,
    ambiguousOffsets: 0,
  };
}

function lowerTailMean(values) {
  const sorted = Float64Array.from(values).sort();
  const count = Math.max(1, Math.ceil(sorted.length * 0.05));
  let sum = 0;
  for (let i = 0; i < count; i++) sum += sorted[i];
  return sum / count;
}

/**
 * ROI scores of one candidate at every offset of every anchor.
 * metric ssim: mean local SSIM over windows inside the ROI (prefix sums).
 * metric psnr: mean squared error over the ROI (prefix sums), returned as MSE.
 * metric ssim-lower-tail: mean of the lowest ceil(5%) windows inside the ROI.
 */
export function anchorScores(
  candidate,
  reference,
  width,
  height,
  anchors,
  offsets,
  metric,
  options,
) {
  const pad = (options.winSize - 1) >> 1;
  const scores = anchors.map(() => new Float64Array(offsets.length).fill(NaN));
  if (metric === "psnr") {
    const finite = indicator(
      candidate.length,
      (i) => Number.isFinite(candidate[i]) && Number.isFinite(reference[i]),
    );
    const delta = new Float64Array(candidate.length);
    for (let i = 0; i < delta.length; i++) {
      delta[i] = finite[i] ? candidate[i] - reference[i] : 0;
    }
    const errors = summedArea(delta.map((d) => d * d), width, height);
    const invalid = summedArea(finite.map((f) => 1 - f), width, height);
    anchors.forEach(({ w, h, x, y }, a) => {
      offsets.forEach(([dx, dy], o) => {
        const left = x + dx;
        const top = y + dy;
        if (rectSum(invalid, width, left, top, w, h) !== 0) return;
        let mse = rectSum(errors, width, left, top, w, h) / (w * h);
        if (mse < 1e-12) {
          let sum = 0;
          for (let yy = top; yy < top + h; yy++) {
            for (let xx = left; xx < left + w; xx++) {
              const d = delta[yy * width + xx];
              sum += d * d;
            }
          }
          mse = sum / (w * h);
        }
        scores[a][o] = mse;
      });
    });
    return scores;
  }
  const map = ssimMap(candidate, reference, width, height, options);
  if (metric === "ssim") {
    const finite = indicator(map.length, (i) => Number.isFinite(map[i]));
    const table = summedArea(
      map.map((value, i) => finite[i] ? value : 0),
      width,
      height,
    );
    const invalid = summedArea(finite.map((f) => 1 - f), width, height);
    anchors.forEach(({ w, h, x, y }, a) => {
      offsets.forEach(([dx, dy], o) => {
        const left = x + dx + pad;
        const top = y + dy + pad;
        const iw = w - 2 * pad;
        const ih = h - 2 * pad;
        if (rectSum(invalid, width, left, top, iw, ih) !== 0) return;
        scores[a][o] = rectSum(table, width, left, top, iw, ih) / (iw * ih);
      });
    });
    return scores;
  }
  anchors.forEach(({ w, h, x, y }, a) => {
    offsets.forEach(([dx, dy], o) => {
      const values = [];
      for (let yy = y + dy + pad; yy < y + dy + h - pad; yy++) {
        for (let xx = x + dx + pad; xx < x + dx + w - pad; xx++) {
          values.push(map[yy * width + xx]);
        }
      }
      if (values.every(Number.isFinite)) scores[a][o] = lowerTailMean(values);
    });
  });
  return scores;
}

/** Margins of A over B (higher is better) for each anchor and offset. */
export function pairMargins(scoresA, scoresB, metric) {
  return scoresA.map((row, a) =>
    Array.from(
      row,
      (value, o) =>
        metric === "psnr"
          ? psnrMargin(value, scoresB[a][o])
          : value - scoresB[a][o],
    )
  );
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Counts per status and the reversal share among eligible (non-tied, unambiguous) anchors. */
export function summarizeAnchors(anchors) {
  const count = (status) => anchors.filter((a) => a.status === status).length;
  const reversed = count("reversed");
  const stable = count("none_within_search");
  return {
    anchors: anchors.length,
    reversed,
    stable,
    ties: count("baseline_tie"),
    ambiguous: count("numerically_ambiguous"),
    invalid: count("invalid"),
    reversalPercent: reversed + stable
      ? 100 * reversed / (reversed + stable)
      : NaN,
    medianReversalRadius: median(
      anchors.filter((a) => a.status === "reversed").map((a) =>
        a.reversalRadius
      ),
    ),
  };
}
