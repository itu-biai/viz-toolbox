import { decodeDicomFrame, parseDicom } from "./dicom.js";

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function luminance(red, green, blue) {
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * Collects red, green and blue planes while a colour image decodes. The
 * planes are kept only when some pixel is not grey, so greyscale images
 * stored as RGB cost no extra memory.
 */
function colourPlanes(size) {
  const planes = {
    red: new Float32Array(size),
    green: new Float32Array(size),
    blue: new Float32Array(size),
  };
  let grey = true;
  return {
    set(index, red, green, blue) {
      planes.red[index] = red;
      planes.green[index] = green;
      planes.blue[index] = blue;
      if (grey && (red !== green || green !== blue)) grey = false;
      return luminance(red, green, blue);
    },
    result() {
      return grey ? undefined : planes;
    },
  };
}

function requireLength(bytes, offset, length) {
  if (offset < 0 || offset + length > bytes.length) {
    throw new Error("Image file ended before its pixel data was complete.");
  }
}

function valueRange(data) {
  let min = Infinity;
  let max = -Infinity;
  for (const value of data) {
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (!Number.isFinite(min)) throw new Error("Image has no finite pixels.");
  return { min, max };
}

export async function decodePng16(bytes) {
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new Error("Invalid PNG signature.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let bitDepth = 0;
  let interlace = 0;
  const idat = [];
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    requireLength(bytes, offset, length + 12);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const payload = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      bitDepth = bytes[offset + 16];
      colorType = bytes[offset + 17];
      interlace = bytes[offset + 20];
    } else if (type === "IDAT") {
      idat.push(payload);
    } else if (type === "IEND") {
      break;
    }
    offset += length + 12;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!width || !height || bitDepth !== 16 || !channels || interlace !== 0) {
    throw new Error(
      "Only non-interlaced 16-bit grayscale and RGB PNG are supported.",
    );
  }
  const compressed = new Uint8Array(
    idat.reduce((sum, part) => sum + part.length, 0),
  );
  let position = 0;
  for (const part of idat) {
    compressed.set(part, position);
    position += part.length;
  }
  const stream = new Blob([compressed]).stream().pipeThrough(
    new DecompressionStream("deflate"),
  );
  const inflated = new Uint8Array(await new Response(stream).arrayBuffer());
  const rowBytes = width * channels * 2;
  const stride = channels * 2;
  requireLength(inflated, 0, height * (rowBytes + 1));
  const data = new Float32Array(width * height);
  const colour = channels < 3 ? null : colourPlanes(width * height);
  let previous = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * (rowBytes + 1);
    const filter = inflated[rowOffset];
    const row = new Uint8Array(rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= stride ? row[i - stride] : 0;
      const above = previous[i];
      const upperLeft = i >= stride ? previous[i - stride] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above;
      else if (filter === 3) predictor = Math.floor((left + above) / 2);
      else if (filter === 4) {
        const estimate = left + above - upperLeft;
        const leftError = Math.abs(estimate - left);
        const aboveError = Math.abs(estimate - above);
        const cornerError = Math.abs(estimate - upperLeft);
        predictor = leftError <= aboveError && leftError <= cornerError
          ? left
          : aboveError <= cornerError
          ? above
          : upperLeft;
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter ${filter}.`);
      }
      row[i] = (inflated[rowOffset + 1 + i] + predictor) & 255;
    }
    for (let x = 0; x < width; x++) {
      const index = x * stride;
      const read = (channel) =>
        row[index + channel * 2] * 256 +
        row[index + channel * 2 + 1];
      data[y * width + x] = colour
        ? colour.set(y * width + x, read(0), read(1), read(2))
        : read(0);
    }
    previous = row;
  }
  return {
    width,
    height,
    data,
    channels: colour?.result(),
    meta: { format: "PNG", bitDepth: 16 },
  };
}

export function decodeTiff(bytes) {
  requireLength(bytes, 0, 8);
  const marker = String.fromCharCode(bytes[0], bytes[1]);
  if (marker !== "II" && marker !== "MM") {
    throw new Error("Invalid TIFF byte order.");
  }
  const little = marker === "II";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(2, little) !== 42) {
    throw new Error("BigTIFF and invalid TIFF files are unsupported.");
  }
  const ifdOffset = view.getUint32(4, little);
  requireLength(bytes, ifdOffset, 2);
  const tagCount = view.getUint16(ifdOffset, little);
  const tags = new Map();
  for (let i = 0; i < tagCount; i++) {
    const entry = ifdOffset + 2 + i * 12;
    requireLength(bytes, entry, 12);
    const tag = view.getUint16(entry, little);
    const type = view.getUint16(entry + 2, little);
    const count = view.getUint32(entry + 4, little);
    const typeSize = { 1: 1, 2: 1, 3: 2, 4: 4, 11: 4 }[type];
    if (!typeSize) continue;
    const size = count * typeSize;
    const valueOffset = size <= 4
      ? entry + 8
      : view.getUint32(entry + 8, little);
    requireLength(bytes, valueOffset, size);
    const values = [];
    for (let index = 0; index < count; index++) {
      const at = valueOffset + index * typeSize;
      values.push(
        type === 3
          ? view.getUint16(at, little)
          : type === 4
          ? view.getUint32(at, little)
          : type === 11
          ? view.getFloat32(at, little)
          : bytes[at],
      );
    }
    tags.set(tag, values);
  }
  const first = (tag, fallback) => tags.get(tag)?.[0] ?? fallback;
  const width = first(256, 0);
  const height = first(257, 0);
  const samples = first(277, 1);
  const bits = first(258, 0);
  const sampleFormat = first(339, 1);
  if (
    !width || !height || ![1, 3, 4].includes(samples) ||
    !((bits === 16 && [1, 2].includes(sampleFormat)) ||
      (bits === 32 && sampleFormat === 3)) ||
    first(259, 1) !== 1 || first(284, 1) !== 1 || first(274, 1) !== 1
  ) {
    throw new Error(
      "TIFF requires uncompressed 16-bit integer or float32 interleaved pixels.",
    );
  }
  const offsets = tags.get(273) || [];
  const byteCounts = tags.get(279) || [];
  const rowsPerStrip = first(278, height);
  const bytesPerSample = bits / 8;
  const data = new Float32Array(width * height);
  const colour = samples === 1 ? null : colourPlanes(width * height);
  let row = 0;
  for (let strip = 0; strip < offsets.length && row < height; strip++) {
    const rows = Math.min(rowsPerStrip, height - row);
    const needed = rows * width * samples * bytesPerSample;
    if (byteCounts[strip] < needed) throw new Error("TIFF strip is too short.");
    requireLength(bytes, offsets[strip], needed);
    const read = (at) =>
      bits === 16
        ? sampleFormat === 2
          ? view.getInt16(at, little)
          : view.getUint16(at, little)
        : view.getFloat32(at, little);
    for (let pixel = 0; pixel < rows * width; pixel++) {
      const at = offsets[strip] + pixel * samples * bytesPerSample;
      data[row * width + pixel] = colour
        ? colour.set(
          row * width + pixel,
          read(at),
          read(at + bytesPerSample),
          read(at + 2 * bytesPerSample),
        )
        : read(at);
    }
    row += rows;
  }
  if (row !== height) throw new Error("TIFF pixel strips are incomplete.");
  return {
    width,
    height,
    data,
    channels: colour?.result(),
    meta: { format: "TIFF", bitDepth: bits },
  };
}

function dicomText(bytes, start, length) {
  return new TextDecoder("ascii").decode(bytes.subarray(start, start + length))
    .replace(/\0/g, "").trim();
}

export async function decodeDicom(bytes, frame = 0) {
  return decodeDicomFrame(await parseDicom(bytes), frame);
}

export async function decodeImageFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = file.name.toLowerCase();
  if (
    PNG_SIGNATURE.every((byte, index) => bytes[index] === byte) &&
    bytes[24] === 16
  ) return decodePng16(bytes);
  if (
    (bytes[0] === 73 && bytes[1] === 73) ||
    (bytes[0] === 77 && bytes[1] === 77)
  ) return decodeTiff(bytes);
  if (
    name.endsWith(".dcm") || name.endsWith(".dicom") ||
    (bytes.length >= 132 && dicomText(bytes, 128, 4) === "DICM")
  ) {
    return decodeDicom(bytes);
  }
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const data = new Float32Array(bitmap.width * bitmap.height);
  const colour = colourPlanes(data.length);
  for (let i = 0; i < data.length; i++) {
    const index = i * 4;
    data[i] = colour.set(i, rgba[index], rgba[index + 1], rgba[index + 2]);
  }
  return {
    width: bitmap.width,
    height: bitmap.height,
    data,
    channels: colour.result(),
    bitmap,
    meta: { format: "browser image", bitDepth: 8 },
  };
}

/**
 * Value range for the automatic window. Scanners fill the area outside the
 * reconstruction circle with one value far below air; when the minimum
 * covers at least 1% of the pixels it is treated as that padding and skipped.
 */
export function autoWindowRange(data) {
  const range = valueRange(data);
  let atMin = 0;
  let nextMin = Infinity;
  for (const value of data) {
    if (value === range.min) atMin++;
    else if (value < nextMin) nextMin = value;
  }
  return atMin >= 0.01 * data.length && Number.isFinite(nextMin)
    ? { min: nextMin, max: range.max }
    : range;
}

export function renderWindowed(decoded, level, width) {
  const range = autoWindowRange(decoded.data);
  const center = Number.isFinite(level)
    ? level
    : decoded.meta.windowCenter ?? (range.min + range.max) / 2;
  const span = Number.isFinite(width) && width > 0
    ? width
    : decoded.meta.windowWidth ?? Math.max(1, range.max - range.min);
  const low = center - span / 2;
  const canvas = document.createElement("canvas");
  canvas.width = decoded.width;
  canvas.height = decoded.height;
  const context = canvas.getContext("2d");
  const image = context.createImageData(decoded.width, decoded.height);
  for (let i = 0; i < decoded.data.length; i++) {
    const value = Math.max(
      0,
      Math.min(
        255,
        Math.round(
          ((decoded.data[i] - low) / span) * 255,
        ),
      ),
    );
    const display = decoded.meta.photometric === "MONOCHROME1"
      ? 255 - value
      : value;
    image.data[i * 4] = display;
    image.data[i * 4 + 1] = display;
    image.data[i * 4 + 2] = display;
    image.data[i * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

export function decodedRange(decoded) {
  return valueRange(decoded.data);
}
