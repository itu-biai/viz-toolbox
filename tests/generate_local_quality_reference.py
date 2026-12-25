"""Generate local SSIM map references independently with scikit-image."""

import json
from pathlib import Path

import numpy as np
from skimage.metrics import structural_similarity

OUTPUT = Path(__file__).parent / "fixtures" / "local_quality.json"
rng = np.random.default_rng(4104)
reference = rng.uniform(0, 255, (18, 20)).astype(np.float32)
candidate = reference.copy()
candidate[6:12, 8:14] = 255 - candidate[6:12, 8:14]
candidate[3, 4] = np.nan
cases = []
for win_size in (3, 7):
    finite = np.isfinite(candidate) & np.isfinite(reference)
    _, scores = structural_similarity(
        reference.astype(np.float64), np.where(finite, candidate, 0).astype(np.float64),
        data_range=255, win_size=win_size, full=True,
    )
    pad = win_size // 2
    valid = np.zeros(reference.shape, dtype=bool)
    for y in range(pad, reference.shape[0] - pad):
        for x in range(pad, reference.shape[1] - pad):
            valid[y, x] = finite[y-pad:y+pad+1, x-pad:x+pad+1].all()
    cases.append({
        "width": reference.shape[1], "height": reference.shape[0],
        "winSize": win_size, "dataRange": 255,
        "reference": reference.flatten().tolist(),
        "candidate": [float(v) if np.isfinite(v) else None for v in candidate.flatten()],
        "scores": [float(v) if ok else None for v, ok in zip(scores.flatten(), valid.flatten())],
        "mean": float(scores[valid].mean()),
    })
OUTPUT.write_text(json.dumps(cases, separators=(",", ":")) + "\n")
