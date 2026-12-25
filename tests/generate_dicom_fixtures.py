"""Write DICOM decoder fixtures and their expected values.

Run from the repository root with the package installed with its dicom and
test extras:
    python tests/generate_dicom_fixtures.py

Expected values come from pydicom (with pylibjpeg for JPEG Lossless) plus the
unit and padding rules in docs/protocol.md. The JPEG Lossless files are
written by the small encoder below and must decode identically with libjpeg,
so the browser decoder is checked against an independent implementation.
"""

import json
import struct
from pathlib import Path

import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.sequence import Sequence
from pydicom.uid import (
    CTImageStorage,
    DeflatedExplicitVRLittleEndian,
    EnhancedCTImageStorage,
    ExplicitVRBigEndian,
    ExplicitVRLittleEndian,
    ImplicitVRLittleEndian,
    JPEGLosslessSV1,
    MRImageStorage,
    RLELossless,
    SecondaryCaptureImageStorage,
    generate_uid,
)

from viz_toolbox.dicom import decode_frame

OUTPUT = Path(__file__).resolve().parent / "fixtures" / "dicom"
ROOT_UID = "1.2.826.0.1.3680043.8.498."


def uid(suffix):
    return f"{ROOT_UID}{suffix}"


def dataset(name, sop_class, transfer_syntax, instance):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = uid(instance)
    meta.TransferSyntaxUID = transfer_syntax
    meta.ImplementationClassUID = pydicom.uid.PYDICOM_IMPLEMENTATION_UID
    ds = FileDataset(name, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName = "Decoder^Fixture"
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    return ds


def set_pixels(ds, array, signed):
    frames = array.shape[0] if array.ndim == 3 else 1
    ds.Rows, ds.Columns = array.shape[-2:]
    ds.BitsAllocated = 16
    ds.BitsStored = 16 if array.dtype.itemsize == 2 else 12
    ds.HighBit = ds.BitsStored - 1
    ds.PixelRepresentation = 1 if signed else 0
    if frames > 1:
        ds.NumberOfFrames = frames


def ramp(frames, rows, columns, signed, seed):
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[:rows, :columns]
    stack = []
    for frame in range(frames):
        base = 40 * x - 25 * y + 300 * frame + rng.integers(-300, 300, (rows, columns))
        stack.append(base if signed else base - base.min())
    dtype = np.int16 if signed else np.uint16
    return np.array(stack).astype(dtype).squeeze()


# ---------- JPEG Lossless (process 14, selection value 1) encoder ----------

CODE_LENGTHS = [2, 3, 3, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9]


def huffman_codes():
    codes = {}
    code = 0
    previous = CODE_LENGTHS[0]
    for symbol, length in sorted(enumerate(CODE_LENGTHS), key=lambda item: (item[1], item[0])):
        code <<= length - previous
        codes[symbol] = (code, length)
        code += 1
        previous = length
    return codes


class BitWriter:
    def __init__(self):
        self.out = bytearray()
        self.buffer = 0
        self.count = 0

    def write(self, value, length):
        for shift in range(length - 1, -1, -1):
            self.buffer = (self.buffer << 1) | ((value >> shift) & 1)
            self.count += 1
            if self.count == 8:
                self.out.append(self.buffer)
                if self.buffer == 0xFF:
                    self.out.append(0)
                self.buffer = 0
                self.count = 0

    def flush(self):
        if self.count:
            self.write((1 << (8 - self.count)) - 1, 8 - self.count)


def encode_jpeg_lossless(samples, precision, restart_rows=0):
    """Encode one unsigned frame with predictor 1 and a fixed Huffman table."""
    rows, columns = samples.shape
    codes = huffman_codes()
    segment = bytearray(b"\xff\xd8")
    segment += b"\xff\xc3" + struct.pack(">HBHHB", 11, precision, rows, columns, 1) + bytes([1, 0x11, 0])
    counts = [0] * 16
    for length in CODE_LENGTHS:
        counts[length - 1] += 1
    symbols = [symbol for symbol, _ in sorted(enumerate(CODE_LENGTHS), key=lambda item: (item[1], item[0]))]
    segment += b"\xff\xc4" + struct.pack(">HB", 3 + 16 + len(symbols), 0) + bytes(counts) + bytes(symbols)
    if restart_rows:
        segment += b"\xff\xdd" + struct.pack(">HH", 4, restart_rows * columns)
    segment += b"\xff\xda" + struct.pack(">HB", 8, 1) + bytes([1, 0x00, 1, 0, 0])
    modulus = 1 << 16
    writer = BitWriter()
    marker = 0
    first_row = 0
    data = samples.astype(np.int64)
    for row in range(rows):
        if restart_rows and row and row % restart_rows == 0:
            writer.flush()
            segment += writer.out + bytes([0xFF, 0xD0 + marker])
            marker = (marker + 1) % 8
            writer = BitWriter()
            first_row = row
        for column in range(columns):
            if row == first_row and column == 0:
                prediction = 1 << (precision - 1)
            elif row == first_row:
                prediction = data[row, column - 1]
            elif column == 0:
                prediction = data[row - 1, column]
            else:
                prediction = data[row, column - 1]
            difference = (int(data[row, column]) - int(prediction)) % modulus
            if difference >= 1 << 15:
                difference -= modulus
            category = 0 if difference == 0 else int(abs(difference)).bit_length()
            code, length = codes[category]
            writer.write(code, length)
            if 0 < category < 16:
                bits = difference if difference > 0 else difference + (1 << category) - 1
                writer.write(bits, category)
    writer.flush()
    segment += writer.out + b"\xff\xd9"
    if len(segment) % 2:
        segment += b"\0"
    return bytes(segment)


def write(ds, name, **kwargs):
    path = OUTPUT / name
    ds.filename = str(path)
    pydicom.dcmwrite(path, ds, enforce_file_format=True, **kwargs)
    return path


def expectations(path):
    ds = pydicom.dcmread(path)
    frames = int(ds.get("NumberOfFrames", 1) or 1)
    result = {"frames": []}
    for frame in range(frames):
        decoded = decode_frame(ds, frame)
        values = decoded["data"].astype(np.float64)
        result["frames"].append([None if np.isnan(v) else float(v) for v in values.ravel()])
        result.setdefault("unit", decoded["unit"])
        result.setdefault("pixelSpacing", decoded["pixel_spacing"])
        result["width"], result["height"] = int(ds.Columns), int(ds.Rows)
    return result


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    expected = {}

    ds = dataset("ct_padding.dcm", CTImageStorage, ExplicitVRLittleEndian, "1001")
    ds.Modality = "CT"
    pixels = ramp(1, 12, 10, True, 1)
    pixels[:2, :] = -2000
    pixels[5, 3] = -2000
    set_pixels(ds, pixels, True)
    ds.PixelPaddingValue = -2000
    ds.RescaleSlope = 1
    ds.RescaleIntercept = -1024
    ds.PixelSpacing = [0.625, 0.5]
    ds.PixelData = pixels.tobytes()
    expected["ct_padding.dcm"] = expectations(write(ds, "ct_padding.dcm"))

    ds = dataset("mr_implicit.dcm", MRImageStorage, ImplicitVRLittleEndian, "1002")
    ds.Modality = "MR"
    pixels = ramp(1, 9, 11, False, 2)
    pixels[0, :4] = 0
    set_pixels(ds, pixels, False)
    ds.PixelPaddingValue = 0
    ds.PixelPaddingRangeLimit = 5
    ds.RescaleSlope = "0.5"
    ds.RescaleIntercept = "3"
    ds.PixelData = pixels.tobytes()
    expected["mr_implicit.dcm"] = expectations(write(ds, "mr_implicit.dcm"))

    ds = dataset("rescale_type.dcm", SecondaryCaptureImageStorage, ExplicitVRBigEndian, "1003")
    ds.Modality = "PT"
    pixels = ramp(1, 8, 8, False, 3)
    set_pixels(ds, pixels, False)
    ds.RescaleSlope = "0.25"
    ds.RescaleIntercept = "0"
    ds.RescaleType = "BQML"
    ds.PixelData = pixels.astype(">u2").tobytes()
    path = write(ds, "rescale_type.dcm", little_endian=False, implicit_vr=False)
    if not np.array_equal(pydicom.dcmread(path).pixel_array, pixels):
        raise SystemExit("The big endian fixture does not round trip.")
    expected["rescale_type.dcm"] = expectations(path)

    ds = dataset("deflated.dcm", CTImageStorage, DeflatedExplicitVRLittleEndian, "1004")
    ds.Modality = "CT"
    pixels = ramp(1, 16, 16, True, 4)
    set_pixels(ds, pixels, True)
    ds.RescaleSlope = 1
    ds.RescaleIntercept = -1000
    ds.PixelData = pixels.tobytes()
    expected["deflated.dcm"] = expectations(write(ds, "deflated.dcm"))

    ds = dataset("rle_multiframe.dcm", CTImageStorage, ExplicitVRLittleEndian, "1005")
    ds.Modality = "CT"
    pixels = ramp(3, 14, 13, True, 5)
    set_pixels(ds, pixels, True)
    ds.RescaleSlope = 1
    ds.RescaleIntercept = -1024
    ds.PixelData = pixels.tobytes()
    ds.compress(RLELossless, encoding_plugin="pydicom")
    expected["rle_multiframe.dcm"] = expectations(write(ds, "rle_multiframe.dcm"))

    ds = dataset("jpeg_lossless.dcm", CTImageStorage, JPEGLosslessSV1, "1006")
    ds.Modality = "CT"
    pixels = ramp(2, 20, 17, False, 6)
    set_pixels(ds, pixels, False)
    ds.RescaleSlope = 1
    ds.RescaleIntercept = -1024
    fragments = [
        encode_jpeg_lossless(pixels[0], 16),
        encode_jpeg_lossless(pixels[1], 16, restart_rows=3),
    ]
    ds.PixelData = encapsulate(fragments, has_bot=True)
    ds["PixelData"].is_undefined_length = True
    ds["PixelData"].VR = "OB"
    path = write(ds, "jpeg_lossless.dcm")
    decoded = pydicom.dcmread(path).pixel_array
    if not np.array_equal(decoded, pixels):
        raise SystemExit("libjpeg does not reproduce the JPEG Lossless fixture.")
    expected["jpeg_lossless.dcm"] = expectations(path)

    ds = dataset("enhanced_ct.dcm", EnhancedCTImageStorage, ExplicitVRLittleEndian, "1007")
    ds.Modality = "CT"
    pixels = ramp(3, 10, 12, False, 7)
    set_pixels(ds, pixels, False)
    measures = Dataset()
    measures.PixelSpacing = [0.8, 0.7]
    measures.SliceThickness = 1
    shared = Dataset()
    shared.PixelMeasuresSequence = Sequence([measures])
    ds.SharedFunctionalGroupsSequence = Sequence([shared])
    per_frame = []
    for frame in range(3):
        transform = Dataset()
        transform.RescaleSlope = 1
        transform.RescaleIntercept = -1024 + 10 * frame
        transform.RescaleType = "HU"
        group = Dataset()
        group.PixelValueTransformationSequence = Sequence([transform])
        per_frame.append(group)
    ds.PerFrameFunctionalGroupsSequence = Sequence(per_frame)
    ds["PerFrameFunctionalGroupsSequence"].is_undefined_length = True
    for item in ds.PerFrameFunctionalGroupsSequence:
        item.is_undefined_length_sequence_item = True
    ds.PixelData = pixels.tobytes()
    expected["enhanced_ct.dcm"] = expectations(write(ds, "enhanced_ct.dcm"))

    series_dir = OUTPUT / "series"
    series_dir.mkdir(exist_ok=True)
    series_uid = uid("2000")
    positions = [(-3.0, 3), (1.5, 1), (6.0, 2)]
    for index, (z, instance) in enumerate(positions):
        ds = dataset(f"slice_{index}.dcm", CTImageStorage, ExplicitVRLittleEndian, f"2{index}")
        ds.Modality = "CT"
        ds.SeriesInstanceUID = series_uid
        ds.InstanceNumber = instance
        ds.ImagePositionPatient = [0, 0, z]
        ds.ImageOrientationPatient = [1, 0, 0, 0, -1, 0]
        pixels = np.full((6, 5), 100 * (index + 1), dtype=np.int16)
        set_pixels(ds, pixels, True)
        ds.RescaleSlope = 1
        ds.RescaleIntercept = 0
        ds.PixelSpacing = [0.5, 0.5]
        ds.PixelData = pixels.tobytes()
        write(ds, f"series/{['c', 'a', 'b'][index]}.dcm")
    from viz_toolbox.dicom import read_series

    order = read_series(sorted(series_dir.iterdir()))[1]
    expected["series"] = {"order": [path.name for path in order]}

    (OUTPUT / "expected.json").write_text(json.dumps(expected, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
