/* ========== Metrics ========== */

/**
 * Calculate PSNR between two luminance arrays. Pixel pairs with a
 * nonfinite value (for example DICOM padding) are excluded.
 * @param {Float32Array} a
 * @param {Float32Array} b
 * @param {Object} options
 * @param {number} options.dataRange - Explicit input data range (scikit-image style)
 * @returns {number} PSNR in dB
 */
export function psnr(a, b, options = {}) {
  const dataRange = options.dataRange ?? 255;
  if (!a || !b || a.length === 0 || b.length === 0 || a.length !== b.length) {
    return NaN;
  }
  let n = 0;
  let mse = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    if (!Number.isFinite(d)) continue;
    mse += d * d;
    n++;
  }
  if (!n) return NaN;
  mse /= n;
  if (mse === 0) return Infinity;
  return 10 * Math.log10((dataRange * dataRange) / mse);
}

/**
 * Build summed-area table for fast windowed statistics
 * @param {Float32Array|Float64Array} arr
 * @param {number} width
 * @param {number} height
 * @returns {Float64Array}
 */
function integralImage(arr, width, height) {
  const stride = width + 1;
  const out = new Float64Array((height + 1) * stride);
  for (let y = 1; y <= height; y++) {
    let row = 0;
    const inRow = (y - 1) * width;
    const outRow = y * stride;
    const outPrev = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      row += arr[inRow + x - 1];
      out[outRow + x] = out[outPrev + x] + row;
    }
  }
  return out;
}

/**
 * Sum over [x0, x1) x [y0, y1) from summed-area table
 * @param {Float64Array} sat
 * @param {number} stride
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @returns {number}
 */
function satSum(sat, stride, x0, y0, x1, y1) {
  const a = sat[y0 * stride + x0];
  const b = sat[y0 * stride + x1];
  const c = sat[y1 * stride + x0];
  const d = sat[y1 * stride + x1];
  return d - b - c + a;
}

/**
 * Calculate SSIM between two luminance arrays (scikit-image default style).
 * Windows that contain a nonfinite pixel are excluded from the mean.
 * @param {Float32Array} a
 * @param {Float32Array} b
 * @param {number} width
 * @param {number} height
 * @param {Object} options
 * @param {number} options.dataRange - Explicit input data range
 * @param {number} options.winSize - Odd window size (default: 7)
 * @param {number} options.K1 - Stability constant K1 (default: 0.01)
 * @param {number} options.K2 - Stability constant K2 (default: 0.03)
 * @param {boolean} options.useSampleCovariance - Use N/(N-1) covariance normalization
 * @returns {number} SSIM value (negative values indicate dissimilar structure)
 */
export function ssim(a, b, width, height, options = {}) {
  return calculateSsim(a, b, width, height, options, false);
}

/** Native-pixel SSIM scores. Borders and windows with nonfinite pixels are NaN. */
export function ssimMap(a, b, width, height, options = {}) {
  return calculateSsim(a, b, width, height, options, true);
}

function calculateSsim(a, b, width, height, options, includeMap) {
  const dataRange = options.dataRange ?? 255;
  const winSize = options.winSize ?? 7;
  const K1 = options.K1 ?? 0.01;
  const K2 = options.K2 ?? 0.03;
  const useSampleCovariance = options.useSampleCovariance ?? true;

  if (!a || !b || a.length === 0 || b.length === 0 || a.length !== b.length) {
    return includeMap ? null : NaN;
  }
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width * height !== a.length
  ) {
    return includeMap ? null : NaN;
  }
  if (!Number.isInteger(winSize) || winSize < 1 || winSize % 2 === 0) {
    return includeMap ? null : NaN;
  }
  if (width < winSize || height < winSize) return includeMap ? null : NaN;

  const nPixels = winSize * winSize;
  const covNorm = useSampleCovariance && nPixels > 1
    ? nPixels / (nPixels - 1)
    : 1;
  const C1 = (K1 * dataRange) ** 2;
  const C2 = (K2 * dataRange) ** 2;
  const pad = (winSize - 1) >> 1;
  const stride = width + 1;

  const invalid = new Float64Array(a.length);
  let hasInvalid = false;
  if (!a.every(Number.isFinite) || !b.every(Number.isFinite)) {
    hasInvalid = true;
    const finiteA = new Float64Array(a.length);
    const finiteB = new Float64Array(b.length);
    for (let i = 0; i < a.length; i++) {
      const ok = Number.isFinite(a[i]) && Number.isFinite(b[i]);
      invalid[i] = ok ? 0 : 1;
      finiteA[i] = ok ? a[i] : 0;
      finiteB[i] = ok ? b[i] : 0;
    }
    a = finiteA;
    b = finiteB;
  }

  const a2 = new Float64Array(a.length);
  const b2 = new Float64Array(b.length);
  const ab = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    a2[i] = x * x;
    b2[i] = y * y;
    ab[i] = x * y;
  }
  const satInvalid = hasInvalid ? integralImage(invalid, width, height) : null;

  const satA = integralImage(a, width, height);
  const satB = integralImage(b, width, height);
  const satA2 = integralImage(a2, width, height);
  const satB2 = integralImage(b2, width, height);
  const satAB = integralImage(ab, width, height);

  let mssim = 0;
  let count = 0;
  const map = includeMap ? new Float64Array(a.length).fill(NaN) : null;

  // Match scikit-image's crop of pad pixels around the SSIM map.
  for (let y = pad; y < height - pad; y++) {
    for (let x = pad; x < width - pad; x++) {
      const x0 = x - pad;
      const y0 = y - pad;
      const x1 = x + pad + 1;
      const y1 = y + pad + 1;
      if (satInvalid && satSum(satInvalid, stride, x0, y0, x1, y1) > 0) {
        continue;
      }

      const sumX = satSum(satA, stride, x0, y0, x1, y1);
      const sumY = satSum(satB, stride, x0, y0, x1, y1);
      const sumX2 = satSum(satA2, stride, x0, y0, x1, y1);
      const sumY2 = satSum(satB2, stride, x0, y0, x1, y1);
      const sumXY = satSum(satAB, stride, x0, y0, x1, y1);

      const ux = sumX / nPixels;
      const uy = sumY / nPixels;
      const uxx = sumX2 / nPixels;
      const uyy = sumY2 / nPixels;
      const uxy = sumXY / nPixels;

      const vx = covNorm * (uxx - ux * ux);
      const vy = covNorm * (uyy - uy * uy);
      const vxy = covNorm * (uxy - ux * uy);

      const numerator = (2 * ux * uy + C1) * (2 * vxy + C2);
      const denominator = (ux * ux + uy * uy + C1) * (vx + vy + C2);
      const score = numerator / denominator;
      if (map) map[y * width + x] = score;
      mssim += score;
      count++;
    }
  }

  return map ?? (count ? mssim / count : NaN);
}

export function computeHistogram(values, bins, range = { min: 0, max: 256 }) {
  const hist = new Float64Array(bins);
  if (!values || !values.length) return hist;

  const span = Math.max(Number.EPSILON, range.max - range.min);
  for (let i = 0; i < values.length; i++) {
    const bin = Math.max(
      0,
      Math.min(
        bins - 1,
        Math.floor(((values[i] - range.min) / span) * bins),
      ),
    );
    hist[bin]++;
  }
  return hist;
}

export function computeStats(values) {
  if (!values || !values.length) {
    return { n: 0, mean: NaN, std: NaN, min: NaN, max: NaN };
  }

  let sum = 0;
  let sumSq = 0;
  let min = Infinity;
  let max = -Infinity;

  for (const v of values) {
    sum += v;
    sumSq += v * v;
    if (v < min) min = v;
    if (v > max) max = v;
  }

  const n = values.length;
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));

  return { n, mean, std, min, max };
}

export function differenceMetrics(imgLuma, gtLuma) {
  const n = imgLuma.length;
  let sumAbs = 0, sumSq = 0, maxErr = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(imgLuma[i] - gtLuma[i]);
    sumAbs += d;
    sumSq += d * d;
    if (d > maxErr) maxErr = d;
  }
  return {
    mae: sumAbs / n,
    rmse: Math.sqrt(sumSq / n),
    maxErr: maxErr,
  };
}

export function statsOf(arr) {
  if (!arr || !arr.length) return { mean: NaN, std: NaN, n: 0 };
  let sum = 0, sum2 = 0;
  for (const v of arr) {
    sum += v;
    sum2 += v * v;
  }
  const n = arr.length;
  const mean = sum / n;
  const variance = Math.max(0, sum2 / n - mean * mean);
  return { mean, std: Math.sqrt(variance), n };
}

export function roiContrastMetrics(sig, bg) {
  const { mean: muS, std: sigS } = statsOf(sig);
  const { mean: muB, std: sigB } = statsOf(bg);

  /* CNR: |μ_S − μ_B| / σ_B */
  const cnr = sigB > 0 ? Math.abs(muS - muB) / sigB : NaN;
  /* SNR: μ_S / σ_B */
  const snr = sigB > 0 ? muS / sigB : NaN;
  /* CV: σ_S / μ_S × 100 (coefficient of variation of signal region) */
  const cv = muS > 0 ? (sigS / muS) * 100 : NaN;
  /* NSD: σ_B / μ_S × 100 (background noise normalized to signal mean) */
  const nsd = muS > 0 ? (sigB / muS) * 100 : NaN;

  return { cnr, snr, cv, nsd, muS, muB, sigS, sigB };
}

function isPowerOfTwo(n) {
  return n > 0 && (n & (n - 1)) === 0;
}

function fft1d(re, im, inverse = false) {
  const n = re.length;
  if (!isPowerOfTwo(n)) {
    throw new Error("FFT length must be a power of two.");
  }

  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;

    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;

      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;

      for (let k = 0; k < (len >> 1); k++) {
        const i0 = i + k;
        const i1 = i0 + (len >> 1);

        const uRe = re[i0];
        const uIm = im[i0];

        const vRe = re[i1] * wRe - im[i1] * wIm;
        const vIm = re[i1] * wIm + im[i1] * wRe;

        re[i0] = uRe + vRe;
        im[i0] = uIm + vIm;
        re[i1] = uRe - vRe;
        im[i1] = uIm - vIm;

        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        const nextWIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
        wIm = nextWIm;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export function fft2dReal(data, n) {
  const re = new Float64Array(data);
  const im = new Float64Array(n * n);

  const rowRe = new Float64Array(n);
  const rowIm = new Float64Array(n);

  for (let y = 0; y < n; y++) {
    const off = y * n;
    for (let x = 0; x < n; x++) {
      rowRe[x] = re[off + x];
      rowIm[x] = 0;
    }

    fft1d(rowRe, rowIm, false);

    for (let x = 0; x < n; x++) {
      re[off + x] = rowRe[x];
      im[off + x] = rowIm[x];
    }
  }

  const colRe = new Float64Array(n);
  const colIm = new Float64Array(n);

  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      const idx = y * n + x;
      colRe[y] = re[idx];
      colIm[y] = im[idx];
    }

    fft1d(colRe, colIm, false);

    for (let y = 0; y < n; y++) {
      const idx = y * n + x;
      re[idx] = colRe[y];
      im[idx] = colIm[y];
    }
  }

  return { re, im };
}

export function hannWindow(n) {
  const win = new Float64Array(n);
  if (n <= 1) {
    win[0] = 1;
    return win;
  }

  const denom = n - 1;
  for (let i = 0; i < n; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  return win;
}

export function applyWindow2d(data, n, w1d) {
  const out = new Float64Array(data.length);
  for (let y = 0; y < n; y++) {
    const wy = w1d[y];
    const off = y * n;
    for (let x = 0; x < n; x++) {
      out[off + x] = data[off + x] * wy * w1d[x];
    }
  }
  return out;
}

export function radialAverage(power, n, dx = 1, dy = 1) {
  const bins = (n >> 1) + 1;
  const freq = new Float64Array(bins);
  const nps = new Float64Array(bins);

  const sums = new Float64Array(bins);
  const counts = new Uint32Array(bins);

  const fMax = Math.min(0.5 / dx, 0.5 / dy);
  const df = fMax / (bins - 1);

  for (let y = 0; y < n; y++) {
    const fy = (y <= n / 2 ? y : y - n) / (n * dy);
    for (let x = 0; x < n; x++) {
      const fx = (x <= n / 2 ? x : x - n) / (n * dx);
      const r = Math.sqrt(fx * fx + fy * fy);

      if (r <= fMax + 1e-12) {
        const b = Math.min(bins - 1, Math.round(r / df));
        sums[b] += power[y * n + x];
        counts[b] += 1;
      }
    }
  }

  for (let b = 0; b < bins; b++) {
    freq[b] = b * df;
    nps[b] = counts[b] ? sums[b] / counts[b] : 0;
  }

  // DC suppressed for curve comparison.
  nps[0] = 0;

  return { freq: Array.from(freq), nps: Array.from(nps) };
}

export function npsEnsemble(patches, size, dx, dy, options = {}) {
  if (
    !patches.length || !Number.isFinite(dx) || !Number.isFinite(dy) ||
    dx <= 0 || dy <= 0 || patches.some((patch) => patch.length !== size * size)
  ) {
    throw new Error(
      "NPS requires equal square patches and positive pixel spacing.",
    );
  }
  const window = options.hann ? hannWindow(size) : null;
  const windowValues = window
    ? applyWindow2d(
      new Float64Array(size * size).fill(1),
      size,
      window,
    )
    : new Float64Array(size * size).fill(1);
  const windowPower =
    windowValues.reduce((sum, value) => sum + value * value, 0) /
    windowValues.length;
  const power = new Float64Array(size * size);
  let roiVariance = 0;
  let weightedVariance = 0;
  const center = (size - 1) / 2;
  const coordinateEnergy = size * Array.from(
    { length: size },
    (_, index) => (index - center) ** 2,
  ).reduce((sum, value) => sum + value, 0);

  for (const patch of patches) {
    const mean = patch.reduce((sum, value) => sum + value, 0) / patch.length;
    let slopeX = 0;
    let slopeY = 0;
    if (options.detrend === "plane") {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const value = patch[y * size + x] - mean;
          slopeX += (x - center) * value;
          slopeY += (y - center) * value;
        }
      }
      slopeX /= coordinateEnergy;
      slopeY /= coordinateEnergy;
    }
    const residual = new Float64Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const index = y * size + x;
        residual[index] = patch[index] - mean - slopeX * (x - center) -
          slopeY * (y - center);
        roiVariance += residual[index] ** 2 / (patch.length * patches.length);
        weightedVariance += residual[index] ** 2 * windowValues[index] ** 2 /
          (patch.length * windowPower * patches.length);
      }
    }
    const signal = window ? applyWindow2d(residual, size, window) : residual;
    const { re, im } = fft2dReal(signal, size);
    const factor = dx * dy / (size * size * windowPower * patches.length);
    for (let i = 0; i < power.length; i++) {
      power[i] += (re[i] ** 2 + im[i] ** 2) * factor;
    }
  }

  const integratedVariance = power.reduce((sum, value) => sum + value, 0) /
    (size * size * dx * dy);
  const { freq, nps } = radialAverage(power, size, dx, dy);
  let peakIndex = 1;
  let total = 0;
  let weightedFrequency = 0;
  for (let i = 1; i < nps.length; i++) {
    if (nps[i] > nps[peakIndex]) peakIndex = i;
    total += nps[i];
    weightedFrequency += freq[i] * nps[i];
  }
  return {
    freq,
    nps,
    power,
    roiVariance,
    weightedVariance,
    integratedVariance,
    noiseMagnitude: Math.sqrt(roiVariance),
    peakFrequency: freq[peakIndex],
    averageFrequency: total > 0 ? weightedFrequency / total : NaN,
    roiCount: patches.length,
  };
}

/** Magnitude of the sampled edge derivative, normalized at zero frequency. */
export function edgeTransfer(profile, spacing) {
  const length = 2 **
    Math.ceil(Math.log2(Math.max(256, 4 * (profile.length - 1))));
  const re = new Float64Array(length);
  const im = new Float64Array(length);
  for (let i = 1; i < profile.length; i++) {
    re[i - 1] = profile[i] - profile[i - 1];
  }
  fft1d(re, im);
  const contrast = Math.abs(profile.at(-1) - profile[0]);
  const frequency = [], mtf = [];
  for (let i = 0; i <= length / 2; i++) {
    frequency.push(i / (length * spacing));
    mtf.push(Math.hypot(re[i], im[i]) / contrast);
  }
  function crossing(level) {
    const i = mtf.findIndex((value) => value <= level);
    if (i <= 0) return null;
    const fraction = (mtf[i - 1] - level) / (mtf[i - 1] - mtf[i]);
    return (i - 1 + fraction) / (length * spacing);
  }
  return { contrast, frequency, mtf, f50: crossing(.5), f10: crossing(.1) };
}
