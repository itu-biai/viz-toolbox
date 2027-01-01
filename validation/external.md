# External CT agreement check

Three processed 362 × 362 test slices from the [GLIMPSE subset](https://huggingface.co/datasets/AmirEhsan1995/lodopab-ct-glimpse/tree/cc42cf1d77945e5a9bc5dd71b41d0404625c024e/test) of [LoDoPaB-CT](https://doi.org/10.5281/zenodo.3384092) by Leuschner et al. (ODC-By 1.0), derived from [LIDC-IDRI](https://www.cancerimagingarchive.net/collection/lidc-idri/) (CC BY 3.0). Input hashes are pinned in [external.py](external.py).

We generated parallel projections with 90 evenly spaced views in [0, 180) degrees, then used ramp-filtered backprojection. These are synthetic reconstructions of public slices. No patient-level inference, original low-dose acquisition or clinical validation is implied.

Absolute errors compare JavaScript PSNR and SSIM against scikit-image at range 1 with a 7 × 7 uniform SSIM window. CNR and SNR use headless ImageJ means and its sample SD converted to population SD. The 32 × 32 signal and background patches start at (96, 96) and (160, 160). They are fixed numerical test regions without anatomical interpretation.

| Test slice | PSNR | SSIM | CNR | SNR |
| --- | ---: | ---: | ---: | ---: |
| 10 | 9.072e-10 | 3.574e-09 | 5.551e-17 | 2.220e-16 |
| 100 | 1.099e-09 | 5.716e-09 | 0.000e+00 | 0.000e+00 |
| 1000 | 3.345e-09 | 7.043e-09 | 0.000e+00 | 0.000e+00 |

ImageJ 1.54p, NumPy 2.5.3, scikit-image 0.26.0. Python PSNR and SSIM also passed. The JavaScript comparison additionally checks error metrics and four-patch NPS against NumPy in pixel units. The NPS check measures numerical agreement only.
