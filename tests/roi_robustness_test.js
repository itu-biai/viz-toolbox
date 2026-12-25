import { runAnalysis } from "../assets/js/analysis.js";
import {
  eligibleAnchors,
  psnrMargin,
  searchMargins,
  summedArea,
  translationGrid,
} from "../assets/js/roi-robustness.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

Deno.test("summed-area table matches direct sums", () => {
  const width = 5;
  const height = 4;
  const values = Float64Array.from({ length: 20 }, (_, i) => (i * 7) % 11);
  const table = summedArea(values, width, height);
  let direct = 0;
  for (let y = 1; y < 3; y++) {
    for (let x = 2; x < 5; x++) direct += values[y * width + x];
  }
  const stride = width + 1;
  const sum = table[3 * stride + 5] - table[1 * stride + 5] -
    table[3 * stride + 2] + table[1 * stride + 2];
  assert(sum === direct, `rect sum ${sum} vs ${direct}`);
});

Deno.test("search reports ties, censoring, ambiguity and the smallest witness", () => {
  const offsets = translationGrid(1);
  const origin = 4;
  const margins = (values) => {
    const out = new Array(9).fill(0.5);
    for (const [index, value] of Object.entries(values)) out[index] = value;
    return out;
  };
  const stable = searchMargins(margins({}), offsets, 1e-6, 0);
  assert(stable.status === "none_within_search", stable.status);
  const tie = searchMargins(margins({ [origin]: 0 }), offsets, 1e-6, 0);
  assert(tie.status === "baseline_tie", tie.status);
  // Two reversing offsets of radius 1: (1, -1) at index 2 and (-1, 1) at index 6.
  const reversed = searchMargins(
    margins({ 2: -0.2, 6: -0.3 }),
    offsets,
    1e-6,
    0,
  );
  assert(
    reversed.status === "reversed" && reversed.dx === 1 && reversed.dy === -1 &&
      reversed.reversalRadius === 1 && reversed.witnessMargin === -0.2,
    JSON.stringify(reversed),
  );
  const ambiguous = searchMargins(
    margins({ 2: 0.0010001 }),
    offsets,
    0.001,
    2e-7,
  );
  assert(ambiguous.status === "numerically_ambiguous", ambiguous.status);
  const invalid = searchMargins(margins({ 3: NaN }), offsets, 1e-6, 0);
  assert(invalid.status === "invalid", invalid.status);
});

Deno.test("PSNR margins keep perfect matches explicit", () => {
  assert(psnrMargin(0, 0) === 0, "two perfect matches tie");
  assert(psnrMargin(0, 1) === Infinity, "A perfect");
  assert(psnrMargin(1, 0) === -Infinity, "B perfect");
  assert(Math.abs(psnrMargin(0.01, 0.1) - 10) < 1e-12, "ten-fold MSE is 10 dB");
});

Deno.test("grid anchors are picked like numpy.linspace", () => {
  const width = 56;
  const height = 12;
  const reference = new Float64Array(width * height).fill(0.5);
  const { anchors, count } = eligibleAnchors(
    reference,
    [reference],
    width,
    height,
    {
      side: 4,
      stride: 4,
      maxAnchors: 8,
      minimumFraction: 1,
      lower: 0,
      upper: 1,
    },
    4,
  );
  assert(count === 12, `eligible ${count}`);
  // numpy.linspace(0, 11, 8).astype(int) = [0, 1, 3, 4, 6, 7, 9, 11]
  const columns = anchors.map((anchor) => (anchor.x - 4) / 4);
  assert(
    JSON.stringify(columns) === JSON.stringify([0, 1, 3, 4, 6, 7, 9, 11]),
    `picked ${columns}`,
  );
  const single = eligibleAnchors(reference, [reference], width, height, {
    side: 4,
    stride: 4,
    maxAnchors: 1,
    minimumFraction: 1,
    lower: 0,
    upper: 1,
  }, 4);
  assert(single.anchors[0].x === 4, "one anchor takes the first");
});

Deno.test("analysis finds the planted reversal the Python test finds", () => {
  const size = 60;
  const make = (fill) => {
    const data = new Float64Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) data[y * size + x] = fill(x);
    }
    return data;
  };
  const image = (id, data) => ({
    id,
    name: id,
    width: size,
    height: size,
    data,
  });
  const images = new Map([
    ["ref", image("ref", make(() => 0))],
    ["a", image("a", make((x) => x < 30 ? 0.1 : 0))],
    ["b", image("b", make((x) => x >= 30 ? 0.3 : 0))],
  ]);
  const selections = new Map([
    ["r", { id: "r", name: "r", shape: "rect", x: 26, y: 20, w: 8, h: 8 }],
  ]);
  const result = runAnalysis(
    {
      type: "roi-robustness",
      images: ["a", "b"],
      reference: "ref",
      selections: { roi: "r" },
      parameters: {
        metric: "psnr",
        radius: 6,
        dataRange: { mode: "fixed", value: 1 },
      },
    },
    images,
    selections,
  );
  const anchor = result.anchors[0];
  assert(
    result.status === "ok" && anchor.status === "reversed",
    anchor?.status,
  );
  assert(
    anchor.dx === -4 && anchor.dy === -4 && anchor.reversalRadius === 4,
    JSON.stringify([anchor.dx, anchor.dy, anchor.reversalRadius]),
  );
  const single = runAnalysis(
    {
      type: "roi-robustness",
      images: ["a"],
      reference: "ref",
      selections: { roi: "r" },
      parameters: {},
    },
    images,
    selections,
  );
  assert(single.status === "invalid", "needs two images");
});
