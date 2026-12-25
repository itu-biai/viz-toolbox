"""Exhaustive, fixed-support ROI translation audits on native float arrays.

Only NumPy and the existing metric implementation are needed for measurement.
The experiment runner supplies an independent scikit-image crop oracle.
"""

from dataclasses import dataclass
from time import perf_counter

import numpy as np

from .metrics import ssim_map


@dataclass(frozen=True)
class SearchResult:
    status: str
    baseline_margin: float
    radius: int | None
    dx: int | None
    dy: int | None
    witness_margin: float | None
    min_margin: float
    max_margin: float
    ambiguous_offset_count: int


@dataclass
class GridScores:
    """anchors are (side, x, y); offsets are (dx, dy), lexicographic (dy,dx)."""

    anchors: np.ndarray
    offsets: np.ndarray
    ssim: np.ndarray  # anchor, method, offset
    mse: np.ndarray
    candidate_counts: dict[int, int]
    precompute_seconds: float
    query_seconds: float


def translation_grid(radius: int) -> np.ndarray:
    if radius < 0:
        raise ValueError("Search radius must be nonnegative")
    return np.asarray([(dx, dy) for dy in range(-radius, radius + 1)
                       for dx in range(-radius, radius + 1)], dtype=np.int64)


def summed_area(values: np.ndarray) -> np.ndarray:
    values = np.asarray(values, dtype=np.float64)
    if values.ndim != 2:
        raise ValueError("Summed areas require 2D values")
    result = np.zeros((values.shape[0] + 1, values.shape[1] + 1), dtype=np.float64)
    result[1:, 1:] = values.cumsum(axis=0).cumsum(axis=1)
    return result


def rectangle_sums(table: np.ndarray, x: np.ndarray, y: np.ndarray,
                   side: int) -> np.ndarray:
    return table[y + side, x + side] - table[y, x + side] - table[y + side, x] + table[y, x]


def eligible_anchors(reference: np.ndarray, candidates: list[np.ndarray],
                     side: int, radius: int = 8, stride: int = 32,
                     max_anchors: int = 8, minimum_fraction: float = 0.95,
                     lower: float = 0.01, upper: float = 0.99) -> tuple[np.ndarray, int]:
    """Select without consulting scores; every translated crop must qualify."""
    if side < 1 or stride < 1 or max_anchors < 1 or radius < 0:
        raise ValueError("Invalid anchor geometry")
    arrays = [np.asarray(reference), *[np.asarray(a) for a in candidates]]
    if arrays[0].ndim != 2 or any(a.shape != arrays[0].shape for a in arrays):
        raise ValueError("Aligned 2D arrays required")
    height, width = reference.shape
    offsets = translation_grid(radius)
    unsaturated = summed_area((reference > lower) & (reference < upper))
    invalid = summed_area(~np.logical_and.reduce([np.isfinite(a) for a in arrays]))
    selected = []
    for y in range(radius, height - side - radius + 1, stride):
        for x in range(radius, width - side - radius + 1, stride):
            xx, yy = x + offsets[:, 0], y + offsets[:, 1]
            if (rectangle_sums(invalid, xx, yy, side) == 0).all() and (
                rectangle_sums(unsaturated, xx, yy, side) >= minimum_fraction * side * side
            ).all():
                selected.append((side, x, y))
    count = len(selected)
    if count > max_anchors:
        selected = [selected[i] for i in np.linspace(0, count - 1, max_anchors, dtype=int)]
    return np.asarray(selected, dtype=np.int64).reshape(-1, 3), count


def measure_grid(reference: np.ndarray, candidates: list[np.ndarray],
                 roi_sizes: tuple[int, ...] = (64, 128), radius: int = 8,
                 stride: int = 32, max_anchors: int = 8, data_range: float = 1.0,
                 win_size: int = 7, anchors: np.ndarray | None = None,
                 minimum_fraction: float = 0.95, lower: float = 0.01,
                 upper: float = 0.99) -> GridScores:
    reference = np.asarray(reference, dtype=np.float64)
    candidates = [np.asarray(a, dtype=np.float64) for a in candidates]
    if reference.ndim != 2 or not candidates or any(a.shape != reference.shape for a in candidates):
        raise ValueError("Aligned reference and at least one candidate required")
    if win_size < 3 or win_size % 2 != 1 or data_range <= 0:
        raise ValueError("Invalid SSIM support or range")
    offsets = translation_grid(radius)
    counts = {}
    if anchors is None:
        parts = []
        for side in roi_sizes:
            part, counts[side] = eligible_anchors(reference, candidates, side, radius,
                                                  stride, max_anchors, minimum_fraction, lower, upper)
            parts.append(part)
        anchors = np.concatenate(parts)
    anchors = np.asarray(anchors, dtype=np.int64).reshape(-1, 3)
    shape = (len(anchors), len(candidates), len(offsets))
    scores = np.full(shape, np.nan)
    errors = np.full(shape, np.nan)
    pad = win_size // 2
    precompute_seconds = 0.0
    query_seconds = 0.0
    for method, candidate in enumerate(candidates):
        start = perf_counter()
        local = ssim_map(candidate, reference, data_range, win_size)
        score_table = summed_area(np.where(np.isfinite(local), local, 0.0))
        score_invalid = summed_area(~np.isfinite(local))
        finite = np.isfinite(candidate) & np.isfinite(reference)
        delta = np.where(finite, candidate - reference, 0.0)
        error_table = summed_area(delta * delta)
        pixel_invalid = summed_area(~finite)
        precompute_seconds += perf_counter() - start
        start = perf_counter()
        for anchor, (side, x, y) in enumerate(anchors):
            if side < win_size or x - radius < 0 or y - radius < 0 or (
                x + side + radius > reference.shape[1] or y + side + radius > reference.shape[0]
            ):
                raise ValueError("ROI and complete search must fit the image and SSIM support")
            xx, yy = x + offsets[:, 0], y + offsets[:, 1]
            valid = rectangle_sums(pixel_invalid, xx, yy, int(side)) == 0
            inset = int(side - 2 * pad)
            map_valid = rectangle_sums(score_invalid, xx + pad, yy + pad, inset) == 0
            scores[anchor, method] = np.where(
                valid & map_valid,
                rectangle_sums(score_table, xx + pad, yy + pad, inset) / inset**2, np.nan)
            mse = rectangle_sums(error_table, xx, yy, int(side)) / side**2
            # Cancellation in a prefix table cannot distinguish a perfect match
            # from tiny residuals. Recompute these crops directly, without epsilon.
            for index in np.flatnonzero(valid & (mse < 1e-12)):
                crop = delta[yy[index]:yy[index]+side, xx[index]:xx[index]+side]
                mse[index] = np.mean(crop * crop, dtype=np.float64)
            errors[anchor, method] = np.where(valid, mse, np.nan)
        query_seconds += perf_counter() - start
    return GridScores(anchors, offsets, scores, errors, counts, precompute_seconds, query_seconds)


def psnr_margins(mse_a: np.ndarray, mse_b: np.ndarray) -> np.ndarray:
    """Higher-is-better A minus B; two perfect candidates have tied order."""
    a, b = np.asarray(mse_a, dtype=np.float64), np.asarray(mse_b, dtype=np.float64)
    result = np.full(np.broadcast_shapes(a.shape, b.shape), np.nan)
    a, b = np.broadcast_arrays(a, b)
    valid = np.isfinite(a) & np.isfinite(b) & (a >= 0) & (b >= 0)
    positive = valid & (a > 0) & (b > 0)
    result[positive] = 10 * (np.log10(b[positive]) - np.log10(a[positive]))
    result[valid & (a == 0) & (b == 0)] = 0
    result[valid & (a == 0) & (b > 0)] = np.inf
    result[valid & (a > 0) & (b == 0)] = -np.inf
    return result


def search_margins(margins: np.ndarray, offsets: np.ndarray, tolerance: float,
                   guard_band: float = 0.0) -> SearchResult:
    margins = np.asarray(margins, dtype=np.float64)
    offsets = np.asarray(offsets, dtype=np.int64)
    if tolerance < 0 or guard_band < 0 or margins.ndim != 1 or offsets.shape != (len(margins), 2):
        raise ValueError("Invalid search arguments")
    origin = np.flatnonzero(np.all(offsets == 0, axis=1))
    if len(origin) != 1:
        raise ValueError("Grid must contain exactly one origin")
    baseline = float(margins[origin[0]])
    if np.isnan(margins).any():
        return SearchResult("invalid", baseline, None, None, None, None, float("nan"), float("nan"), 0)
    minimum, maximum = float(margins.min()), float(margins.max())
    ambiguous = int(np.count_nonzero(np.isfinite(margins) &
                    (np.abs(np.abs(margins) - tolerance) <= guard_band)))
    if guard_band > 0 and ambiguous:
        return SearchResult("numerically_ambiguous", baseline, None, None, None, None,
                            minimum, maximum, ambiguous)
    sign = int(baseline > tolerance) - int(baseline < -tolerance)
    if sign == 0:
        return SearchResult("baseline_tie", baseline, None, None, None, None, minimum, maximum, 0)
    opposite = np.flatnonzero(margins * sign < -tolerance)
    if not len(opposite):
        return SearchResult("none_within_search", baseline, None, None, None, None, minimum, maximum, 0)
    radii = np.max(np.abs(offsets[opposite]), axis=1)
    radius = int(radii.min())
    witnesses = opposite[radii == radius]
    chosen = min(witnesses, key=lambda i: (int(offsets[i, 1]), int(offsets[i, 0])))
    dx, dy = map(int, offsets[chosen])
    return SearchResult("reversed", baseline, radius, dx, dy, float(margins[chosen]), minimum, maximum, 0)


def bootstrap_interval(patient_values: np.ndarray, resamples: int = 2000,
                       seed: int = 42) -> tuple[float, float | None, float | None]:
    values = np.asarray(patient_values, dtype=np.float64)
    if values.ndim != 1 or not values.size or not np.isfinite(values).all():
        raise ValueError("At least one finite patient summary is required")
    if len(values) == 1:
        return float(values[0]), None, None
    rng = np.random.default_rng(seed)
    boot = rng.choice(values, size=(resamples, len(values)), replace=True).mean(axis=1)
    low, high = np.quantile(boot, [0.025, 0.975])
    return float(values.mean()), float(low), float(high)


ROBUSTNESS_METRICS = ("ssim", "psnr", "ssim-lower-tail")
GUARD_DEFAULTS = {"ssim": 2e-7, "psnr": 2e-5, "ssim-lower-tail": 2e-7}


def _rect_sums(table: np.ndarray, x: np.ndarray, y: np.ndarray, w: int, h: int) -> np.ndarray:
    return table[y + h, x + w] - table[y, x + w] - table[y + h, x] + table[y, x]


def _lower_tail_mean(values: np.ndarray) -> float:
    ordered = np.sort(values)
    count = max(1, int(np.ceil(ordered.size * 0.05)))
    return float(np.mean(ordered[:count]))


def anchor_scores(candidate: np.ndarray, reference: np.ndarray, anchors: list[dict],
                  offsets: np.ndarray, metric: str, data_range: float, win_size: int = 7,
                  k1: float = 0.01, k2: float = 0.03) -> np.ndarray:
    """ROI scores of one candidate for rectangular anchors {x, y, w, h} at every offset.

    ssim: mean local SSIM over windows inside the ROI; psnr: ROI mean squared
    error; ssim-lower-tail: mean of the lowest ceil(5%) windows inside the ROI.
    Mirrors assets/js/roi-robustness.js. Invalid crops are NaN.
    """
    candidate = np.asarray(candidate, dtype=np.float64)
    reference = np.asarray(reference, dtype=np.float64)
    scores = np.full((len(anchors), len(offsets)), np.nan)
    pad = win_size // 2
    if metric == "psnr":
        finite = np.isfinite(candidate) & np.isfinite(reference)
        delta = np.where(finite, candidate - reference, 0.0)
        errors = summed_area(delta * delta)
        invalid = summed_area(~finite)
        for a, anchor in enumerate(anchors):
            w, h = int(anchor["w"]), int(anchor["h"])
            xx, yy = anchor["x"] + offsets[:, 0], anchor["y"] + offsets[:, 1]
            valid = _rect_sums(invalid, xx, yy, w, h) == 0
            mse = _rect_sums(errors, xx, yy, w, h) / (w * h)
            for index in np.flatnonzero(valid & (mse < 1e-12)):
                crop = delta[yy[index]:yy[index] + h, xx[index]:xx[index] + w]
                mse[index] = np.mean(crop * crop, dtype=np.float64)
            scores[a] = np.where(valid, mse, np.nan)
        return scores
    local = ssim_map(candidate, reference, data_range, win_size, k1, k2)
    if metric == "ssim":
        table = summed_area(np.where(np.isfinite(local), local, 0.0))
        invalid = summed_area(~np.isfinite(local))
        for a, anchor in enumerate(anchors):
            iw, ih = int(anchor["w"]) - 2 * pad, int(anchor["h"]) - 2 * pad
            xx, yy = anchor["x"] + offsets[:, 0] + pad, anchor["y"] + offsets[:, 1] + pad
            valid = _rect_sums(invalid, xx, yy, iw, ih) == 0
            scores[a] = np.where(valid, _rect_sums(table, xx, yy, iw, ih) / (iw * ih), np.nan)
        return scores
    for a, anchor in enumerate(anchors):
        w, h = int(anchor["w"]), int(anchor["h"])
        for o, (dx, dy) in enumerate(offsets):
            x, y = anchor["x"] + dx + pad, anchor["y"] + dy + pad
            values = local[y:y + h - 2 * pad, x:x + w - 2 * pad]
            if values.size and np.isfinite(values).all():
                scores[a, o] = _lower_tail_mean(values.ravel())
    return scores


def pair_margins(scores_a: np.ndarray, scores_b: np.ndarray, metric: str) -> np.ndarray:
    """Higher-is-better margins of A over B for every anchor and offset."""
    return psnr_margins(scores_a, scores_b) if metric == "psnr" else scores_a - scores_b


def grid_anchors(reference: np.ndarray, candidates: list[np.ndarray], grid: dict,
                 radius: int) -> tuple[list[dict], int]:
    """Stride-grid anchors chosen from the reference and finiteness only (eligible_anchors)."""
    lower = -np.inf if grid.get("lower") is None else grid["lower"]
    upper = np.inf if grid.get("upper") is None else grid["upper"]
    side = int(grid["side"])
    selected, count = eligible_anchors(
        reference, candidates, side, radius, int(grid["stride"]), int(grid["maxAnchors"]),
        grid["minimumFraction"], lower, upper)
    return [{"x": int(x), "y": int(y), "w": side, "h": side} for _, x, y in selected], count


def summarize_anchors(anchors: list[dict]) -> dict:
    """Counts per status and the reversal share among eligible anchors."""
    def count(status: str) -> int:
        return sum(anchor["status"] == status for anchor in anchors)

    reversed_count, stable = count("reversed"), count("none_within_search")
    radii = [anchor["reversalRadius"] for anchor in anchors if anchor["status"] == "reversed"]
    return {
        "anchors": len(anchors), "reversed": reversed_count, "stable": stable,
        "ties": count("baseline_tie"), "ambiguous": count("numerically_ambiguous"),
        "invalid": count("invalid"),
        "reversalPercent": 100 * reversed_count / (reversed_count + stable) if reversed_count + stable else float("nan"),
        "medianReversalRadius": float(np.median(radii)) if radii else None,
    }
