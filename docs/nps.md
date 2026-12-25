# Noise power spectrum

The NPS tool measures square native pixel patches from one or more selected
regions. Select **Add ROI** to retain a region before drawing another. **Pool
images** averages patches from all loaded images. Enter horizontal and vertical
pixel spacing in millimeters, or load DICOM images with Pixel Spacing metadata.
The image values must be in HU for the plotted NPS to have HU² mm² units.

Choose **Cycles/pixel** when physical spacing is unavailable or when comparing
native pixel spectra. This uses unit pixel spacing for the estimator and labels
power in value² px²; it does not assign millimetre spacing to the image. The
default **Cycles/mm** still requires verified spacing. Keep the same frequency
unit, patch size, detrending and window settings across comparisons.

Spectra of heterogeneous patient patches include anatomy. Spectra of
`output − reference` images describe residual error, including bias, lost
structure and reference noise; call them residual power spectra rather than
isolated noise measurements. Pool patches within the same method and condition
when estimating an ensemble; pooling different denoisers hides their differences.

For each patch of `Nx × Ny` pixels, the tool subtracts either its mean or a
least squares plane. It then computes the squared 2D discrete Fourier
transform. The power is multiplied by `dx × dy / (Nx × Ny)`, averaged over all
patches, and divided by the mean squared Hann window when that window is
enabled. The 1D curve is a radial average of the 2D spectrum, with frequency
reported in mm⁻¹. Peak frequency is the highest nonzero bin. Average frequency
is the NPS weighted mean of the nonzero radial bins.

The reported variance is the integral of the full 2D NPS over the sampled
frequency grid. With no window, it matches the variance of the detrended
patches. With a Hann window, it matches their window weighted variance after
window power correction. The summary shows a Parseval consistency check. The
raw patch noise standard deviation is reported separately.

For a TG 233 style study, use homogeneous phantom regions and many patches
from repeated images. [AAPM Task Group 233](https://www.aapm.org/pubs/reports/RPT_233.pdf)
recommends a target of about 100 patches, commonly 64 × 64 pixels, and warns
that nonstationary regions and artifacts bias NPS. The tool reports the patch
count so this can be checked. It does not diagnose whether a chosen region is
homogeneous.
