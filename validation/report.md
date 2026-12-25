# Validation on bundled reconstruction examples

This report compares the toolbox metric implementation with independent NumPy and scikit-image calculations on the repository's example images. It is an internal agreement check, not validation on a public CT collection. Regenerate it with `make validate`.

Image size: 512 x 512 native pixels. Reference: gt.png. Pixel spacing for NPS: 1 x 1 mm. Data range for PSNR and SSIM: 255.
Signal ROI: 180, 180, 64, 64. Background ROI: 280, 280, 64, 64. NPS uses 4 non-overlapping 64 x 64 patches with mean detrending and a Hann window.

## Agreement

| Metric | Maximum absolute error | Maximum relative error |
| --- | ---: | ---: |
| psnr | 0.000e+0 | 0.000e+0 |
| ssim | 4.395e-8 | 5.263e-8 |
| mae | 0.000e+0 | 0.000e+0 |
| rmse | 0.000e+0 | 0.000e+0 |
| maxErr | 0.000e+0 | 0.000e+0 |
| cnr | 0.000e+0 | 0.000e+0 |
| snr | 0.000e+0 | 0.000e+0 |
| cv | 0.000e+0 | 0.000e+0 |
| nsd | 0.000e+0 | 0.000e+0 |
| nps.integratedVariance | 7.731e-12 | 6.065e-15 |
| nps.roiVariance | 0.000e+0 | 0.000e+0 |
| nps.weightedVariance | 9.322e-12 | 7.314e-15 |
| nps.radial | 7.276e-10 | 8.973e-15 |

## Example method comparison

| Image | PSNR (dB) | SSIM | CNR | SNR | NPS variance |
| --- | ---: | ---: | ---: | ---: | ---: |
| FDK.png | 21.0949 | 0.627241 | 0.6342 | 3.5270 | 2029.1550 |
| Sirt.png | 25.2972 | 0.749286 | 0.8421 | 4.3109 | 1491.2970 |
| TV.png | 26.7916 | 0.838849 | 0.9142 | 4.6210 | 1386.4034 |
| BM3D.png | 25.3336 | 0.829237 | 0.9010 | 4.7658 | 1326.8938 |
| Noise2Inverse.png | 25.6306 | 0.834938 | 0.8729 | 4.6372 | 1274.6364 |

## Provenance

Reference package versions: numpy 2.4.6, scikit-image 0.26.0, Pillow 12.3.0, pydicom 3.0.2, tifffile 2026.3.3.
Metric source SHA-256: affda92cd6b4c29a8d7d471ac39ca77a41ad9565ce5f72aac91f60b29218c31a.
Reference script SHA-256: cb58fb7cc82fb309cb8a78cb6955e276fd13bdd3512db21797934ffd8b8e8a1e.
Comparison script SHA-256: 8bea507d9afed014e7b9ed1ff797f9113414f69d3b2ee212db0b46e78a8b60d1.

| Source image | SHA-256 |
| --- | --- |
| gt.png | ac35d77b5392fd4f8abd10fe5b5e119c1ad692a7795f9b5042b90817071afd28 |
| FDK.png | cc781a290606ecdf171ea27c9c6f4793b60cc8b8b2d50e68b73fd160fc4ff647 |
| Sirt.png | b7e78d316232190ce23f4cae9c5c5bff305cf8fa75e7b6af831b43f84c2e0152 |
| TV.png | 902f549b6aa6ecfd359d05a5f9c0d0947003810112def1a8b86b1f284f8e2f20 |
| BM3D.png | e923d0dc50d3e09cafba570e1c8c62b63270761a352a1f61be4581386e8891f3 |
| Noise2Inverse.png | 359015e910b3fcbdd4538358527dc51dfa5be1ff399faed727696ba603bfb89d |

The reference calculations and toolbox calculations use the same decoded native luminance samples. SSIM uses a 7 x 7 uniform window, sample covariance and a cropped border. CNR and SNR use population standard deviation in the background ROI. NPS uses physical-area scaling, Hann power correction and four-patch ensemble averaging. These choices matter when comparing with ImageJ/Fiji or ImQuest defaults.
