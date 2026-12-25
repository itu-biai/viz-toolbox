import { decodeDicom } from "../assets/js/decoder.js";
import { parseDicom, seriesInfo, sortSeries } from "../assets/js/dicom.js";

const DIR = new URL("./fixtures/dicom/", import.meta.url);
const expected = JSON.parse(
  await Deno.readTextFile(new URL("expected.json", DIR)),
);

for (const [name, reference] of Object.entries(expected)) {
  if (name === "series") continue;
  Deno.test(`DICOM ${name} decodes like pydicom`, async () => {
    const bytes = await Deno.readFile(new URL(name, DIR));
    for (let frame = 0; frame < reference.frames.length; frame++) {
      const image = await decodeDicom(bytes, frame);
      if (
        image.width !== reference.width || image.height !== reference.height
      ) {
        throw new Error(`${name} has the wrong size`);
      }
      if (image.meta.frameCount !== reference.frames.length) {
        throw new Error(`${name} reports ${image.meta.frameCount} frames`);
      }
      const values = reference.frames[frame];
      for (let i = 0; i < values.length; i++) {
        const actual = image.data[i];
        const ok = values[i] === null
          ? Number.isNaN(actual)
          : Math.abs(actual - values[i]) <=
            1e-6 * Math.max(1, Math.abs(values[i]));
        if (!ok) {
          throw new Error(
            `${name} frame ${frame} pixel ${i}: ${actual} vs ${values[i]}`,
          );
        }
      }
      if (image.meta.unit !== reference.unit) {
        throw new Error(
          `${name} unit ${image.meta.unit}, expected ${reference.unit}`,
        );
      }
      const spacing = image.meta.pixelSpacing;
      const expectedSpacing = reference.pixelSpacing;
      if (
        (spacing === null) !== (expectedSpacing === null) ||
        (spacing &&
          (spacing.dy !== expectedSpacing.row ||
            spacing.dx !== expectedSpacing.column))
      ) {
        throw new Error(`${name} pixel spacing ${JSON.stringify(spacing)}`);
      }
    }
  });
}

Deno.test("DICOM series order follows slice position, not names or instance numbers", async () => {
  const entries = [];
  for (const name of ["a.dcm", "b.dcm", "c.dcm"]) {
    const bytes = await Deno.readFile(new URL(`series/${name}`, DIR));
    entries.push({ name, info: seriesInfo(await parseDicom(bytes)) });
  }
  const order = sortSeries(entries).map((entry) => entry.name);
  if (order.join() !== expected.series.order.join()) {
    throw new Error(
      `Series order ${order} differs from ${expected.series.order}`,
    );
  }
});

function element(group, number, vr, value) {
  const bytes = typeof value === "string"
    ? new TextEncoder().encode(value)
    : value;
  const padded = new Uint8Array(bytes.length + (bytes.length % 2));
  padded.set(bytes);
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint16(0, group, true);
  view.setUint16(2, number, true);
  header.set(new TextEncoder().encode(vr), 4);
  view.setUint16(6, padded.length, true);
  return [...header, ...padded];
}

Deno.test("unsupported compressed DICOM names its transfer syntax", async () => {
  const us = (value) => new Uint8Array(new Uint16Array([value]).buffer);
  const bytes = Uint8Array.from([
    ...element(0x0002, 0x0010, "UI", "1.2.840.10008.1.2.4.90"),
    ...element(0x0028, 0x0010, "US", us(4)),
    ...element(0x0028, 0x0011, "US", us(4)),
  ]);
  let message = "";
  try {
    await decodeDicom(bytes);
  } catch (error) {
    message = error.message;
  }
  if (!/JPEG 2000.* cannot be decoded in the browser/.test(message)) {
    throw new Error(`Unexpected error: ${message}`);
  }
});
