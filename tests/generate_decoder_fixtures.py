import json
from pathlib import Path

import numpy as np
import pydicom
import tifffile
from PIL import Image
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "tests" / "fixtures"


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    integer = (np.arange(64, dtype=np.uint16).reshape(8, 8) * 991).astype(np.uint16)
    floating = (np.arange(64, dtype=np.float32).reshape(8, 8) / 3 - 10).astype(
        np.float32
    )
    signed = (np.arange(64, dtype=np.int16).reshape(8, 8) - 32).astype(np.int16)

    Image.fromarray(integer).save(OUTPUT / "integer16.png")
    tifffile.imwrite(OUTPUT / "integer16.tif", integer, compression=None)
    tifffile.imwrite(OUTPUT / "signed16.tif", signed, compression=None)
    tifffile.imwrite(OUTPUT / "float32.tif", floating, compression=None)

    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = pydicom.uid.CTImageStorage
    meta.MediaStorageSOPInstanceUID = "1.2.826.0.1.3680043.8.498.2026092901"
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = pydicom.uid.PYDICOM_IMPLEMENTATION_UID
    dataset = FileDataset(str(OUTPUT / "rescaled.dcm"), {}, file_meta=meta, preamble=b"\0" * 128)
    dataset.SOPClassUID = meta.MediaStorageSOPClassUID
    dataset.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    dataset.PatientName = "Reference^Fixture"
    dataset.Rows = 8
    dataset.Columns = 8
    dataset.SamplesPerPixel = 1
    dataset.PhotometricInterpretation = "MONOCHROME2"
    dataset.BitsAllocated = 16
    dataset.BitsStored = 16
    dataset.HighBit = 15
    dataset.PixelRepresentation = 1
    dataset.PixelSpacing = [0.7, 0.8]
    dataset.RescaleSlope = 2
    dataset.RescaleIntercept = -1024
    dataset.WindowCenter = 40
    dataset.WindowWidth = 400
    dataset.PixelData = signed.tobytes()
    pydicom.dcmwrite(OUTPUT / "rescaled.dcm", dataset, enforce_file_format=True)

    expectations = {
        "integer16.png": integer.astype(np.float32).ravel().tolist(),
        "integer16.tif": tifffile.imread(OUTPUT / "integer16.tif").ravel().tolist(),
        "signed16.tif": tifffile.imread(OUTPUT / "signed16.tif").ravel().tolist(),
        "float32.tif": tifffile.imread(OUTPUT / "float32.tif").ravel().tolist(),
        "rescaled.dcm": (dataset.pixel_array * float(dataset.RescaleSlope)
                         + float(dataset.RescaleIntercept)).ravel().tolist(),
    }
    (OUTPUT / "decoder_expected.json").write_text(
        json.dumps(expectations, separators=(",", ":")) + "\n"
    )


if __name__ == "__main__":
    main()
