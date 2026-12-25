import json

from helpers import ROOT


def test_cohort_notebook_runs():
    notebook = json.loads((ROOT / "examples" / "python" / "cohort_protocol.ipynb").read_text())
    namespace = {}
    for cell in notebook["cells"]:
        if cell["cell_type"] == "code":
            exec(compile("".join(cell["source"]), "notebook", "exec"), namespace)
    assert set(namespace["summary"]) == {
        ("denoised", "cnr"), ("denoised", "psnr"), ("fbp", "cnr"), ("fbp", "psnr")
    }
    assert min(namespace["summary"][("denoised", "psnr")]) > max(namespace["summary"][("fbp", "psnr")])
