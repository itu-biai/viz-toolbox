"""Selections, masks and profiles in continuous native-pixel coordinates.

Pixel (i, j) covers [i, i + 1) x [j, j + 1); area selections include a pixel
when its centre lies inside the shape. See docs/protocol.md.
"""

import math
from dataclasses import dataclass

import numpy as np


@dataclass
class Raster:
    x0: int
    y0: int
    mask: np.ndarray

    @property
    def count(self):
        return int(self.mask.sum())

    def region(self, image):
        height, width = self.mask.shape
        return image[self.y0 : self.y0 + height, self.x0 : self.x0 + width]


def bounds(selection):
    shape = selection["shape"]
    if shape == "polygon":
        xs = [point[0] for point in selection["points"]]
        ys = [point[1] for point in selection["points"]]
        return min(xs), min(ys), max(xs), max(ys)
    if shape == "line":
        return (
            min(selection["x0"], selection["x1"]),
            min(selection["y0"], selection["y1"]),
            max(selection["x0"], selection["x1"]),
            max(selection["y0"], selection["y1"]),
        )
    return (
        selection["x"],
        selection["y"],
        selection["x"] + selection["w"],
        selection["y"] + selection["h"],
    )


def _polygon_contains(px, py, points):
    inside = np.zeros(px.shape, dtype=bool)
    count = len(points)
    for i in range(count):
        xi, yi = points[i]
        xj, yj = points[i - 1]
        straddles = (yi > py) != (yj > py)
        if yj == yi:
            continue
        crossing = px < (xj - xi) * (py - yi) / (yj - yi) + xi
        inside ^= straddles & crossing
    return inside


def rasterize(selection, width, height):
    shape = selection["shape"]
    if shape == "line":
        raise ValueError("Only rect, ellipse and polygon selections have an area.")
    left, top, right, bottom = bounds(selection)
    x0 = max(0, math.floor(left))
    y0 = max(0, math.floor(top))
    x1 = min(width, math.ceil(right))
    y1 = min(height, math.ceil(bottom))
    w = max(0, x1 - x0)
    h = max(0, y1 - y0)
    py, px = np.mgrid[0:h, 0:w].astype(np.float64)
    px += x0 + 0.5
    py += y0 + 0.5
    if shape == "rect":
        mask = (
            (px >= selection["x"])
            & (px < selection["x"] + selection["w"])
            & (py >= selection["y"])
            & (py < selection["y"] + selection["h"])
        )
    elif shape == "ellipse":
        a = selection["w"] / 2
        b = selection["h"] / 2
        if a > 0 and b > 0:
            dx = (px - (selection["x"] + a)) / a
            dy = (py - (selection["y"] + b)) / b
            mask = dx * dx + dy * dy <= 1
        else:
            mask = np.zeros((h, w), dtype=bool)
    elif shape == "polygon":
        mask = _polygon_contains(px, py, selection["points"])
    else:
        raise ValueError(f"Unknown selection shape: {shape}.")
    return Raster(x0, y0, mask)


def masked_values(image, raster):
    values = raster.region(image)[raster.mask].astype(np.float64)
    finite = np.isfinite(values)
    return values[finite], int((~finite).sum())


def _bilinear(image, x, y):
    height, width = image.shape
    ix = np.clip(x - 0.5, 0, width - 1)
    iy = np.clip(y - 0.5, 0, height - 1)
    x0 = np.floor(ix).astype(int)
    y0 = np.floor(iy).astype(int)
    x1 = np.minimum(width - 1, x0 + 1)
    y1 = np.minimum(height - 1, y0 + 1)
    fx = ix - x0
    fy = iy - y0
    data = image.astype(np.float64)
    return (
        data[y0, x0] * (1 - fx) * (1 - fy)
        + data[y0, x1] * fx * (1 - fy)
        + data[y1, x0] * (1 - fx) * fy
        + data[y1, x1] * fx * fy
    )


def sample_profile(image, line, thickness=1):
    """Return (values, distance in pixels, length in pixels) along a line."""
    dx = line["x1"] - line["x0"]
    dy = line["y1"] - line["y0"]
    length = math.hypot(dx, dy)
    count = max(2, math.floor(length + 0.5) + 1)
    nx, ny = (dx / length, dy / length) if length > 0 else (1.0, 0.0)
    t = np.arange(count) / (count - 1)
    cx = line["x0"] + dx * t
    cy = line["y0"] + dy * t
    total = np.zeros(count)
    for k in range(thickness):
        offset = k - (thickness - 1) / 2
        total += _bilinear(image, cx - ny * offset, cy + nx * offset)
    return total / thickness, length * t, length


def resolve_selection(selection, width, height, pixel_spacing=None):
    """Convert a protocol selection with fraction or mm units to native pixels."""
    units = selection.get("units", "pixel")
    resolved = {key: value for key, value in selection.items() if key not in ("units", "relativeTo")}
    if units == "pixel":
        return resolved
    if units == "fraction":
        sx, sy, ox, oy = width, height, 0.0, 0.0
    elif units == "mm":
        if not pixel_spacing:
            raise ValueError(f"Selection {selection['id']} is in mm but the image has no pixel spacing.")
        sx, sy = 1 / pixel_spacing["column"], 1 / pixel_spacing["row"]
        ox, oy = width / 2, height / 2
    else:
        raise ValueError(f"Unknown selection units: {units}.")
    for key in ("x", "x0", "x1"):
        if key in resolved:
            resolved[key] = ox + resolved[key] * sx
    for key in ("y", "y0", "y1"):
        if key in resolved:
            resolved[key] = oy + resolved[key] * sy
    if "w" in resolved:
        resolved["w"] = resolved["w"] * sx
    if "h" in resolved:
        resolved["h"] = resolved["h"] * sy
    if "points" in resolved:
        resolved["points"] = [[ox + x * sx, oy + y * sy] for x, y in resolved["points"]]
    return resolved
