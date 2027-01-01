"""Decode images to float32 arrays with the same values the browser produces."""

import hashlib
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
DICOM_SUFFIXES = {".dcm", ".dicom"}
TIFF_SUFFIXES = {".tif", ".tiff"}


@dataclass
class LoadedImage:
    id: str
    name: str
    data: np.ndarray
    sha256: str
    format: str
    bit_depth: int
    unit: str | None = None
    pixel_spacing: dict | None = None
    frame: int = 0
    frame_count: int = 1
    sources: list = field(default_factory=list)
    example: bool = False
    channels: dict | None = None
    value_offset: float = 0

    def apply_value_offset(self, offset):
        """Add offset to the stored values, as the browser does before analysis."""
        if not offset:
            return
        if self.channels:
            raise ValueError(f"{self.name} is a colour image; a value offset applies to single-channel images only.")
        self.data = (self.data + np.float32(offset)).astype(np.float32)
        self.value_offset = offset

    @property
    def width(self):
        return int(self.data.shape[1])

    @property
    def height(self):
        return int(self.data.shape[0])

    def record(self):
        record = {
            "id": self.id,
            "name": self.name,
            "sha256": self.sha256,
            "width": self.width,
            "height": self.height,
            "unit": self.unit,
            "pixelSpacing": self.pixel_spacing,
            "format": self.format,
            "bitDepth": self.bit_depth,
            "frame": self.frame,
            "frameCount": self.frame_count,
        }
        if self.sources:
            record["sources"] = self.sources
        if self.example:
            record["example"] = True
        if self.value_offset:
            record["valueOffset"] = self.value_offset
        return record


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def series_hash(source_hashes):
    return hashlib.sha256("\n".join(source_hashes).encode()).hexdigest()


def luminance(rgb):
    rgb = np.asarray(rgb, dtype=np.float64)
    return (0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]).astype(np.float32)


def colour_planes(rgb):
    """Red, green and blue planes, or None when every pixel is grey, as in the browser."""
    red, green, blue = (np.asarray(rgb[..., index], dtype=np.float32) for index in range(3))
    if np.array_equal(red, green) and np.array_equal(green, blue):
        return None
    return {"red": red, "green": green, "blue": blue}


def _is_dicom(path, head):
    return path.suffix.lower() in DICOM_SUFFIXES or head[128:132] == b"DICM"


def _read_png_or_browser_image(path, head):
    from PIL import Image

    if head.startswith(PNG_SIGNATURE) and head[24] == 16:
        if head[25] not in (0, 4):
            raise ValueError("16-bit colour PNG is not supported in Python; convert it to grayscale.")
        with Image.open(path) as image:
            data = np.asarray(image, dtype=np.float32)
        if data.ndim == 3:
            data = data[..., 0]
        return data, None, "PNG", 16
    with Image.open(path) as image:
        rgb = np.asarray(image.convert("RGB"))
        return luminance(rgb), colour_planes(rgb), "browser image", 8


def _read_tiff(path):
    import tifffile

    values = tifffile.imread(path)
    bits = values.dtype.itemsize * 8
    if values.ndim == 3 and values.shape[-1] in (3, 4):
        return luminance(values[..., :3]), colour_planes(values), "TIFF", bits
    if values.ndim != 2:
        raise ValueError(f"Unsupported TIFF dimensions {values.shape} in {path}.")
    return values.astype(np.float32), None, "TIFF", bits


def read_image(path, image_id=None, frame=0):
    """Decode one file. DICOM series use read_dicom_series."""
    path = Path(path)
    if path.is_dir():
        return read_dicom_series(sorted(p for p in path.iterdir() if p.is_file()), image_id, frame, path.name)
    with path.open("rb") as handle:
        head = handle.read(132)
    if _is_dicom(path, head):
        from .dicom import read_dicom

        decoded = read_dicom(path, frame)
        return LoadedImage(
            id=image_id or path.stem,
            name=path.name,
            sha256=sha256_file(path),
            **decoded,
        )
    if head[:2] in (b"II", b"MM"):
        data, channels, fmt, bits = _read_tiff(path)
    else:
        data, channels, fmt, bits = _read_png_or_browser_image(path, head)
    if frame:
        raise ValueError(f"{path.name} has a single frame.")
    return LoadedImage(
        id=image_id or path.stem,
        name=path.name,
        data=data,
        sha256=sha256_file(path),
        format=fmt,
        bit_depth=bits,
        channels=channels,
    )


def read_dicom_series(paths, image_id=None, frame=0, name=None):
    from .dicom import read_series

    decoded, ordered = read_series(paths, frame)
    sources = [{"name": Path(p).name, "sha256": sha256_file(p)} for p in ordered]
    name = name or Path(ordered[0]).parent.name or "series"
    return LoadedImage(
        id=image_id or name,
        name=name,
        sha256=series_hash([source["sha256"] for source in sources]),
        sources=sources,
        **decoded,
    )
