import { sourceVersion } from "./provenance.js";

export const EXPORT_DPI = 300;
export const EXPORT_SCALE = EXPORT_DPI / 96;

export const LIGHT_FIGURE = {
  background: "#ffffff",
  text: "#1e293b",
  muted: "#475569",
  grid: "#e2e8f0",
};

let crcTable = null;

function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function physicalChunk(dpi) {
  const pixelsPerMetre = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4);
  view.setUint32(8, pixelsPerMetre);
  view.setUint32(12, pixelsPerMetre);
  chunk[16] = 1;
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  return chunk;
}

/** Replaces any pHYs chunk with one that records the print resolution. */
export function withPngDpi(bytes, dpi = EXPORT_DPI) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = [bytes.subarray(0, 8)];
  let position = 8;
  while (position + 8 <= bytes.length) {
    const length = view.getUint32(position);
    const type = String.fromCharCode(
      ...bytes.subarray(position + 4, position + 8),
    );
    const chunk = bytes.subarray(position, position + length + 12);
    position += length + 12;
    if (type === "pHYs") continue;
    parts.push(chunk);
    if (type === "IHDR") parts.push(physicalChunk(dpi));
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function stampVersion(canvas) {
  const context = canvas.getContext("2d");
  context.setTransform(1, 0, 0, 1, 0, 0);
  const label = `viz-toolbox ${sourceVersion()}`;
  const size = Math.max(10, Math.min(28, Math.floor(canvas.width / 90)));
  context.font = `${size}px ui-monospace, monospace`;
  const width = context.measureText(label).width + size;
  const height = size * 1.6;
  context.fillStyle = "rgba(0, 0, 0, 0.6)";
  context.fillRect(canvas.width - width, canvas.height - height, width, height);
  context.fillStyle = "#ffffff";
  context.textBaseline = "middle";
  context.fillText(
    label,
    canvas.width - width + size / 2,
    canvas.height - height / 2,
  );
}

export async function savePng(canvas, filename) {
  stampVersion(canvas);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/png")
  );
  if (!blob) throw new Error("The browser could not encode the PNG.");
  const bytes = withPngDpi(new Uint8Array(await blob.arrayBuffer()));
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 0);
}

/**
 * Lays tiles out in a captioned grid at print resolution.
 * @param {{canvas: HTMLCanvasElement, caption: string, color?: string, note?: string}[]} tiles
 * @param {{columns?: number, tileWidth?: number, footer?: (context: CanvasRenderingContext2D, width: number) => number}} options
 */
export function figureGrid(tiles, options = {}) {
  const columns = Math.max(
    1,
    Math.min(
      tiles.length,
      options.columns ?? Math.ceil(Math.sqrt(tiles.length)),
    ),
  );
  const rows = Math.ceil(tiles.length / columns);
  const tileWidth = options.tileWidth ?? 320;
  const aspect = tiles.length
    ? tiles[0].canvas.height / tiles[0].canvas.width
    : 1;
  const tileHeight = Math.round(tileWidth * aspect);
  const gap = 12;
  const caption = 18;
  const noteLines = Math.max(0, ...tiles.map((tile) => tile.note ? 1 : 0));
  const cellHeight = tileHeight + caption + noteLines * 15;
  const footerHeight = options.footerHeight ?? 0;
  const width = columns * tileWidth + (columns + 1) * gap;
  const height = rows * (cellHeight + gap) + gap + footerHeight;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * EXPORT_SCALE);
  canvas.height = Math.round(height * EXPORT_SCALE);
  const context = canvas.getContext("2d");
  context.scale(EXPORT_SCALE, EXPORT_SCALE);
  context.fillStyle = LIGHT_FIGURE.background;
  context.fillRect(0, 0, width, height);
  tiles.forEach((tile, index) => {
    const x = gap + (index % columns) * (tileWidth + gap);
    const y = gap + Math.floor(index / columns) * (cellHeight + gap);
    context.imageSmoothingEnabled =
      tile.canvas.width > tileWidth * EXPORT_SCALE;
    context.drawImage(tile.canvas, x, y, tileWidth, tileHeight);
    context.fillStyle = LIGHT_FIGURE.text;
    context.font = "600 12px ui-sans-serif, system-ui";
    context.textBaseline = "top";
    context.fillText(tile.caption, x, y + tileHeight + 4, tileWidth);
    if (tile.note) {
      context.fillStyle = LIGHT_FIGURE.muted;
      context.font = "11px ui-monospace, monospace";
      context.fillText(tile.note, x, y + tileHeight + caption + 1, tileWidth);
    }
  });
  if (options.footer) {
    context.save();
    context.translate(gap, height - footerHeight);
    options.footer(context, width - 2 * gap);
    context.restore();
  }
  return canvas;
}
