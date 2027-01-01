/* DICOM parsing and pixel decoding. Units, padding and series order follow
 * docs/protocol.md and match src/viz_toolbox/dicom.py. */

const IMPLICIT_LE = "1.2.840.10008.1.2";
const EXPLICIT_LE = "1.2.840.10008.1.2.1";
const DEFLATED_LE = "1.2.840.10008.1.2.1.99";
const EXPLICIT_BE = "1.2.840.10008.1.2.2";
const RLE_LOSSLESS = "1.2.840.10008.1.2.5";
const JPEG_LOSSLESS = ["1.2.840.10008.1.2.4.57", "1.2.840.10008.1.2.4.70"];
const CT_STORAGE = [
  "1.2.840.10008.5.1.4.1.1.2",
  "1.2.840.10008.5.1.4.1.1.2.1",
  "1.2.840.10008.5.1.4.1.1.2.2",
];
const UNSUPPORTED = {
  "1.2.840.10008.1.2.4.50": "JPEG Baseline",
  "1.2.840.10008.1.2.4.51": "JPEG Extended",
  "1.2.840.10008.1.2.4.80": "JPEG-LS Lossless",
  "1.2.840.10008.1.2.4.81": "JPEG-LS Near-lossless",
  "1.2.840.10008.1.2.4.90": "JPEG 2000 Lossless",
  "1.2.840.10008.1.2.4.91": "JPEG 2000",
  "1.2.840.10008.1.2.4.201": "HTJ2K Lossless",
  "1.2.840.10008.1.2.4.203": "HTJ2K",
};

const LONG_VRS = new Set([
  "OB",
  "OD",
  "OF",
  "OL",
  "OV",
  "OW",
  "SQ",
  "SV",
  "UC",
  "UN",
  "UR",
  "UT",
  "UV",
]);
const IMPLICIT_SEQUENCES = new Set([
  0x00089215,
  0x00209113,
  0x00209116,
  0x00209111,
  0x00283010,
  0x00289110,
  0x00289132,
  0x00289145,
  0x52009229,
  0x52009230,
]);
const IMPLICIT_US = new Set([
  0x00280002,
  0x00280008,
  0x00280010,
  0x00280011,
  0x00280100,
  0x00280101,
  0x00280102,
  0x00280103,
  0x00280120,
  0x00280121,
]);
const ITEM = 0xfffee000;
const ITEM_END = 0xfffee00d;
const SEQUENCE_END = 0xfffee0dd;
const UNDEFINED = 0xffffffff;

export const tags = {
  transferSyntax: 0x00020010,
  sopClass: 0x00080016,
  modality: 0x00080060,
  seriesDescription: 0x0008103e,
  seriesUid: 0x0020000e,
  instanceNumber: 0x00200013,
  position: 0x00200032,
  orientation: 0x00200037,
  samples: 0x00280002,
  photometric: 0x00280004,
  frames: 0x00280008,
  rows: 0x00280010,
  columns: 0x00280011,
  pixelSpacing: 0x00280030,
  bitsAllocated: 0x00280100,
  bitsStored: 0x00280101,
  highBit: 0x00280102,
  pixelRepresentation: 0x00280103,
  paddingValue: 0x00280120,
  paddingLimit: 0x00280121,
  windowCenter: 0x00281050,
  windowWidth: 0x00281051,
  intercept: 0x00281052,
  slope: 0x00281053,
  rescaleType: 0x00281054,
  pixelMeasures: 0x00289110,
  valueTransformation: 0x00289145,
  sharedGroups: 0x52009229,
  perFrameGroups: 0x52009230,
  floatPixels: 0x7fe00008,
  doublePixels: 0x7fe00009,
  pixels: 0x7fe00010,
};

function fail(message) {
  throw new Error(message);
}

function ascii(bytes, start, length) {
  let text = "";
  for (let i = start; i < start + length; i++) {
    text += String.fromCharCode(bytes[i]);
  }
  return text;
}

function isVr(bytes, offset) {
  const a = bytes[offset];
  const b = bytes[offset + 1];
  return a >= 65 && a <= 90 && b >= 65 && b <= 90;
}

class Reader {
  constructor(bytes, little, explicit) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.little = little;
    this.explicit = explicit;
  }

  require(offset, length) {
    if (offset < 0 || offset + length > this.bytes.length) {
      fail("DICOM file ended before an element was complete.");
    }
  }

  tag(offset) {
    this.require(offset, 4);
    return ((this.view.getUint16(offset, this.little) << 16) |
      this.view.getUint16(offset + 2, this.little)) >>> 0;
  }

  header(offset) {
    const tag = this.tag(offset);
    if (tag === ITEM || tag === ITEM_END || tag === SEQUENCE_END) {
      this.require(offset, 8);
      return {
        tag,
        vr: null,
        length: this.view.getUint32(offset + 4, this.little),
        start: offset + 8,
      };
    }
    if (this.explicit && isVr(this.bytes, offset + 4)) {
      const vr = ascii(this.bytes, offset + 4, 2);
      if (LONG_VRS.has(vr)) {
        this.require(offset, 12);
        return {
          tag,
          vr,
          length: this.view.getUint32(offset + 8, this.little),
          start: offset + 12,
        };
      }
      this.require(offset, 8);
      return {
        tag,
        vr,
        length: this.view.getUint16(offset + 6, this.little),
        start: offset + 8,
      };
    }
    this.require(offset, 8);
    return {
      tag,
      vr: null,
      length: this.view.getUint32(offset + 4, this.little),
      start: offset + 8,
    };
  }
}

/**
 * Parses elements from offset until end, or until the delimiter tag.
 * Returns {elements: Map<tag, element>, offset}.
 */
function parseElements(reader, offset, end, delimiter = null) {
  const elements = new Map();
  while (offset + 8 <= end) {
    const header = reader.header(offset);
    if (header.tag === delimiter) return { elements, offset: header.start };
    const element = {
      tag: header.tag,
      vr: header.vr,
      start: header.start,
      length: header.length,
    };
    const sequence = header.vr === "SQ" ||
      (!header.vr && IMPLICIT_SEQUENCES.has(header.tag)) ||
      (header.length === UNDEFINED && header.tag !== tags.pixels &&
        header.vr !== "UN");
    if (header.tag === tags.pixels && header.length === UNDEFINED) {
      const parsed = parseFragments(reader, header.start);
      element.fragments = parsed.fragments;
      element.offsets = parsed.offsets;
      elements.set(header.tag, element);
      offset = parsed.offset;
      continue;
    }
    if (sequence) {
      const parsed = parseSequence(reader, header.start, header.length);
      element.items = parsed.items;
      elements.set(header.tag, element);
      offset = parsed.offset;
      continue;
    }
    if (header.length === UNDEFINED) {
      fail(
        "DICOM elements of undefined length other than sequences are unsupported.",
      );
    }
    reader.require(header.start, header.length);
    elements.set(header.tag, element);
    offset = header.start + header.length;
  }
  return { elements, offset };
}

function parseSequence(reader, start, length) {
  const items = [];
  const end = length === UNDEFINED ? reader.bytes.length : start + length;
  let offset = start;
  while (offset + 8 <= end) {
    const header = reader.header(offset);
    if (header.tag === SEQUENCE_END) return { items, offset: header.start };
    if (header.tag !== ITEM) fail("Malformed DICOM sequence.");
    if (header.length === UNDEFINED) {
      const parsed = parseElements(
        reader,
        header.start,
        reader.bytes.length,
        ITEM_END,
      );
      items.push(parsed.elements);
      offset = parsed.offset;
    } else {
      items.push(
        parseElements(reader, header.start, header.start + header.length)
          .elements,
      );
      offset = header.start + header.length;
    }
  }
  if (length === UNDEFINED) fail("DICOM sequence is missing its delimiter.");
  return { items, offset: end };
}

function parseFragments(reader, start) {
  const fragments = [];
  let offsets = [];
  let offset = start;
  let first = true;
  while (offset + 8 <= reader.bytes.length) {
    const tag = reader.tag(offset);
    const length = reader.view.getUint32(offset + 4, true);
    const itemStart = offset;
    offset += 8;
    if (tag === SEQUENCE_END) {
      const origin = fragments[0]?.position ?? 0;
      for (const fragment of fragments) fragment.position -= origin;
      return { fragments, offsets, offset };
    }
    if (tag !== ITEM) fail("Malformed encapsulated DICOM pixel data.");
    reader.require(offset, length);
    const data = reader.bytes.subarray(offset, offset + length);
    if (first) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      offsets = Array.from(
        { length: length / 4 },
        (_, i) => view.getUint32(i * 4, true),
      );
      first = false;
    } else {
      fragments.push({ position: itemStart, data });
    }
    offset += length;
  }
  fail("Encapsulated DICOM pixel data is missing its delimiter.");
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(
    new DecompressionStream("deflate-raw"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Parses a DICOM Part 10 file, or a raw dataset without a preamble. */
export async function parseDicom(bytes) {
  let offset = bytes.length >= 132 && ascii(bytes, 128, 4) === "DICM" ? 132 : 0;
  const metaReader = new Reader(bytes, true, true);
  const meta = new Map();
  while (
    offset + 8 <= bytes.length &&
    metaReader.view.getUint16(offset, true) === 0x0002
  ) {
    const header = metaReader.header(offset);
    metaReader.require(header.start, header.length);
    meta.set(header.tag, {
      tag: header.tag,
      vr: header.vr,
      start: header.start,
      length: header.length,
    });
    offset = header.start + header.length;
  }
  const syntaxElement = meta.get(tags.transferSyntax);
  const transferSyntax = syntaxElement
    ? ascii(bytes, syntaxElement.start, syntaxElement.length).replace(
      /[\0 ]+$/,
      "",
    )
    : isVr(bytes, offset + 4)
    ? EXPLICIT_LE
    : IMPLICIT_LE;
  let body = bytes;
  if (transferSyntax === DEFLATED_LE) {
    body = await inflateRaw(bytes.subarray(offset));
    offset = 0;
  }
  const reader = new Reader(
    body,
    transferSyntax !== EXPLICIT_BE,
    transferSyntax !== IMPLICIT_LE,
  );
  const { elements } = parseElements(reader, offset, body.length);
  return { transferSyntax, reader, elements };
}

function elementText(dataset, element) {
  return ascii(dataset.reader.bytes, element.start, element.length).replace(
    /[\0 ]+$/,
    "",
  ).trim();
}

export function text(dataset, tag, elements = dataset.elements) {
  const element = elements.get(tag);
  return element ? elementText(dataset, element) : null;
}

function numbers(dataset, tag, elements = dataset.elements) {
  const element = elements.get(tag);
  if (!element || !element.length) return null;
  const { view, little } = dataset.reader;
  const vr = element.vr;
  if (vr === "US" || vr === "SS" || (!vr && IMPLICIT_US.has(tag))) {
    const count = element.length / 2;
    return Array.from(
      { length: count },
      (_, i) =>
        vr === "SS"
          ? view.getInt16(element.start + i * 2, little)
          : view.getUint16(element.start + i * 2, little),
    );
  }
  if (vr === "UL" || vr === "SL") {
    return Array.from(
      { length: element.length / 4 },
      (_, i) =>
        vr === "SL"
          ? view.getInt32(element.start + i * 4, little)
          : view.getUint32(element.start + i * 4, little),
    );
  }
  if (vr === "FL") {
    return Array.from(
      { length: element.length / 4 },
      (_, i) => view.getFloat32(element.start + i * 4, little),
    );
  }
  if (vr === "FD") {
    return Array.from(
      { length: element.length / 8 },
      (_, i) => view.getFloat64(element.start + i * 8, little),
    );
  }
  const values = elementText(dataset, element).split("\\").map((value) =>
    Number(value.trim())
  );
  return values.every(Number.isFinite) ? values : null;
}

export function number(
  dataset,
  tag,
  fallback = null,
  elements = dataset.elements,
) {
  return numbers(dataset, tag, elements)?.[0] ?? fallback;
}

function functional(dataset, frame, sequenceTag, tag) {
  if (dataset.elements.has(tag)) return { elements: dataset.elements };
  const candidates = [
    [dataset.elements.get(tags.perFrameGroups)?.items, frame],
    [dataset.elements.get(tags.sharedGroups)?.items, 0],
  ];
  for (const [groups, index] of candidates) {
    const macro = groups?.[index]?.get(sequenceTag)?.items?.[0];
    if (macro?.has(tag)) return { elements: macro };
  }
  return null;
}

function functionalNumber(dataset, frame, sequenceTag, tag) {
  const found = functional(dataset, frame, sequenceTag, tag);
  return found ? number(dataset, tag, null, found.elements) : null;
}

export function valueUnit(dataset, frame = 0) {
  const found = functional(
    dataset,
    frame,
    tags.valueTransformation,
    tags.rescaleType,
  );
  const rescaleType = found
    ? text(dataset, tags.rescaleType, found.elements)
    : null;
  if (rescaleType) return rescaleType === "US" ? null : rescaleType;
  const hasRescale =
    functional(dataset, frame, tags.valueTransformation, tags.intercept) !==
      null;
  const isCt = (text(dataset, tags.modality) ?? "").toUpperCase() === "CT" ||
    CT_STORAGE.includes(text(dataset, tags.sopClass));
  return isCt && hasRescale ? "HU" : null;
}

function pixelSpacing(dataset, frame) {
  const found = functional(
    dataset,
    frame,
    tags.pixelMeasures,
    tags.pixelSpacing,
  );
  const spacing = found
    ? numbers(dataset, tags.pixelSpacing, found.elements)
    : null;
  if (
    !spacing || spacing.length < 2 || !(spacing[0] > 0) || !(spacing[1] > 0)
  ) return null;
  return { dx: spacing[1], dy: spacing[0] };
}

/** Stored-value representation of the padding value (implicit VR reads it unsigned). */
function storedValue(value, signed, bitsAllocated) {
  if (value === null) return null;
  if (signed && value >= 2 ** (bitsAllocated - 1)) {
    return value - 2 ** bitsAllocated;
  }
  return value;
}

/* ---------- compressed pixel data ---------- */

function decodePackBits(data, start, end, output) {
  let position = 0;
  let offset = start;
  while (offset < end && position < output.length) {
    const header = data[offset++];
    if (header < 128) {
      const count = header + 1;
      output.set(data.subarray(offset, offset + count), position);
      position += count;
      offset += count;
    } else if (header > 128) {
      const count = 257 - header;
      output.fill(data[offset++], position, position + count);
      position += count;
    }
  }
  if (position < output.length) fail("RLE segment is shorter than the frame.");
}

export function decodeRle(data, pixelCount, bytesPerSample) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const segments = view.getUint32(0, true);
  if (segments !== bytesPerSample) {
    fail(
      `RLE frame has ${segments} segments; expected ${bytesPerSample} for monochrome data.`,
    );
  }
  const planes = [];
  for (let segment = 0; segment < segments; segment++) {
    const start = view.getUint32(4 + segment * 4, true);
    const end = segment + 1 < segments
      ? view.getUint32(8 + segment * 4, true)
      : data.length;
    const plane = new Uint8Array(pixelCount);
    decodePackBits(data, start, end, plane);
    planes.push(plane);
  }
  const values = new Uint32Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    let value = 0;
    for (const plane of planes) value = value * 256 + plane[i];
    values[i] = value;
  }
  return values;
}

/** Decodes a single-component JPEG Lossless (ITU T.81 process 14) frame. */
export function decodeJpegLossless(data) {
  let offset = 0;
  const u16 = (at) => (data[at] << 8) | data[at + 1];
  if (u16(0) !== 0xffd8) fail("JPEG data does not start with SOI.");
  offset = 2;
  const tables = new Map();
  let frame = null;
  let restartInterval = 0;
  let scan = null;
  while (offset < data.length && !scan) {
    if (data[offset] !== 0xff) fail("Malformed JPEG marker segment.");
    const marker = data[offset + 1];
    if (marker === 0xff) {
      offset++;
      continue;
    }
    const length = u16(offset + 2);
    const segment = offset + 4;
    if (marker === 0xc3) {
      if (data[segment + 5] !== 1) {
        fail("Only single-component JPEG Lossless is supported.");
      }
      frame = {
        precision: data[segment],
        rows: u16(segment + 1),
        columns: u16(segment + 3),
      };
    } else if (
      [0xc0, 0xc1, 0xc2, 0xc5, 0xc6, 0xc7, 0xcb, 0xcf].includes(marker)
    ) {
      fail("Only JPEG Lossless (process 14, Huffman coded) is supported.");
    } else if (marker === 0xc4) {
      let at = segment;
      while (at < segment + length - 2) {
        const id = data[at] & 0x0f;
        const counts = data.subarray(at + 1, at + 17);
        let total = 0;
        for (const count of counts) total += count;
        const symbols = data.subarray(at + 17, at + 17 + total);
        const lookup = new Map();
        let code = 0;
        let index = 0;
        for (let bits = 1; bits <= 16; bits++) {
          for (let k = 0; k < counts[bits - 1]; k++) {
            lookup.set((bits << 16) | code, symbols[index++]);
            code++;
          }
          code <<= 1;
        }
        tables.set(id, lookup);
        at += 17 + total;
      }
    } else if (marker === 0xdd) {
      restartInterval = u16(segment);
    } else if (marker === 0xda) {
      scan = {
        table: data[segment + 2] >> 4,
        predictor: data[segment + 3],
        pointTransform: data[segment + 5] & 0x0f,
        start: segment + length - 2,
      };
    }
    offset = segment + length - 2;
  }
  if (!frame || !scan) fail("JPEG Lossless frame or scan header is missing.");
  const table = tables.get(scan.table);
  if (!table) fail("JPEG Lossless Huffman table is missing.");
  const { rows, columns, precision } = frame;
  if (restartInterval && restartInterval % columns !== 0) {
    fail("JPEG Lossless restart intervals must cover whole rows.");
  }
  const output = new Uint16Array(rows * columns);
  const modulus = 1 << 16;
  const initial = 1 << (precision - scan.pointTransform - 1);
  let position = scan.start;
  let buffer = 0;
  let bitCount = 0;
  const readBit = () => {
    if (bitCount === 0) {
      let byte = data[position++];
      if (byte === 0xff) {
        if (data[position] === 0) position++;
        else {
          position--;
          byte = 0;
        }
      }
      buffer = byte;
      bitCount = 8;
    }
    bitCount--;
    return (buffer >> bitCount) & 1;
  };
  const readBits = (count) => {
    let value = 0;
    for (let i = 0; i < count; i++) value = (value << 1) | readBit();
    return value;
  };
  const decodeSymbol = () => {
    let code = 0;
    for (let bits = 1; bits <= 16; bits++) {
      code = (code << 1) | readBit();
      const symbol = table.get((bits << 16) | code);
      if (symbol !== undefined) return symbol;
    }
    fail("Invalid JPEG Lossless Huffman code.");
  };
  const restartRows = restartInterval ? restartInterval / columns : rows;
  let firstRow = 0;
  for (let row = 0; row < rows; row++) {
    if (row && row % restartRows === 0) {
      bitCount = 0;
      while (
        position < data.length &&
        !(data[position] === 0xff && data[position + 1] >= 0xd0 &&
          data[position + 1] <= 0xd7)
      ) {
        position++;
      }
      position += 2;
      firstRow = row;
    }
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      let prediction;
      if (row === firstRow && column === 0) prediction = initial;
      else if (row === firstRow) prediction = output[index - 1];
      else if (column === 0) prediction = output[index - columns];
      else {
        const a = output[index - 1];
        const b = output[index - columns];
        const c = output[index - columns - 1];
        prediction = [
          0,
          a,
          b,
          c,
          a + b - c,
          a + ((b - c) >> 1),
          b + ((a - c) >> 1),
          (a + b) >> 1,
        ][scan.predictor];
      }
      const category = decodeSymbol();
      let difference = 0;
      if (category === 16) difference = 32768;
      else if (category > 0) {
        difference = readBits(category);
        if (difference < 1 << (category - 1)) difference -= (1 << category) - 1;
      }
      output[index] = (((prediction + difference) % modulus) + modulus) %
        modulus;
    }
  }
  if (scan.pointTransform) {
    for (let i = 0; i < output.length; i++) output[i] <<= scan.pointTransform;
  }
  return { rows, columns, precision, values: output };
}

function frameData(element, frame, frameCount) {
  const fragments = element.fragments;
  if (element.offsets.length === frameCount && frameCount > 1) {
    const start = element.offsets[frame];
    const end = frame + 1 < frameCount ? element.offsets[frame + 1] : Infinity;
    const parts = fragments.filter((fragment) =>
      fragment.position >= start && fragment.position < end
    );
    return concat(parts.map((fragment) => fragment.data));
  }
  if (fragments.length === frameCount) return fragments[frame].data;
  if (frameCount === 1) {
    return concat(fragments.map((fragment) => fragment.data));
  }
  fail("Cannot map DICOM fragments to frames without a Basic Offset Table.");
}

function concat(parts) {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let position = 0;
  for (const part of parts) {
    out.set(part, position);
    position += part.length;
  }
  return out;
}

/* ---------- frames ---------- */

export function frameCount(dataset) {
  return Math.max(1, Math.round(number(dataset, tags.frames, 1)));
}

/**
 * Decodes one frame into Float32 values after padding and rescale.
 * Returns {width, height, data, meta} in the shape used by decoder.js.
 */
export function decodeDicomFrame(dataset, frame = 0) {
  const { elements, transferSyntax, reader } = dataset;
  if (UNSUPPORTED[transferSyntax]) {
    fail(
      `${
        UNSUPPORTED[transferSyntax]
      } DICOM cannot be decoded in the browser. Convert it to an uncompressed, RLE or JPEG Lossless transfer syntax, or use the Python package.`,
    );
  }
  const rows = number(dataset, tags.rows, 0);
  const columns = number(dataset, tags.columns, 0);
  const samples = number(dataset, tags.samples, 1);
  const frames = frameCount(dataset);
  if (!rows || !columns) fail("DICOM image dimensions are missing.");
  if (samples !== 1) fail("Only monochrome DICOM is supported.");
  if (frame < 0 || frame >= frames) {
    fail(`Frame ${frame} is outside 0 to ${frames - 1}.`);
  }
  const bitsAllocated = number(dataset, tags.bitsAllocated, 16);
  const bitsStored = number(dataset, tags.bitsStored, bitsAllocated);
  const highBit = number(dataset, tags.highBit, bitsStored - 1);
  const signed = number(dataset, tags.pixelRepresentation, 0) === 1;
  const count = rows * columns;
  const floatElement = elements.get(tags.floatPixels) ??
    elements.get(tags.doublePixels);
  const element = elements.get(tags.pixels);
  const stored = new Float64Array(count);

  if (floatElement) {
    const size = floatElement.tag === tags.floatPixels ? 4 : 8;
    const start = floatElement.start + frame * count * size;
    reader.require(start, count * size);
    for (let i = 0; i < count; i++) {
      stored[i] = size === 4
        ? reader.view.getFloat32(start + i * 4, reader.little)
        : reader.view.getFloat64(start + i * 8, reader.little);
    }
  } else {
    if (!element) fail("DICOM Pixel Data is missing.");
    if (![8, 16, 32].includes(bitsAllocated)) {
      fail(`DICOM with ${bitsAllocated} bits allocated is unsupported.`);
    }
    let raw;
    if (element.fragments) {
      const data = frameData(element, frame, frames);
      if (transferSyntax === RLE_LOSSLESS) {
        raw = decodeRle(data, count, bitsAllocated / 8);
      } else if (JPEG_LOSSLESS.includes(transferSyntax)) {
        const decoded = decodeJpegLossless(data);
        if (decoded.rows !== rows || decoded.columns !== columns) {
          fail("JPEG Lossless frame size differs from the DICOM header.");
        }
        raw = decoded.values;
      } else {
        fail(`Unsupported DICOM transfer syntax: ${transferSyntax}.`);
      }
    } else {
      const size = bitsAllocated / 8;
      const start = element.start + frame * count * size;
      if (start + count * size > element.start + element.length) {
        fail("DICOM Pixel Data is incomplete.");
      }
      raw = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const at = start + i * size;
        raw[i] = size === 1
          ? reader.bytes[at]
          : size === 2
          ? reader.view.getUint16(at, reader.little)
          : reader.view.getUint32(at, reader.little);
      }
    }
    const shift = highBit - bitsStored + 1;
    const range = 2 ** bitsStored;
    for (let i = 0; i < count; i++) {
      let value = Math.floor(raw[i] / 2 ** shift) % range;
      if (signed && value >= range / 2) value -= range;
      stored[i] = value;
    }
  }

  const padding = storedValue(
    number(dataset, tags.paddingValue),
    signed,
    bitsAllocated,
  );
  const limit = storedValue(
    number(dataset, tags.paddingLimit),
    signed,
    bitsAllocated,
  );
  const low = limit === null ? padding : Math.min(padding, limit);
  const high = limit === null ? padding : Math.max(padding, limit);
  const slope =
    functionalNumber(dataset, frame, tags.valueTransformation, tags.slope) ?? 1;
  const intercept = functionalNumber(
    dataset,
    frame,
    tags.valueTransformation,
    tags.intercept,
  ) ?? 0;
  if (!Number.isFinite(slope) || !Number.isFinite(intercept)) {
    fail("DICOM rescale values are invalid.");
  }
  const data = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const value = stored[i];
    data[i] = padding !== null && !floatElement && value >= low && value <= high
      ? NaN
      : value * slope + intercept;
  }
  return {
    width: columns,
    height: rows,
    data,
    meta: {
      format: "DICOM",
      bitDepth: floatElement
        ? (floatElement.tag === tags.floatPixels ? 32 : 64)
        : bitsStored,
      unit: valueUnit(dataset, frame),
      pixelSpacing: pixelSpacing(dataset, frame),
      windowCenter: number(dataset, tags.windowCenter),
      windowWidth: number(dataset, tags.windowWidth),
      photometric: text(dataset, tags.photometric) ?? "MONOCHROME2",
      frame,
      frameCount: frames,
      transferSyntax,
    },
  };
}

/** Header fields used to group and order a series. */
export function seriesInfo(dataset) {
  return {
    seriesUid: text(dataset, tags.seriesUid),
    description: text(dataset, tags.seriesDescription),
    instanceNumber: number(dataset, tags.instanceNumber),
    position: numbers(dataset, tags.position),
    orientation: numbers(dataset, tags.orientation),
    rows: number(dataset, tags.rows, 0),
    columns: number(dataset, tags.columns, 0),
    frameCount: frameCount(dataset),
  };
}

function seriesKey(info, name) {
  const { position, orientation } = info;
  const instance = info.instanceNumber ?? Infinity;
  if (position?.length === 3 && orientation?.length === 6) {
    const [r0, r1, r2, c0, c1, c2] = orientation;
    const normal = [r1 * c2 - r2 * c1, r2 * c0 - r0 * c2, r0 * c1 - r1 * c0];
    const distance = normal[0] * position[0] + normal[1] * position[1] +
      normal[2] * position[2];
    return [0, distance, instance, name];
  }
  return [1, 0, instance, name];
}

/** Orders [{name, info}] by slice position, then Instance Number, then name. */
export function sortSeries(entries) {
  const keyed = entries.map((entry) => ({
    entry,
    key: seriesKey(entry.info, entry.name),
  }));
  keyed.sort((a, b) => {
    for (let i = 0; i < a.key.length; i++) {
      if (a.key[i] < b.key[i]) return -1;
      if (a.key[i] > b.key[i]) return 1;
    }
    return 0;
  });
  return keyed.map(({ entry }) => entry);
}
