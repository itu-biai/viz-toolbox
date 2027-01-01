"""Image quality metrics that follow docs/protocol.md.

Every function accepts float arrays and ignores NaN pixels in the way the
browser implementation does.
"""

import numpy as np


def psnr(candidate, reference, data_range):
    """Peak signal-to-noise ratio in dB over pixel pairs where both values are finite."""
    delta = np.asarray(candidate, dtype=np.float64) - np.asarray(reference, dtype=np.float64)
    delta = delta[np.isfinite(delta)]
    if delta.size == 0:
        return float("nan")
    mse = float(np.mean(delta * delta))
    if mse == 0:
        return float("inf")
    return float(10 * np.log10(data_range * data_range / mse))


def _window_sums(values, size):
    padded = np.zeros((values.shape[0] + 1, values.shape[1] + 1), dtype=np.float64)
    padded[1:, 1:] = np.cumsum(np.cumsum(values, axis=0), axis=1)
    return (
        padded[size:, size:]
        - padded[:-size, size:]
        - padded[size:, :-size]
        + padded[:-size, :-size]
    )


def ssim(candidate, reference, data_range, win_size=7, k1=0.01, k2=0.03):
    """Mean SSIM as in scikit-image with a uniform window and sample covariance.

    Windows containing a NaN in either image are excluded from the mean.
    """
    score = ssim_map(candidate, reference, data_range, win_size, k1, k2)
    finite = score[np.isfinite(score)]
    return float(np.mean(finite)) if finite.size else float("nan")


def ssim_map(candidate, reference, data_range, win_size=7, k1=0.01, k2=0.03):
    """Native-pixel SSIM map, with NaN at borders and nonfinite windows."""
    a = np.asarray(candidate, dtype=np.float64)
    b = np.asarray(reference, dtype=np.float64)
    result = np.full(a.shape, np.nan, dtype=np.float64)
    if a.shape != b.shape or a.ndim != 2:
        return result
    if not isinstance(win_size, int) or win_size < 1 or win_size % 2 == 0 or min(a.shape) < win_size:
        return result
    invalid = ~(np.isfinite(a) & np.isfinite(b))
    a = np.where(invalid, 0.0, a)
    b = np.where(invalid, 0.0, b)
    count = win_size * win_size
    cov_norm = count / (count - 1) if count > 1 else 1.0
    mean_a = _window_sums(a, win_size) / count
    mean_b = _window_sums(b, win_size) / count
    var_a = cov_norm * (_window_sums(a * a, win_size) / count - mean_a * mean_a)
    var_b = cov_norm * (_window_sums(b * b, win_size) / count - mean_b * mean_b)
    cov = cov_norm * (_window_sums(a * b, win_size) / count - mean_a * mean_b)
    c1 = (k1 * data_range) ** 2
    c2 = (k2 * data_range) ** 2
    score = ((2 * mean_a * mean_b + c1) * (2 * cov + c2)) / (
        (mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2)
    )
    valid = _window_sums(invalid.astype(np.float64), win_size) == 0
    pad = (win_size - 1) // 2
    result[pad:a.shape[0] - pad, pad:a.shape[1] - pad] = np.where(valid, score, np.nan)
    return result


def contrast(signal, background):
    """CNR, SNR, CV and NSD from signal and background samples (population std)."""
    signal = np.asarray(signal, dtype=np.float64)
    background = np.asarray(background, dtype=np.float64)
    nan = float("nan")
    mu_s = float(np.mean(signal)) if signal.size else nan
    mu_b = float(np.mean(background)) if background.size else nan
    sig_s = float(np.std(signal)) if signal.size else nan
    sig_b = float(np.std(background)) if background.size else nan
    return {
        "cnr": abs(mu_s - mu_b) / sig_b if sig_b > 0 else nan,
        "snr": mu_s / sig_b if sig_b > 0 else nan,
        "cv": sig_s / mu_s * 100 if mu_s > 0 else nan,
        "nsd": sig_b / mu_s * 100 if mu_s > 0 else nan,
        "muS": mu_s,
        "muB": mu_b,
        "sigS": sig_s,
        "sigB": sig_b,
    }


def summary(values):
    values = np.asarray(values, dtype=np.float64)
    if values.size == 0:
        nan = float("nan")
        return {"n": 0, "mean": nan, "std": nan, "min": nan, "max": nan}
    return {
        "n": int(values.size),
        "mean": float(np.mean(values)),
        "std": float(np.std(values)),
        "min": float(np.min(values)),
        "max": float(np.max(values)),
    }


def _round_half_up(values):
    return np.floor(values + 0.5)


def radial_average(power, dx=1.0, dy=1.0):
    n = power.shape[0]
    bins = n // 2 + 1
    f_max = min(0.5 / dx, 0.5 / dy)
    df = f_max / (bins - 1)
    index = np.arange(n)
    signed = np.where(index <= n / 2, index, index - n)
    fy = (signed / (n * dy))[:, None]
    fx = (signed / (n * dx))[None, :]
    radius = np.sqrt(fx * fx + fy * fy)
    inside = radius <= f_max + 1e-12
    bin_index = np.minimum(bins - 1, _round_half_up(radius / df)).astype(int)
    sums = np.bincount(bin_index[inside], weights=power[inside], minlength=bins)
    counts = np.bincount(bin_index[inside], minlength=bins)
    nps = np.divide(sums, counts, out=np.zeros(bins), where=counts > 0)
    nps[0] = 0
    return np.arange(bins) * df, nps


def nps_ensemble(patches, dx, dy, detrend="mean", hann=False):
    """Physical 2D NPS averaged over square patches, radially averaged.

    dx is the column spacing and dy the row spacing, both in millimetres.
    """
    patches = [np.asarray(patch, dtype=np.float64) for patch in patches]
    if not patches or dx <= 0 or dy <= 0:
        raise ValueError("NPS requires patches and positive pixel spacing.")
    size = patches[0].shape[0]
    if any(patch.shape != (size, size) for patch in patches):
        raise ValueError("NPS patches must be equal squares.")
    if hann:
        window_1d = np.hanning(size) if size > 1 else np.ones(1)
        window = np.outer(window_1d, window_1d)
    else:
        window = np.ones((size, size))
    window_power = float(np.mean(window * window))
    center = (size - 1) / 2
    coordinates = np.arange(size) - center
    coordinate_energy = size * float(np.sum(coordinates**2))
    power = np.zeros((size, size))
    roi_variance = 0.0
    weighted_variance = 0.0
    for patch in patches:
        residual = patch - np.mean(patch)
        if detrend == "plane":
            slope_x = float(np.sum(residual * coordinates[None, :])) / coordinate_energy
            slope_y = float(np.sum(residual * coordinates[:, None])) / coordinate_energy
            residual = residual - slope_x * coordinates[None, :] - slope_y * coordinates[:, None]
        roi_variance += float(np.mean(residual**2)) / len(patches)
        weighted_variance += float(np.mean((residual * window) ** 2)) / window_power / len(patches)
        spectrum = np.fft.fft2(residual * window)
        power += np.abs(spectrum) ** 2 * dx * dy / (size * size * window_power * len(patches))
    integrated = float(np.sum(power)) / (size * size * dx * dy)
    frequency, nps = radial_average(power, dx, dy)
    peak = 1 + int(np.argmax(nps[1:])) if len(nps) > 1 else 0
    total = float(np.sum(nps[1:]))
    return {
        "roiCount": len(patches),
        "frequency": frequency.tolist(),
        "nps": nps.tolist(),
        "roiVariance": roi_variance,
        "weightedVariance": weighted_variance,
        "integratedVariance": integrated,
        "noiseMagnitude": float(np.sqrt(roi_variance)),
        "peakFrequency": float(frequency[peak]),
        "averageFrequency": float(np.sum(frequency[1:] * nps[1:]) / total)
        if total > 0
        else float("nan"),
    }


def edge_transfer(profile, spacing):
    derivative = np.diff(profile)
    length = max(256, 1 << (4 * len(derivative) - 1).bit_length())
    contrast = abs(float(profile[-1] - profile[0]))
    mtf = np.abs(np.fft.rfft(derivative, n=length)) / contrast
    frequency = np.fft.rfftfreq(length, spacing)

    def crossing(level):
        indices = np.flatnonzero(mtf <= level)
        if not len(indices):
            return None
        i = indices[0]
        weight = (mtf[i - 1] - level) / (mtf[i - 1] - mtf[i])
        return float((i - 1 + weight) / (length * spacing))

    return {"contrast": contrast, "frequency": frequency.tolist(), "mtf": mtf.tolist(),
            "f50": crossing(0.5), "f10": crossing(0.1)}
