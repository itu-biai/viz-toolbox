"""Reproduce the fixed LoDoPaB subset check without putting pixels in the repo."""

import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.request import urlopen

import jdk4py
import jpype
import numpy as np
import tifffile
from skimage.transform import iradon, radon

import prepare
from viz_toolbox import metrics

REVISION = "cc42cf1d77945e5a9bc5dd71b41d0404625c024e"
DATASET = "https://huggingface.co/datasets/AmirEhsan1995/lodopab-ct-glimpse"
SLICES = {
    10: "51dda56247cfe29ebcbf442dedfddf584c22060a8e49e034bd12cff7ebc28562",
    100: "bd4c73c8c547314c246ab58623f3cf9e6e0df526bda0c2bf0cdbae3db2619db8",
    1000: "68e9137fbd79adbef94289f5456eb7b660966a57e3b3d04a5f4e4519e8e1fdd7",
}
IMAGEJ = "https://repo.maven.apache.org/maven2/net/imagej/ij/1.54p/ij-1.54p.jar"
SIGNAL = [96, 96, 32, 32]
BACKGROUND = [160, 160, 32, 32]


def fetch(path, url, digest):
    if not path.exists():
        with urlopen(url, timeout=60) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Unexpected download from {url}")
        path.write_bytes(data)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected bytes for {path}")
    return path


def imagej_contrast(image):
    pixels = jpype.JArray(jpype.JFloat)(image.ravel())
    processor = jpype.JClass("ij.process.FloatProcessor")(image.shape[1], image.shape[0], pixels)
    processor.setRoi(*SIGNAL)
    signal = processor.getStatistics()
    processor.setRoi(*BACKGROUND)
    background = processor.getStatistics()
    sd = background.stdDev * np.sqrt((background.pixelCount - 1) / background.pixelCount)
    return abs(signal.mean - background.mean) / sd, signal.mean / sd


def measure(reference, directory):
    angles = np.linspace(0, 180, 90, endpoint=False)
    projections = radon(reference, theta=angles, circle=False)
    candidate = iradon(projections, theta=angles, circle=False, output_size=len(reference),
                       filter_name="ramp").astype("f")
    tifffile.imwrite(directory / "ref.tif", reference)
    tifffile.imwrite(directory / "fbp.tif", candidate)
    manifest = dict(source=str(directory), reference="ref.tif", candidates=["fbp.tif"], dataRange=1,
                    signalRoi=SIGNAL, backgroundRoi=BACKGROUND, npsSize=32, pixelSpacing=[1, 1],
                    npsPatches=[[96, 96], [128, 96], [96, 128], [128, 128]])
    path = directory / "manifest.json"
    path.write_text(json.dumps(manifest))
    prepare.main(path, directory)
    subprocess.run(["deno", "run", "--allow-read", "--allow-write", "validation/compare.js",
                    directory, directory / "measurements.json"], check=True)
    result = json.loads((directory / "measurements.json").read_text())["fbp.tif"]
    expected = json.loads((directory / "reference.json").read_text())["expected"]["fbp.tif"]
    cnr, snr = imagej_contrast(candidate)
    for name, number in (("psnr", metrics.psnr(candidate, reference, 1)),
                         ("ssim", metrics.ssim(candidate, reference, 1)), ("cnr", cnr), ("snr", snr)):
        np.testing.assert_allclose(result[name], number, rtol=1e-5, atol=1e-5)
    return [abs(result["psnr"] - expected["psnr"]), abs(result["ssim"] - expected["ssim"]),
            abs(result["cnr"] - cnr), abs(result["snr"] - snr)]


def main(cache):
    cache.mkdir(parents=True, exist_ok=True)
    jar = fetch(cache / "ij.jar", IMAGEJ, "2e1a09961dfb41cee66ddc821b2577a41a072566ce45a49bae69267099741e20")
    jpype.startJVM(str(jdk4py.JAVA_HOME / "lib/server/libjvm.so"), "-Djava.awt.headless=true", classpath=[str(jar)])
    report = [
        "# External CT agreement check", "",
        f"Three processed 362 × 362 test slices from the [GLIMPSE subset]({DATASET}/tree/{REVISION}/test) "
        "of [LoDoPaB-CT](https://doi.org/10.5281/zenodo.3384092) by Leuschner et al. "
        "(ODC-By 1.0), derived from [LIDC-IDRI](https://www.cancerimagingarchive.net/collection/lidc-idri/) "
        "(CC BY 3.0). Input hashes are pinned in [external.py](external.py).", "",
        "We generated parallel projections with 90 evenly spaced views in [0, 180) degrees, "
        "then used ramp-filtered backprojection. These are synthetic reconstructions of public slices. "
        "No patient-level inference, original low-dose acquisition or clinical validation is implied.", "",
        "Absolute errors compare JavaScript PSNR and SSIM against scikit-image at range 1 with a "
        "7 × 7 uniform SSIM window. CNR and SNR use headless ImageJ means and its sample SD "
        "converted to population SD. The 32 × 32 signal and background patches start at (96, 96) and "
        "(160, 160). They are fixed numerical test regions without anatomical interpretation.", "",
        "| Test slice | PSNR | SSIM | CNR | SNR |", "| --- | ---: | ---: | ---: | ---: |",
    ]
    for index, digest in SLICES.items():
        source = fetch(cache / f"{index}.npy", f"{DATASET}/resolve/{REVISION}/test/{index}.npy", digest)
        with tempfile.TemporaryDirectory() as folder:
            errors = measure(np.load(source, allow_pickle=False), Path(folder))
        report.append(f"| {index} | " + " | ".join(f"{v:.3e}" for v in errors) + " |")
    report += ["", f"ImageJ {jpype.JClass('ij.IJ').getVersion()}, NumPy {np.__version__}, "
               f"scikit-image {__import__('skimage').__version__}. Python PSNR and SSIM also passed. "
               "The JavaScript comparison additionally checks error metrics and four-patch NPS "
               "against NumPy in pixel units. The NPS check measures numerical agreement only.", ""]
    Path("validation/external.md").write_text("\n".join(report))


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / ".cache/viz-toolbox/external")
