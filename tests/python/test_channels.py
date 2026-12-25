import numpy as np
from PIL import Image

from viz_toolbox.analysis import run_analysis
from viz_toolbox.io import read_image


def _statistics(image, channel):
    return run_analysis(
        {"id": "h", "type": "statistics", "images": [image.id], "selections": {}, "parameters": {"channel": channel}},
        {image.id: image},
        {},
    )


def test_colour_image_keeps_planes_and_histograms_a_channel(tmp_path):
    rgb = np.zeros((2, 2, 3), dtype=np.uint8)
    rgb[..., 0] = [[10, 20], [30, 40]]
    rgb[..., 1] = [[1, 2], [3, 4]]
    path = tmp_path / "colour.png"
    Image.fromarray(rgb).save(path)
    image = read_image(path)
    assert image.channels is not None
    assert _statistics(image, "red")["perImage"][image.id]["mean"] == 25
    assert _statistics(image, "green")["perImage"][image.id]["mean"] == 2.5


def test_grey_image_has_no_planes_and_falls_back_to_value(tmp_path):
    path = tmp_path / "grey.png"
    Image.fromarray(np.full((2, 2, 3), 9, dtype=np.uint8)).save(path)
    image = read_image(path)
    assert image.channels is None
    assert _statistics(image, "blue")["perImage"][image.id]["mean"] == 9


def test_unknown_channel_is_invalid(tmp_path):
    path = tmp_path / "grey.png"
    Image.fromarray(np.zeros((2, 2), dtype=np.uint8)).save(path)
    assert _statistics(read_image(path), "alpha")["status"] == "invalid"
