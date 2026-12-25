import json
from pathlib import Path

import numpy as np
from PIL import Image
from skimage.metrics import peak_signal_noise_ratio, structural_similarity


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "tests" / "fixtures" / "reference.json"


def as_float32(image):
    return np.asarray(image, dtype=np.float32)


def luma_from_example(name):
    image = Image.open(ROOT / "static" / "examples" / name).convert("RGB")
    rgb = np.asarray(image, dtype=np.float32)[224:288, 224:288]
    return as_float32(
        0.2126 * rgb[:, :, 0]
        + 0.7152 * rgb[:, :, 1]
        + 0.0722 * rgb[:, :, 2]
    )


def population_stats(values):
    return {
        "mean": float(np.mean(values)),
        "std": float(np.std(values)),
        "min": float(np.min(values)),
        "max": float(np.max(values)),
        "n": int(values.size),
    }


def image_case(name, reference, candidate):
    reference = as_float32(reference)
    candidate = as_float32(candidate)
    signal = candidate[12:28, 12:28].ravel()
    background = candidate[36:52, 36:52].ravel()
    signal_stats = population_stats(signal)
    background_stats = population_stats(background)
    noise = background_stats["std"]
    signal_mean = signal_stats["mean"]
    delta = np.abs(candidate.astype(np.float64) - reference)
    return {
        "name": name,
        "width": int(reference.shape[1]),
        "height": int(reference.shape[0]),
        "reference": reference.ravel().tolist(),
        "candidate": candidate.ravel().tolist(),
        "expected": {
            "psnr": float(peak_signal_noise_ratio(reference, candidate, data_range=255)),
            "ssim": float(structural_similarity(reference, candidate, data_range=255)),
            "mae": float(np.mean(delta)),
            "rmse": float(np.sqrt(np.mean(delta**2))),
            "maxErr": float(np.max(delta)),
            "histogram16": np.histogram(candidate, bins=16, range=(0, 256))[0].tolist(),
            "signal": signal_stats,
            "background": background_stats,
            "cnr": float(abs(signal_mean - background_stats["mean"]) / noise)
            if noise else None,
            "snr": float(signal_mean / noise) if noise else None,
            "cv": float(signal_stats["std"] / signal_mean * 100)
            if signal_mean > 0 else None,
            "nsd": float(noise / signal_mean * 100) if signal_mean > 0 else None,
        },
    }


def nps_case():
    rng = np.random.default_rng(233)
    image = as_float32(rng.normal(0, 8, (32, 32)))
    centered = image.astype(np.float64) - np.mean(image)
    fft = np.fft.fft2(centered)
    power = np.abs(fft) ** 2 / image.size
    n = image.shape[0]
    bins = n // 2 + 1
    sums = np.zeros(bins)
    counts = np.zeros(bins)
    for y in range(n):
        fy = (y if y <= n / 2 else y - n) / n
        for x in range(n):
            fx = (x if x <= n / 2 else x - n) / n
            radius = np.hypot(fx, fy)
            if radius <= 0.5 + 1e-12:
                index = min(bins - 1, int(np.floor(radius * n + 0.5)))
                sums[index] += power[y, x]
                counts[index] += 1
    radial = np.divide(sums, counts, out=np.zeros_like(sums), where=counts > 0)
    radial[0] = 0
    return {
        "size": n,
        "data": centered.ravel().tolist(),
        "powerSum": float(np.sum(power)),
        "radial": radial.tolist(),
    }


def physical_nps_case():
    rng = np.random.default_rng(92233)
    size = 32
    dx, dy = 0.8, 0.7
    patches = rng.normal(20, 9, (8, size, size)).astype(np.float32)
    y, x = np.mgrid[:size, :size]
    design = np.column_stack((np.ones(size * size), x.ravel(), y.ravel()))
    cases = {}
    for detrend, hann in (("mean", True), ("plane", False)):
        power = np.zeros((size, size), dtype=np.float64)
        roi_variance = 0
        weighted_variance = 0
        window = np.outer(np.hanning(size), np.hanning(size)) if hann else np.ones((size, size))
        window_power = np.mean(window**2)
        for patch in patches:
            values = patch.astype(np.float64)
            if detrend == "plane":
                coefficients = np.linalg.lstsq(design, values.ravel(), rcond=None)[0]
                residual = values - (design @ coefficients).reshape(size, size)
            else:
                residual = values - np.mean(values)
            roi_variance += np.mean(residual**2) / len(patches)
            weighted_variance += np.mean((residual * window) ** 2) / window_power / len(patches)
            power += dx * dy * np.abs(np.fft.fft2(residual * window)) ** 2
        power /= size * size * window_power * len(patches)
        bins = size // 2 + 1
        frequencies = np.linspace(0, min(0.5 / dx, 0.5 / dy), bins)
        sums = np.zeros(bins)
        counts = np.zeros(bins)
        for row in range(size):
            fy = (row if row <= size / 2 else row - size) / (size * dy)
            for column in range(size):
                fx = (column if column <= size / 2 else column - size) / (size * dx)
                radius = np.hypot(fx, fy)
                if radius <= frequencies[-1] + 1e-12:
                    index = min(bins - 1, int(np.floor(radius / frequencies[1] + 0.5)))
                    sums[index] += power[row, column]
                    counts[index] += 1
        radial = np.divide(sums, counts, out=np.zeros_like(sums), where=counts > 0)
        radial[0] = 0
        cases[f"{detrend}_{'hann' if hann else 'plain'}"] = {
            "radial": radial.tolist(),
            "integratedVariance": float(np.sum(power) / (size * size * dx * dy)),
            "roiVariance": float(roi_variance),
            "weightedVariance": float(weighted_variance),
        }
    return {"size": size, "dx": dx, "dy": dy, "patches": patches.tolist(), "cases": cases}


def main():
    y, x = np.mgrid[:64, :64]
    rng = np.random.default_rng(42)
    ramp = as_float32(20 + 2 * x + y)
    noise = as_float32(np.clip(100 + rng.normal(0, 12, (64, 64)), 0, 255))
    edge = as_float32(np.where(x < 32, 45, 185) + np.where(y < 24, 0, 8))
    cases = [
        image_case("constant", np.full((64, 64), 100), np.full((64, 64), 101)),
        image_case("ramp", ramp, ramp + np.where((x > 24) & (x < 40), 3, 0)),
        image_case("noise", noise, as_float32(noise + rng.normal(0, 2, (64, 64)))),
        image_case("edges", edge, np.roll(edge, 1, axis=1)),
        image_case("ct_example", luma_from_example("gt.png"), luma_from_example("FDK.png")),
    ]
    wide = as_float32(np.add.outer(np.arange(1024), np.arange(1024)) % 256)
    fixture = {
        "cases": cases,
        "nps": nps_case(),
        "physicalNps": physical_nps_case(),
        "native1024": {
            "psnr": float(peak_signal_noise_ratio(wide, wide + 1, data_range=255)),
            "ssim": float(structural_similarity(wide, wide + 1, data_range=255)),
        },
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(fixture, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
