"""Independent checks of crop support, special values, search and aggregation."""

import numpy as np
import pytest
from skimage.metrics import structural_similarity

from viz_toolbox.metrics import ssim_map
from viz_toolbox.roi_robustness import (
    bootstrap_interval, eligible_anchors, measure_grid, psnr_margins,
    search_margins, translation_grid,
)


def direct_scores(reference: np.ndarray, candidate: np.ndarray,
                  x: int, y: int, side: int) -> tuple[float, float]:
    a, b = reference[y:y+side, x:x+side], candidate[y:y+side, x:x+side]
    score = structural_similarity(a, b, win_size=7, data_range=1,
                                  use_sample_covariance=True, gaussian_weights=False)
    return float(score), float(np.mean((a-b)**2))


def test_full_grid_matches_independent_crops_and_erodes_support() -> None:
    rng = np.random.default_rng(42)
    reference = rng.uniform(0.1, 0.9, (64, 70))
    candidate = reference + rng.normal(0, 0.025, reference.shape)
    # Large errors just outside the crop expose accidental averaging of
    # full-map centers whose support crosses the crop boundary.
    candidate[:, 8:11] = 1 - reference[:, 8:11]
    anchors = np.array([[24, 11, 13], [32, 20, 18]])
    grid = measure_grid(reference, [candidate], radius=3, anchors=anchors)
    for index, (side, x, y) in enumerate(anchors):
        expected = np.array([direct_scores(reference, candidate, x+dx, y+dy, side)
                             for dx, dy in grid.offsets])
        np.testing.assert_allclose(grid.ssim[index, 0], expected[:, 0], atol=1e-9, rtol=0)
        np.testing.assert_allclose(grid.mse[index, 0], expected[:, 1], atol=1e-14, rtol=0)
    naive = np.nanmean(ssim_map(candidate, reference, 1)[13:37, 11:35])
    exact = direct_scores(reference, candidate, 11, 13, 24)[0]
    assert abs(naive-exact) > 1e-3


def test_known_one_pixel_mse_reversal_and_lexicographic_witness() -> None:
    reference = np.full((100, 100), 0.5)
    a = reference + np.where(np.arange(100)[None, :] < 50, 0.01, 0.03)
    b = reference + np.sqrt(0.00052)
    grid = measure_grid(reference, [a, b], radius=8, anchors=np.array([[32, 34, 34]]))
    result = search_margins(psnr_margins(grid.mse[0, 0], grid.mse[0, 1]),
                            grid.offsets, 1e-4, 2e-5)
    # Origin: 16 low-error and 16 high-error columns give MSE .0005.
    # Any +1 x translation replaces one low column: MSE .000525 > .00052.
    assert result.status == "reversed"
    assert (result.radius, result.dx, result.dy) == (1, 1, -1)
    expected = np.array([direct_scores(reference, a, 34+dx, 34+dy, 32)[1]
                         for dx, dy in grid.offsets])
    direct = search_margins(psnr_margins(expected, np.full(289, 0.00052)),
                            grid.offsets, 1e-4, 2e-5)
    assert (direct.status, direct.radius, direct.dx, direct.dy) == (
        result.status, result.radius, result.dx, result.dy)


def test_perfect_match_identical_and_stable_candidates() -> None:
    reference = np.full((50, 50), 0.5)
    candidates = [reference.copy(), reference.copy(), reference + 0.1]
    grid = measure_grid(reference, candidates, radius=2, anchors=np.array([[24, 8, 8]]))
    np.testing.assert_array_equal(grid.mse[0, :2], 0)
    np.testing.assert_allclose(grid.ssim[0, :2], 1, atol=1e-12)
    tied = search_margins(psnr_margins(grid.mse[0, 0], grid.mse[0, 1]), grid.offsets, 1e-4)
    stable = search_margins(psnr_margins(grid.mse[0, 0], grid.mse[0, 2]), grid.offsets, 1e-4)
    assert tied.status == "baseline_tie" and tied.radius is None
    assert stable.status == "none_within_search" and stable.radius is None
    assert np.isposinf(stable.baseline_margin)
    # Two equally degraded candidates also tie, with finite PSNR.
    assert search_margins(grid.ssim[0, 2]-grid.ssim[0, 2], grid.offsets, 1e-6).status == "baseline_tie"


def test_perfect_crop_amid_errors_uses_direct_mse_fallback() -> None:
    reference = np.full((100, 100), 0.5)
    candidate = reference + 0.1
    candidate[40:70, 40:70] = reference[40:70, 40:70]
    grid = measure_grid(reference, [candidate], radius=1, anchors=np.array([[16, 46, 46]]))
    np.testing.assert_array_equal(grid.mse, 0)


@pytest.mark.parametrize("tolerance,guard", [(1e-6, 2e-7), (1e-3, 2e-7), (1e-2, 2e-7),
                                          (1e-4, 2e-5), (1e-2, 2e-5), (1e-1, 2e-5)])
def test_numerical_guard_is_applied_to_entire_search(tolerance: float, guard: float) -> None:
    offsets = translation_grid(1)
    margins = np.full(9, 10*tolerance)
    margins[0] = -tolerance - guard/2
    result = search_margins(margins, offsets, tolerance, guard)
    assert result.status == "numerically_ambiguous"
    assert result.ambiguous_offset_count == 1
    assert result.radius is None


def test_invalid_pixel_and_empty_eligible_sets() -> None:
    reference = np.full((48, 48), 0.5)
    candidate = reference.copy()
    candidate[14, 14] = np.nan
    grid = measure_grid(reference, [candidate], radius=2, anchors=np.array([[24, 8, 8]]))
    assert np.isnan(grid.mse).all()
    assert search_margins(grid.ssim[0, 0], grid.offsets, 1e-6).status == "invalid"
    selected, count = eligible_anchors(reference, [candidate], 24, 2, 32, 8)
    assert count == 0 and selected.shape == (0, 3)
    selected, count = eligible_anchors(np.zeros((100, 100)), [np.zeros((100, 100))], 32)
    assert count == 0 and not len(selected)
    empty = measure_grid(np.zeros((100, 100)), [np.zeros((100, 100))], roi_sizes=(32,))
    assert empty.ssim.shape == (0, 1, 289)


def test_anchor_rule_matches_direct_all_offsets_and_is_score_independent() -> None:
    reference = np.full((100, 100), 0.5)
    reference[:19] = 0
    candidate = np.ones_like(reference)
    offsets = translation_grid(3)
    expected = []
    for y in range(3, 100-24-3+1, 8):
        for x in range(3, 100-24-3+1, 8):
            if all(np.mean((reference[y+dy:y+dy+24, x+dx:x+dx+24] > 0.01) &
                           (reference[y+dy:y+dy+24, x+dx:x+dx+24] < 0.99)) >= 0.95
                   for dx, dy in offsets):
                expected.append((24, x, y))
    anchors, count = eligible_anchors(reference, [candidate], 24, 3, 8, 8)
    assert count == len(expected)
    np.testing.assert_array_equal(anchors, np.array(expected)[np.linspace(0, count-1, 8, dtype=int)])
    changed, _ = eligible_anchors(reference, [reference.copy()], 24, 3, 8, 8)
    np.testing.assert_array_equal(anchors, changed)


def test_search_ties_censoring_infinity_and_input_checks() -> None:
    offsets = translation_grid(1)
    margins = np.ones(9)
    margins[4] = 0
    assert search_margins(margins, offsets, 0.01).status == "baseline_tie"
    assert search_margins(np.ones(9), offsets, 0.01).status == "none_within_search"
    margins[:] = np.inf
    margins[0] = -np.inf
    result = search_margins(margins, offsets, 0.01)
    assert (result.radius, result.dx, result.dy) == (1, -1, -1)
    np.testing.assert_array_equal(psnr_margins(np.array([0., 1., 0.]), np.array([1., 0., 0.])),
                                  [np.inf, -np.inf, 0.])
    with pytest.raises(ValueError):
        search_margins(np.ones(2), np.ones((2, 2), dtype=int), 1e-6)
    with pytest.raises(ValueError):
        measure_grid(np.zeros((30, 30)), [np.zeros((30, 30))], anchors=np.array([[24, 8, 8]]))


def test_patient_bootstrap_is_deterministic_and_handles_one_patient() -> None:
    values = np.array([0.0, 0.1, 0.8])
    result = bootstrap_interval(values)
    assert result == bootstrap_interval(values)
    assert result[0] == pytest.approx(0.3)
    assert result[1] <= result[0] <= result[2]
    assert bootstrap_interval(np.array([0.5])) == (0.5, None, None)
    with pytest.raises(ValueError):
        bootstrap_interval(np.array([np.nan]))


def test_anchor_scores_equal_the_study_grid_bit_for_bit() -> None:
    from viz_toolbox.roi_robustness import anchor_scores
    rng = np.random.default_rng(7)
    reference = rng.uniform(0.05, 0.95, (80, 90))
    candidates = [reference + rng.normal(0, s, reference.shape) for s in (0.02, 0.03)]
    anchors = np.array([[32, 10, 12], [24, 40, 30]])
    grid = measure_grid(reference, candidates, radius=4, anchors=anchors)
    rects = [{"x": int(x), "y": int(y), "w": int(side), "h": int(side)} for side, x, y in anchors]
    for method, candidate in enumerate(candidates):
        ssim = anchor_scores(candidate, reference, rects, grid.offsets, "ssim", 1.0)
        mse = anchor_scores(candidate, reference, rects, grid.offsets, "psnr", 1.0)
        assert np.array_equal(ssim, grid.ssim[:, method])
        assert np.array_equal(mse, grid.mse[:, method])


def test_lower_tail_matches_direct_window_sorting() -> None:
    from viz_toolbox.roi_robustness import anchor_scores
    rng = np.random.default_rng(3)
    reference = rng.uniform(0.1, 0.9, (40, 40))
    candidate = reference + rng.normal(0, 0.05, reference.shape)
    offsets = translation_grid(2)
    scores = anchor_scores(candidate, reference, [{"x": 10, "y": 12, "w": 16, "h": 14}], offsets,
                           "ssim-lower-tail", 1.0)
    for o, (dx, dy) in enumerate(offsets):
        crop_map = ssim_map(candidate[12 + dy:26 + dy, 10 + dx:26 + dx],
                            reference[12 + dy:26 + dy, 10 + dx:26 + dx], 1.0)
        values = np.sort(crop_map[np.isfinite(crop_map)])
        expected = values[:int(np.ceil(values.size * 0.05))].mean()
        assert scores[0, o] == pytest.approx(expected, abs=1e-12)


def test_analysis_finds_planted_reversal_and_rejects_ellipses() -> None:
    from viz_toolbox.analysis import run_analysis
    from viz_toolbox.io import LoadedImage
    reference = np.zeros((60, 60))
    a = reference.copy()
    b = reference.copy()
    a[:, :30] += 0.1   # A is worse on the left half,
    b[:, 30:] += 0.3   # B much worse on the right half.
    images = {key: LoadedImage(key, key, data, "0" * 64, "test", 64) for key, data in (("ref", reference), ("a", a), ("b", b))}
    selections = {"r": {"id": "r", "name": "r", "shape": "rect", "x": 26, "y": 20, "w": 8, "h": 8},
                  "e": {"id": "e", "name": "e", "shape": "ellipse", "x": 20, "y": 20, "w": 8, "h": 8}}
    analysis = {"id": "x", "type": "roi-robustness", "images": ["a", "b"], "reference": "ref",
                "selections": {"roi": "r"}, "parameters": {"metric": "psnr", "radius": 6,
                                                           "dataRange": {"mode": "fixed", "value": 1}}}
    result = run_analysis(analysis, images, selections)
    anchor = result["anchors"][0]
    # Origin has 4 bad columns for each; moving right adds B's errors, so A wins
    # at the origin only by B's larger amplitude. Moving 4 px left removes B's columns.
    assert result["status"] == "ok" and anchor["status"] == "reversed"
    assert anchor["baselineMargin"] > 0 > anchor["witnessMargin"]
    assert (anchor["dx"], anchor["dy"], anchor["reversalRadius"]) == (-4, -4, 4)
    analysis["selections"] = {"roi": "e"}
    assert run_analysis(analysis, images, selections)["status"] == "invalid"
