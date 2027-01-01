"""Run workspace analyses on decoded images. Mirrors assets/js/analysis.js."""

import copy
import math

import numpy as np

from . import metrics
from .geometry import masked_values, rasterize, sample_profile
from .roi_robustness import (
    GUARD_DEFAULTS,
    ROBUSTNESS_METRICS,
    anchor_scores,
    grid_anchors,
    pair_margins,
    search_margins,
    summarize_anchors,
    translation_grid,
)

ANALYSIS_VERSION = 1

DEFAULT_PARAMETERS = {
    "local-quality": {
        "dataRange": {"mode": "reference", "value": None},
        "winSize": 7, "K1": 0.01, "K2": 0.03, "threshold": 0.8,
    },
    "quality": {
        "dataRange": {"mode": "reference", "value": None},
        "winSize": 7,
        "K1": 0.01,
        "K2": 0.03,
    },
    "contrast": {},
    "statistics": {"bins": 64, "range": {"mode": "shared", "min": None, "max": None}, "channel": "value"},
    "profile": {"thickness": 1},
    "mtf": {"axis": "x", "frequencyUnit": "mm"},
    "nps": {"size": 32, "detrend": "mean", "hann": False, "pool": False, "pixelSpacing": None, "frequencyUnit": "mm"},
    "difference": {"mode": "absolute", "gain": 1, "colormap": "magma"},
    "zoom": {"factor": 4},
    "roi-robustness": {
        "metric": "ssim",
        "dataRange": {"mode": "reference", "value": None},
        "winSize": 7, "K1": 0.01, "K2": 0.03,
        "radius": 8, "tolerance": 1e-6, "guardBand": None,
        "grid": {"side": 64, "stride": 32, "maxAnchors": 8, "minimumFraction": 0.95,
                 "lower": None, "upper": None},
    },
}

DEFAULT_PARAMETERS["masked-statistics"] = DEFAULT_PARAMETERS["statistics"]
NEEDS_REFERENCE = {"masked-statistics", "quality", "local-quality", "difference", "roi-robustness"}


class InvalidAnalysis(ValueError):
    pass


def with_defaults(analysis_type, parameters):
    merged = copy.deepcopy(DEFAULT_PARAMETERS[analysis_type])
    for key, value in (parameters or {}).items():
        if isinstance(merged.get(key), dict) and isinstance(value, dict):
            merged[key] = {**merged[key], **value}
        else:
            merged[key] = value
    return merged


def _finite_range(data):
    finite = data[np.isfinite(data)]
    if finite.size == 0:
        return None
    return float(finite.min()), float(finite.max())


def resolve_data_range(setting, reference, candidate):
    if setting["mode"] == "fixed":
        return setting["value"]
    reference_range = _finite_range(reference)
    if reference_range is None:
        return float("nan")
    if setting["mode"] == "pair":
        candidate_range = _finite_range(candidate) or reference_range
        return max(reference_range[1], candidate_range[1]) - min(reference_range[0], candidate_range[0])
    return reference_range[1] - reference_range[0]


def _same_spacing(a, b):
    if not a or not b:
        return True

    def close(u, v):
        return abs(u - v) <= 1e-6 * max(1, abs(u))

    return close(a["row"], b["row"]) and close(a["column"], b["column"])


def check_compatible(images):
    first, *rest = images
    for image in rest:
        if image.data.shape != first.data.shape:
            h, w = image.data.shape
            fh, fw = first.data.shape
            raise InvalidAnalysis(
                f"{image.name} is {w}×{h} but {first.name} is {fw}×{fh}. Register or resample them first."
            )
        if not _same_spacing(image.pixel_spacing, first.pixel_spacing):
            raise InvalidAnalysis(
                f"{image.name} and {first.name} have different pixel spacing. Register or resample them first."
            )


def _area(selections, selection_id, role, required):
    if not selection_id:
        if required:
            raise InvalidAnalysis(f"Choose a selection for {role}.")
        return None
    selection = selections.get(selection_id)
    if selection is None:
        raise InvalidAnalysis(f"Selection {selection_id} for {role} does not exist.")
    if selection["shape"] == "line":
        raise InvalidAnalysis(f"{selection['name']} is a line; {role} needs an area.")
    return selection


def _full_raster(image):
    height, width = image.data.shape
    return rasterize({"shape": "rect", "x": 0, "y": 0, "w": width, "h": height}, width, height)


def _quality(images, reference, selections, bindings, parameters):
    roi = _area(selections, bindings.get("roi"), "roi", False)
    per_image = {}
    for image in images:
        data_range = resolve_data_range(parameters["dataRange"], reference.data, image.data)
        if not data_range or not data_range > 0:
            raise InvalidAnalysis("The PSNR/SSIM data range must be positive.")
        options = {"win_size": parameters["winSize"], "k1": parameters["K1"], "k2": parameters["K2"]}
        result = {
            "dataRange": data_range,
            "psnr": metrics.psnr(image.data, reference.data, data_range),
            "ssim": metrics.ssim(image.data, reference.data, data_range, **options),
            "roiPsnr": None,
            "roiSsim": None,
        }
        if roi:
            height, width = image.data.shape
            raster = rasterize(roi, width, height)
            a = raster.region(image.data)
            b = raster.region(reference.data)
            result["roiPsnr"] = metrics.psnr(a[raster.mask], b[raster.mask], data_range)
            if roi["shape"] == "rect":
                result["roiSsim"] = metrics.ssim(a, b, data_range, **options)
        per_image[image.id] = result
    return {"perImage": per_image}


def _local_quality(images, reference, selections, bindings, parameters):
    roi = _area(selections, bindings.get("roi"), "roi", False)
    size = parameters["winSize"]
    if isinstance(size, bool) or not isinstance(size, int) or size < 3 or size % 2 == 0:
        raise InvalidAnalysis("SSIM window must be an odd integer of at least 3 pixels.")
    threshold = parameters["threshold"]
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not math.isfinite(threshold) or not -1 <= threshold <= 1:
        raise InvalidAnalysis("SSIM threshold must be between -1 and 1.")
    if any(isinstance(parameters[key], bool) or not isinstance(parameters[key], (int, float)) or not math.isfinite(parameters[key]) or parameters[key] <= 0
           for key in ("K1", "K2")):
        raise InvalidAnalysis("SSIM stability constants must be finite and positive.")
    if not isinstance(parameters["dataRange"], dict) or parameters["dataRange"].get("mode") not in ("reference", "pair", "fixed"):
        raise InvalidAnalysis("Unknown SSIM data range mode.")
    per_image = {}
    for image in images:
        data_range = resolve_data_range(parameters["dataRange"], reference.data, image.data)
        if isinstance(data_range, bool) or not isinstance(data_range, (int, float)) or not math.isfinite(data_range) or data_range <= 0:
            raise InvalidAnalysis("The SSIM data range must be finite and positive.")
        height, width = image.data.shape
        raster = rasterize(roi, width, height) if roi else _full_raster(image)
        if min(raster.mask.shape, default=0) < size:
            per_image[image.id] = {"error": "No complete SSIM window fits inside the image or ROI."}
            continue
        a = np.where(raster.mask, raster.region(image.data), np.nan)
        b = np.where(raster.mask, raster.region(reference.data), np.nan)
        score = metrics.ssim_map(a, b, data_range, size, parameters["K1"], parameters["K2"])
        values = score[np.isfinite(score)]
        if not values.size:
            per_image[image.id] = {"error": "No finite SSIM windows remain. Check the ROI size and image padding."}
            continue
        worst_y, worst_x = np.unravel_index(np.argmin(np.where(np.isfinite(score), score, np.inf)), score.shape)
        ordered = np.sort(values)
        tail_count = max(1, math.ceil(values.size * 0.05))
        per_image[image.id] = {
            "dataRange": data_range, **metrics.summary(values),
            "p05": float(np.percentile(values, 5)),
            "lowerTailMean": float(np.mean(ordered[:tail_count])),
            "belowThresholdPercent": float(100 * np.count_nonzero(values < threshold) / values.size),
            "worstX": float(raster.x0 + worst_x + 0.5),
            "worstY": float(raster.y0 + worst_y + 0.5),
        }
    return {"perImage": per_image}


def _contrast(images, reference, selections, bindings, parameters):
    signal = _area(selections, bindings.get("signal"), "signal", True)
    background = _area(selections, bindings.get("background"), "background", True)
    per_image = {}
    for image in images:
        height, width = image.data.shape
        s, s_excluded = masked_values(image.data, rasterize(signal, width, height))
        b, b_excluded = masked_values(image.data, rasterize(background, width, height))
        per_image[image.id] = {
            **metrics.contrast(s, b),
            "nSignal": int(s.size),
            "nBackground": int(b.size),
            "excluded": s_excluded + b_excluded,
        }
    return {"perImage": per_image}


CHANNELS = ("value", "red", "green", "blue")


def channel_data(image, channel):
    """Greyscale images carry no colour planes, so every channel of theirs is the measured value."""
    if channel == "value":
        return image.data
    return (getattr(image, "channels", None) or {}).get(channel, image.data)


def _statistics(images, reference, selections, bindings, parameters):
    roi = _area(selections, bindings.get("roi"), "roi", False)
    channel = parameters.get("channel", "value")
    if channel not in CHANNELS:
        raise InvalidAnalysis(f"Unknown histogram channel {channel}.")
    samples = []
    for image in images:
        height, width = image.data.shape
        raster = rasterize(roi, width, height) if roi else _full_raster(image)
        if reference is not None:
            if image.id == reference.id:
                raise InvalidAnalysis("Exclude the mask from measured images.")
            mask = raster.region(reference.data)
            raster.mask &= np.isfinite(mask) & (mask != 0)
        samples.append(masked_values(channel_data(image, channel), raster))
    setting = parameters["range"]
    if setting["mode"] == "fixed":
        low, high = setting["min"], setting["max"]
    else:
        pooled = [values for values, _ in samples if values.size]
        if not pooled:
            raise InvalidAnalysis("The selection has no finite pixels.")
        low = float(min(values.min() for values in pooled))
        high = float(max(values.max() for values in pooled))
        if low == high:
            low -= 0.5
            high += 0.5
    if low is None or high is None or not high > low:
        raise InvalidAnalysis("The histogram range must have max above min.")
    bins = parameters["bins"]
    if not isinstance(bins, int) or bins < 1:
        raise InvalidAnalysis("Histogram bins must be a positive integer.")
    per_image = {}
    for image, (values, excluded) in zip(images, samples):
        counts, edges = np.histogram(values, bins=bins, range=(low, high))
        per_image[image.id] = {
            **metrics.summary(values),
            "excluded": excluded,
            "counts": counts.astype(float).tolist(),
            "edges": edges.tolist(),
        }
    return {"range": {"min": low, "max": high}, "perImage": per_image}


def _profile(images, reference, selections, bindings, parameters):
    line = selections.get(bindings.get("line"))
    if not line or line["shape"] != "line":
        raise InvalidAnalysis("Choose a line selection.")
    thickness = parameters["thickness"]
    if not isinstance(thickness, int) or thickness < 1:
        raise InvalidAnalysis("Profile thickness must be a positive integer.")
    axis = None
    per_image = {}
    for image in images:
        values, distance, length = sample_profile(image.data, line, thickness)
        if axis is None:
            spacing = image.pixel_spacing
            physical = (
                math.hypot((line["x1"] - line["x0"]) * spacing["column"], (line["y1"] - line["y0"]) * spacing["row"])
                if spacing
                else None
            )
            axis = {
                "distancePx": distance.tolist(),
                "distanceMm": None
                if physical is None
                else [(d / length) * physical if length > 0 else 0 for d in distance],
            }
        per_image[image.id] = {"values": values.tolist()}
    return {"axis": axis, "perImage": per_image}


def extract_patches(image, selection, size):
    height, width = image.data.shape
    raster = rasterize(selection, width, height)
    region = raster.region(image.data)
    rows, columns = raster.mask.shape
    patches = []
    for y in range(0, rows - size + 1, size):
        for x in range(0, columns - size + 1, size):
            patch = region[y : y + size, x : x + size]
            if raster.mask[y : y + size, x : x + size].all() and np.isfinite(patch).all():
                patches.append(patch.astype(np.float64))
    return patches


def _nps(images, reference, selections, bindings, parameters):
    if parameters["frequencyUnit"] not in ("mm", "pixel"):
        raise InvalidAnalysis("NPS frequency unit must be mm or pixel.")
    ids = bindings.get("rois") or []
    if isinstance(ids, str):
        ids = [ids]
    if not ids:
        raise InvalidAnalysis("Choose at least one ROI for the NPS.")
    rois = [_area(selections, selection_id, "rois", True) for selection_id in ids]
    size = parameters["size"]
    if not isinstance(size, int) or size < 2 or size & (size - 1):
        raise InvalidAnalysis("NPS patch size must be a power of two.")
    per_image = {}
    pooled = []
    pooled_spacing = None
    for image in images:
        spacing = ({"row": 1.0, "column": 1.0} if parameters["frequencyUnit"] == "pixel"
                   else parameters.get("pixelSpacing") or image.pixel_spacing)
        if not spacing or not spacing.get("row", 0) > 0 or not spacing.get("column", 0) > 0:
            raise InvalidAnalysis(f"{image.name} has no pixel spacing. Enter it in the NPS parameters.")
        patches = [patch for roi in rois for patch in extract_patches(image, roi, size)]
        if not patches:
            per_image[image.id] = {"error": f"No complete {size}×{size} patch fits inside the ROIs."}
            continue
        if pooled_spacing and not _same_spacing(pooled_spacing, spacing):
            raise InvalidAnalysis("Pooled NPS images must share pixel spacing.")
        pooled_spacing = spacing
        pooled.extend(patches)
        per_image[image.id] = metrics.nps_ensemble(
            patches, spacing["column"], spacing["row"], parameters["detrend"], parameters["hann"]
        )
    result = {"perImage": per_image}
    if parameters["pool"] and pooled:
        result["pooled"] = metrics.nps_ensemble(
            pooled, pooled_spacing["column"], pooled_spacing["row"], parameters["detrend"], parameters["hann"]
        )
    return result


def _difference(images, reference, selections, bindings, parameters):
    roi = _area(selections, bindings.get("roi"), "roi", False)
    per_image = {}
    for image in images:
        height, width = image.data.shape
        raster = rasterize(roi, width, height) if roi else _full_raster(image)
        delta = (
            raster.region(image.data).astype(np.float64) - raster.region(reference.data).astype(np.float64)
        )[raster.mask]
        finite = delta[np.isfinite(delta)]
        n = int(finite.size)
        nan = float("nan")
        per_image[image.id] = {
            "n": n,
            "excluded": int(delta.size - n),
            "meanSigned": float(np.mean(finite)) if n else nan,
            "mae": float(np.mean(np.abs(finite))) if n else nan,
            "rmse": float(np.sqrt(np.mean(finite * finite))) if n else nan,
            "maxErr": float(np.max(np.abs(finite))) if n else nan,
        }
    return {"perImage": per_image}


def _zoom(images, reference, selections, bindings, parameters):
    _area(selections, bindings.get("region"), "region", True)
    return {"perImage": {}}


def _is_number(value):
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def _is_int(value):
    return not isinstance(value, bool) and isinstance(value, int)


def _validate_ssim(parameters):
    size = parameters["winSize"]
    if not _is_int(size) or size < 3 or size % 2 == 0:
        raise InvalidAnalysis("SSIM window must be an odd integer of at least 3 pixels.")
    if any(not _is_number(parameters[key]) or parameters[key] <= 0 for key in ("K1", "K2")):
        raise InvalidAnalysis("SSIM stability constants must be finite and positive.")
    if not isinstance(parameters["dataRange"], dict) or parameters["dataRange"].get("mode") not in ("reference", "pair", "fixed"):
        raise InvalidAnalysis("Unknown SSIM data range mode.")


def _selection_rect(selection, width, height):
    if selection["shape"] != "rect":
        raise InvalidAnalysis("ROI robustness moves a rectangle; choose a rectangle ROI.")
    raster = rasterize(selection, width, height)
    rows = np.flatnonzero(raster.mask.any(axis=1))
    columns = np.flatnonzero(raster.mask.any(axis=0))
    if not rows.size:
        raise InvalidAnalysis("The ROI contains no pixels.")
    return {"x": int(raster.x0 + columns[0]), "y": int(raster.y0 + rows[0]),
            "w": int(columns[-1] - columns[0] + 1), "h": int(rows[-1] - rows[0] + 1)}


def _robustness_anchors(images, reference, roi, parameters):
    height, width = reference.data.shape
    radius = parameters["radius"]
    if roi:
        rect = _selection_rect(roi, width, height)
        if (rect["x"] - radius < 0 or rect["y"] - radius < 0
                or rect["x"] + rect["w"] + radius > width or rect["y"] + rect["h"] + radius > height):
            raise InvalidAnalysis("The ROI moved by the search radius must stay inside the image.")
        return "selection", [rect], None
    grid = parameters["grid"]
    if (not _is_int(grid.get("side")) or grid["side"] < 1 or not _is_int(grid.get("stride")) or grid["stride"] < 1
            or not _is_int(grid.get("maxAnchors")) or grid["maxAnchors"] < 1
            or not _is_number(grid.get("minimumFraction")) or not 0 <= grid["minimumFraction"] <= 1):
        raise InvalidAnalysis("Grid scan needs integer side, stride and anchor count, and a fraction in [0, 1].")
    anchors, count = grid_anchors(reference.data, [image.data for image in images], grid, radius)
    return "grid", anchors, count


def _psnr_db(mse, data_range):
    if not math.isfinite(mse):
        return float("nan")
    return float("inf") if mse == 0 else float(10 * np.log10(data_range * data_range / mse))


def _roi_robustness(images, reference, selections, bindings, parameters):
    if len(images) != 2:
        raise InvalidAnalysis("Choose exactly two images to compare: A, then B.")
    metric = parameters["metric"]
    if metric not in ROBUSTNESS_METRICS:
        raise InvalidAnalysis(f"Unknown robustness metric {metric}.")
    _validate_ssim(parameters)
    radius = parameters["radius"]
    if not _is_int(radius) or not 0 <= radius <= 64:
        raise InvalidAnalysis("Search radius must be an integer from 0 to 64 pixels.")
    tolerance = parameters["tolerance"]
    if not _is_number(tolerance) or tolerance < 0:
        raise InvalidAnalysis("Tie tolerance must be finite and non-negative.")
    guard = GUARD_DEFAULTS[metric] if parameters["guardBand"] is None else parameters["guardBand"]
    if not _is_number(guard) or guard < 0:
        raise InvalidAnalysis("Guard band must be finite and non-negative.")
    ranges = [resolve_data_range(parameters["dataRange"], reference.data, image.data) for image in images]
    if not all(_is_number(value) and value > 0 for value in ranges):
        raise InvalidAnalysis("The data range must be finite and positive.")
    roi = _area(selections, bindings.get("roi"), "roi", False)
    mode, anchors, eligible = _robustness_anchors(images, reference, roi, parameters)
    minimum = 1 if metric == "psnr" else parameters["winSize"]
    if any(anchor["w"] < minimum or anchor["h"] < minimum for anchor in anchors):
        raise InvalidAnalysis("The ROI is smaller than the SSIM window.")
    offsets = translation_grid(radius)
    origin = int(np.flatnonzero(np.all(offsets == 0, axis=1))[0])
    scores = [anchor_scores(image.data, reference.data, anchors, offsets, metric, ranges[index],
                            parameters["winSize"], parameters["K1"], parameters["K2"])
              for index, image in enumerate(images)]
    margins = pair_margins(scores[0], scores[1], metric) if anchors else np.empty((0, len(offsets)))

    def shown(value, index):
        return _psnr_db(float(value), ranges[index]) if metric == "psnr" else float(value)

    records = []
    for a, anchor in enumerate(anchors):
        result = search_margins(margins[a], offsets, tolerance, guard)
        witness = -1
        if result.status == "reversed":
            witness = int(np.flatnonzero((offsets[:, 0] == result.dx) & (offsets[:, 1] == result.dy))[0])
        records.append({
            **anchor,
            "status": result.status, "baselineMargin": result.baseline_margin,
            "reversalRadius": result.radius, "dx": result.dx, "dy": result.dy,
            "witnessMargin": result.witness_margin, "minMargin": result.min_margin,
            "maxMargin": result.max_margin, "ambiguousOffsets": result.ambiguous_offset_count,
            "scoreA": shown(scores[0][a, origin], 0), "scoreB": shown(scores[1][a, origin], 1),
            "witnessScoreA": None if witness < 0 else shown(scores[0][a, witness], 0),
            "witnessScoreB": None if witness < 0 else shown(scores[1][a, witness], 1),
            "margins": margins[a].tolist(),
        })
    return {
        "metric": metric, "mode": mode, "searchRadius": radius, "tolerance": tolerance,
        "guardBand": guard, "dataRange": ranges, "eligibleAnchors": eligible,
        "anchors": records, "summary": summarize_anchors(records),
    }


def _checked_transfer(profile, spacing):
    if not np.isfinite(profile).all() or profile[0] == profile[-1]:
        raise InvalidAnalysis("The edge must be finite and have different endpoint means.")
    return metrics.edge_transfer(profile, spacing)


def _disk_transfer(image, roi, unit):
    if roi["shape"] != "ellipse" or roi["w"] != roi["h"] or roi["w"] < 16:
        raise InvalidAnalysis("Fit a circular ellipse at least 16 pixels across to the insert.")
    spacing = 1 if unit == "pixel" else (image.pixel_spacing or {}).get("column", 0)
    if not spacing > 0 or (unit == "mm" and image.pixel_spacing["row"] != spacing):
        raise InvalidAnalysis("Disk TTF requires square pixels with known spacing or cycles/pixel.")
    radius = roi["w"] / 2
    cx, cy = roi["x"] + radius, roi["y"] + radius
    half = math.floor(radius / 2)
    outer = radius + half
    if min(cx, cy, image.width - cx, image.height - cy) < outer:
        raise InvalidAnalysis("The disk and its surrounding ring must fit inside the image.")
    y, x = np.ogrid[math.floor(cy-outer):math.ceil(cy+outer), math.floor(cx-outer):math.ceil(cx+outer)]
    bins = np.floor(np.sqrt((x+0.5-cx)**2 + (y+0.5-cy)**2) - radius + half).astype(int)
    keep = (bins >= 0) & (bins < 2 * half)
    totals = np.bincount(bins[keep], weights=image.data[y, x][keep], minlength=2*half)
    counts = np.bincount(bins[keep], minlength=2*half)
    return _checked_transfer(totals / counts, spacing)


def _mtf(images, reference, selections, bindings, parameters):
    roi = _area(selections, bindings.get("roi"), "roi", True)
    axis, unit = parameters["axis"], parameters["frequencyUnit"]
    if axis not in ("x", "y", "radial") or unit not in ("mm", "pixel"):
        raise InvalidAnalysis("Unknown edge axis or frequency unit.")
    if axis == "radial":
        return {"perImage": {image.id: _disk_transfer(image, roi, unit) for image in images}}
    if roi["shape"] != "rect":
        raise InvalidAnalysis("Choose a rectangle covering a straight edge.")
    raster = rasterize(roi, images[0].width, images[0].height)
    if not raster.count:
        raise InvalidAnalysis("The ROI contains no pixels.")
    per_image = {}
    for image in images:
        key = "column" if axis == "x" else "row"
        spacing = 1 if unit == "pixel" else (image.pixel_spacing or {}).get(key, 0)
        if not spacing > 0:
            raise InvalidAnalysis("Enter pixel spacing or choose cycles/pixel.")
        values = raster.region(image.data)[np.ix_(raster.mask.any(axis=1), raster.mask.any(axis=0))]
        if axis == "y":
            values = values.T
        if values.shape[1] < 8 or values.shape[0] < 2:
            raise InvalidAnalysis("Use at least 8 samples across the edge and 2 along it.")
        profile = values.mean(axis=0, dtype=np.float64)
        per_image[image.id] = _checked_transfer(profile, spacing)
    return {"perImage": per_image}


RUNNERS = {
    "mtf": _mtf,
    "local-quality": _local_quality,
    "quality": _quality,
    "contrast": _contrast,
    "statistics": _statistics,
    "masked-statistics": _statistics,
    "profile": _profile,
    "nps": _nps,
    "difference": _difference,
    "zoom": _zoom,
    "roi-robustness": _roi_robustness,
}


def run_analysis(analysis, images, selections):
    """Run one analysis record.

    images maps id to a LoadedImage, selections maps id to a selection record.
    Returns a results record with status ok or invalid.
    """
    try:
        runner = RUNNERS.get(analysis["type"])
        if runner is None:
            raise InvalidAnalysis(f"Unknown analysis type {analysis['type']}.")
        bound = []
        for image_id in analysis["images"]:
            if image_id not in images:
                raise InvalidAnalysis(f"Image {image_id} is not loaded.")
            bound.append(images[image_id])
        if not bound:
            raise InvalidAnalysis("Choose at least one image.")
        reference = None
        if analysis["type"] in NEEDS_REFERENCE:
            reference = images.get(analysis.get("reference"))
            if reference is None:
                raise InvalidAnalysis("Choose a reference image.")
        check_compatible([reference, *bound] if reference else bound)
        output = runner(
            bound,
            reference,
            selections,
            analysis.get("selections") or {},
            with_defaults(analysis["type"], analysis.get("parameters")),
        )
        return {"status": "ok", **output}
    except InvalidAnalysis as error:
        return {"status": "invalid", "message": str(error)}
