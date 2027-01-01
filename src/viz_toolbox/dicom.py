"""DICOM decoding with the unit, padding and series rules in docs/protocol.md.

Requires the optional dependency group: pip install "viz-toolbox[dicom]".
"""

from pathlib import Path

import numpy as np


def _pydicom():
    try:
        import pydicom
    except ImportError as error:
        raise ImportError('DICOM support needs: pip install "viz-toolbox[dicom]"') from error
    return pydicom


def _functional_item(dataset, frame, sequence, attribute):
    """Find attribute inside a functional group macro, per-frame first, then shared."""
    for groups, index in (
        (dataset.get("PerFrameFunctionalGroupsSequence"), frame),
        (dataset.get("SharedFunctionalGroupsSequence"), 0),
    ):
        if not groups or index >= len(groups):
            continue
        macro = groups[index].get(sequence)
        if macro and attribute in macro[0]:
            return macro[0].get(attribute)
    return None


def _attribute(dataset, frame, sequence, attribute):
    if attribute in dataset:
        return dataset.get(attribute)
    return _functional_item(dataset, frame, sequence, attribute)


CT_STORAGE = {
    "1.2.840.10008.5.1.4.1.1.2",
    "1.2.840.10008.5.1.4.1.1.2.1",
    "1.2.840.10008.5.1.4.1.1.2.2",
}


def value_unit(dataset, frame=0):
    """HU only when stated: Rescale Type HU, or a CT image with a rescale and no Rescale Type."""
    rescale_type = _attribute(dataset, frame, "PixelValueTransformationSequence", "RescaleType")
    if rescale_type:
        text = str(rescale_type).strip()
        return None if text in ("", "US") else text
    has_rescale = _attribute(dataset, frame, "PixelValueTransformationSequence", "RescaleIntercept") is not None
    is_ct = str(dataset.get("Modality", "")).upper() == "CT" or str(dataset.get("SOPClassUID", "")) in CT_STORAGE
    if is_ct and has_rescale:
        return "HU"
    return None


def pixel_spacing(dataset, frame=0):
    spacing = _attribute(dataset, frame, "PixelMeasuresSequence", "PixelSpacing")
    if spacing is None or len(spacing) < 2:
        return None
    row, column = float(spacing[0]), float(spacing[1])
    if row > 0 and column > 0:
        return {"row": row, "column": column}
    return None


def _as_stored(dataset, value):
    """Padding values share the stored pixel representation; implicit VR may read them unsigned."""
    value = int(value)
    bits = int(dataset.get("BitsAllocated", 16))
    if int(dataset.get("PixelRepresentation", 0)) == 1 and value >= 2 ** (bits - 1):
        value -= 2**bits
    return value


def padding_mask(dataset, stored):
    value = dataset.get("PixelPaddingValue")
    if value is None:
        return np.zeros(stored.shape, dtype=bool)
    value = _as_stored(dataset, value)
    limit = dataset.get("PixelPaddingRangeLimit")
    if limit is None:
        return stored == value
    limit = _as_stored(dataset, limit)
    low, high = min(value, limit), max(value, limit)
    return (stored >= low) & (stored <= high)


def frame_count(dataset):
    return int(dataset.get("NumberOfFrames", 1) or 1)


def decode_frame(dataset, frame=0):
    """Return a dict of LoadedImage fields for one frame of one dataset."""
    count = frame_count(dataset)
    if not 0 <= frame < count:
        raise ValueError(f"Frame {frame} is outside 0 to {count - 1}.")
    if int(dataset.get("SamplesPerPixel", 1)) != 1:
        raise ValueError("Only monochrome DICOM is supported.")
    stored = _pydicom().pixels.pixel_array(dataset, index=frame) if count > 1 else dataset.pixel_array
    slope = _attribute(dataset, frame, "PixelValueTransformationSequence", "RescaleSlope")
    intercept = _attribute(dataset, frame, "PixelValueTransformationSequence", "RescaleIntercept")
    slope = 1.0 if slope is None else float(slope)
    intercept = 0.0 if intercept is None else float(intercept)
    values = stored.astype(np.float64) * slope + intercept
    values[padding_mask(dataset, stored)] = np.nan
    float_pixels = "FloatPixelData" in dataset or "DoubleFloatPixelData" in dataset
    return {
        "data": values.astype(np.float32),
        "format": "DICOM",
        "bit_depth": 32 if float_pixels else int(dataset.get("BitsStored", dataset.get("BitsAllocated", 16))),
        "unit": value_unit(dataset, frame),
        "pixel_spacing": pixel_spacing(dataset, frame),
        "frame": frame,
        "frame_count": count,
    }


def read_dicom(path, frame=0):
    return decode_frame(_pydicom().dcmread(path), frame)


def series_key(dataset, name):
    """Sort key: position along the slice normal, then Instance Number, then file name."""
    position = dataset.get("ImagePositionPatient")
    orientation = dataset.get("ImageOrientationPatient")
    instance = dataset.get("InstanceNumber")
    instance = float(instance) if instance is not None else float("inf")
    if position is not None and orientation is not None and len(orientation) == 6:
        row = np.array([float(v) for v in orientation[:3]])
        column = np.array([float(v) for v in orientation[3:]])
        normal = np.cross(row, column)
        return (0, float(np.dot(normal, [float(v) for v in position])), instance, name)
    return (1, 0.0, instance, name)


def read_series(paths, frame=0):
    """Order single-frame files into a series and decode the slice at index frame."""
    pydicom = _pydicom()
    entries = []
    for path in paths:
        path = Path(path)
        dataset = pydicom.dcmread(path, stop_before_pixels=True)
        entries.append((series_key(dataset, path.name), path, dataset))
    if not entries:
        raise ValueError("The series has no files.")
    entries.sort(key=lambda entry: entry[0])
    first = entries[0][2]
    for _, path, dataset in entries[1:]:
        if (dataset.Rows, dataset.Columns) != (first.Rows, first.Columns):
            raise ValueError(f"{path.name} has different dimensions from the rest of the series.")
        if dataset.get("SeriesInstanceUID") != first.get("SeriesInstanceUID"):
            raise ValueError(f"{path.name} belongs to a different series.")
    if not 0 <= frame < len(entries):
        raise ValueError(f"Slice {frame} is outside 0 to {len(entries) - 1}.")
    decoded = read_dicom(entries[frame][1])
    decoded["frame"] = frame
    decoded["frame_count"] = len(entries)
    return decoded, [entry[1] for entry in entries]
