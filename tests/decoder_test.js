import {
  autoWindowRange,
  decodeDicom,
  decodePng16,
  decodeTiff,
} from "../assets/js/decoder.js";

const expected = JSON.parse(
  await Deno.readTextFile(
    new URL("./fixtures/decoder_expected.json", import.meta.url),
  ),
);

for (const [name, reference] of Object.entries(expected)) {
  Deno.test(`${name} retains native values`, async () => {
    const bytes = await Deno.readFile(
      new URL(`./fixtures/${name}`, import.meta.url),
    );
    const image = name.endsWith(".png")
      ? await decodePng16(bytes)
      : name.endsWith(".tif")
      ? decodeTiff(bytes)
      : await decodeDicom(bytes);
    if (
      image.width !== 8 || image.height !== 8 ||
      image.data.length !== reference.length
    ) {
      throw new Error(`Wrong dimensions for ${name}`);
    }
    for (let i = 0; i < reference.length; i++) {
      const error = Math.abs(image.data[i] - reference[i]);
      if (error > 1e-6 * Math.max(1, Math.abs(reference[i]))) {
        throw new Error(
          `${name} pixel ${i}: ${image.data[i]} vs ${reference[i]}`,
        );
      }
    }
    if (name.endsWith(".dcm")) {
      if (
        image.meta.unit !== "HU" || image.meta.pixelSpacing.dx !== 0.8 ||
        image.meta.pixelSpacing.dy !== 0.7
      ) {
        throw new Error("DICOM metadata was lost");
      }
    }
  });
}

Deno.test("automatic window skips padding at the minimum", () => {
  const padded = new Float32Array(200).fill(-3024);
  for (let i = 0; i < 100; i++) padded[i] = i - 50;
  const range = autoWindowRange(padded);
  if (range.min !== -50 || range.max !== 49) {
    throw new Error(`unexpected range ${JSON.stringify(range)}`);
  }
  const ramp = Float32Array.from({ length: 1000 }, (_, i) => i);
  if (autoWindowRange(ramp).min !== 0) throw new Error("ramp keeps its min");
});
