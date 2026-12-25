import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pydicom
import tifffile
from PIL import Image
from skimage.metrics import peak_signal_noise_ratio, structural_similarity


ROOT = Path(__file__).resolve().parents[1]


def load_native(path):
    suffix = path.suffix.lower()
    if suffix in (".dcm", ".dicom"):
        dataset = pydicom.dcmread(path)
        values = dataset.pixel_array.astype(np.float64)
        values = values * float(dataset.get("RescaleSlope", 1)) + float(
            dataset.get("RescaleIntercept", 0)
        )
        return values.astype(np.float32)
    if suffix in (".tif", ".tiff"):
        values = tifffile.imread(path)
        if values.ndim == 2:
            return values.astype(np.float32)
        if values.ndim == 3 and values.shape[2] >= 3:
            rgb = values[:, :, :3].astype(np.float64)
        else:
            raise ValueError(f"Unsupported TIFF dimensions: {path}")
    else:
        rgb = np.asarray(Image.open(path).convert("RGB"), dtype=np.float64)
    return (
        0.2126 * rgb[:, :, 0]
        + 0.7152 * rgb[:, :, 1]
        + 0.0722 * rgb[:, :, 2]
    ).astype(np.float32)


def roi_values(image, roi):
    x, y, width, height = roi
    return image[y : y + height, x : x + width].astype(np.float64)


def contrast_reference(image, signal_roi, background_roi):
    signal = roi_values(image, signal_roi)
    background = roi_values(image, background_roi)
    signal_mean = float(np.mean(signal))
    background_mean = float(np.mean(background))
    signal_std = float(np.std(signal))
    background_std = float(np.std(background))
    return {
        "cnr": abs(signal_mean - background_mean) / background_std,
        "snr": signal_mean / background_std,
        "cv": signal_std / signal_mean * 100,
        "nsd": background_std / signal_mean * 100,
    }


def nps_reference(image, locations, size, dx, dy):
    window = np.outer(np.hanning(size), np.hanning(size))
    window_power = np.mean(window**2)
    power = np.zeros((size, size), dtype=np.float64)
    raw_variance = 0.0
    weighted_variance = 0.0
    for x, y in locations:
        patch = image[y : y + size, x : x + size].astype(np.float64)
        residual = patch - np.mean(patch)
        raw_variance += np.mean(residual**2) / len(locations)
        weighted_variance += np.mean((residual * window) ** 2) / window_power / len(locations)
        power += dx * dy * np.abs(np.fft.fft2(residual * window)) ** 2
    power /= size * size * window_power * len(locations)
    max_frequency = min(0.5 / dx, 0.5 / dy)
    radial_sums = np.zeros(size // 2 + 1)
    radial_counts = np.zeros(size // 2 + 1)
    for row in range(size):
        fy = (row if row <= size / 2 else row - size) / (size * dy)
        for column in range(size):
            fx = (column if column <= size / 2 else column - size) / (size * dx)
            radius = np.hypot(fx, fy)
            if radius <= max_frequency + 1e-12:
                index = min(size // 2, int(np.floor(radius / (max_frequency * 2 / size) + 0.5)))
                radial_sums[index] += power[row, column]
                radial_counts[index] += 1
    radial = np.divide(radial_sums, radial_counts, out=np.zeros_like(radial_sums), where=radial_counts > 0)
    radial[0] = 0
    return {
        "integratedVariance": float(np.sum(power) / (size * size * dx * dy)),
        "roiVariance": float(raw_variance),
        "weightedVariance": float(weighted_variance),
        "radial": radial.tolist(),
    }


def main(manifest_path, output_dir):
    manifest = json.loads(manifest_path.read_text())
    source_dir = ROOT / manifest["source"]
    output_dir.mkdir(parents=True, exist_ok=True)
    names = [manifest["reference"], *manifest["candidates"]]
    images = {}
    hashes = {}
    for name in names:
        path = source_dir / name
        image = load_native(path)
        if image.ndim != 2:
            raise ValueError(f"Expected a two-dimensional image: {path}")
        images[name] = image
        hashes[name] = hashlib.sha256(path.read_bytes()).hexdigest()
        image.tofile(output_dir / f"{name}.f32")
    reference = images[manifest["reference"]]
    expected = {}
    for name in manifest["candidates"]:
        candidate = images[name]
        if candidate.shape != reference.shape:
            raise ValueError(f"Image dimensions differ: {name}")
        delta = candidate.astype(np.float64) - reference.astype(np.float64)
        expected[name] = {
            "psnr": float(peak_signal_noise_ratio(reference, candidate, data_range=manifest["dataRange"])),
            "ssim": float(structural_similarity(reference, candidate, data_range=manifest["dataRange"])),
            "mae": float(np.mean(np.abs(delta))),
            "rmse": float(np.sqrt(np.mean(delta**2))),
            "maxErr": float(np.max(np.abs(delta))),
            **contrast_reference(candidate, manifest["signalRoi"], manifest["backgroundRoi"]),
            "nps": nps_reference(
                candidate,
                manifest["npsPatches"],
                manifest["npsSize"],
                *manifest["pixelSpacing"],
            ),
        }
    bundle = {
        "manifest": manifest,
        "shape": list(reference.shape),
        "hashes": hashes,
        "expected": expected,
        "versions": {
            "numpy": np.__version__,
            "scikit-image": __import__("skimage").__version__,
            "Pillow": Image.__version__,
            "pydicom": pydicom.__version__,
            "tifffile": tifffile.__version__,
        },
    }
    (output_dir / "reference.json").write_text(json.dumps(bundle, indent=2) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
