import { COLORMAPS } from "./workspace-plot.js";

export const LOCAL_SSIM_SCALE = {
  min: -1,
  max: 1,
  label: "Local SSIM · higher is better",
  lut: COLORMAPS.viridis,
};

export function localMapValue(map, x, y) {
  const column = x - map.x0;
  const row = y - map.y0;
  if (column < 0 || row < 0 || column >= map.width || row >= map.height) {
    return NaN;
  }
  return map.values[row * map.width + column];
}

/** Color limits are shared across images; scores are never clipped in results. */
export function localQualityCanvas(image, map, summary, display, winSize) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (display.overlay) context.drawImage(image.display, 0, 0);
  else {
    context.fillStyle = "#475569";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  const pixels = context.createImageData(map.width, map.height);
  const lut = LOCAL_SSIM_SCALE.lut;
  for (let i = 0; i < map.values.length; i++) {
    const score = map.values[i];
    if (!Number.isFinite(score)) continue;
    const index = Math.max(0, Math.min(255, Math.round((score + 1) * 127.5)));
    pixels.data[i * 4] = lut[index * 3];
    pixels.data[i * 4 + 1] = lut[index * 3 + 1];
    pixels.data[i * 4 + 2] = lut[index * 3 + 2];
    pixels.data[i * 4 + 3] = display.overlay ? 166 : 255;
  }
  const layer = document.createElement("canvas");
  layer.width = map.width;
  layer.height = map.height;
  layer.getContext("2d").putImageData(pixels, 0, 0);
  context.drawImage(layer, map.x0, map.y0);
  if (display.markWorst) {
    const x = summary.worstX - winSize / 2;
    const y = summary.worstY - winSize / 2;
    context.lineWidth = Math.max(2, image.width / 200);
    context.strokeStyle = "#0f172a";
    context.strokeRect(x, y, winSize, winSize);
    context.lineWidth = Math.max(1, image.width / 400);
    context.strokeStyle = "#ffffff";
    context.strokeRect(x, y, winSize, winSize);
  }
  return canvas;
}
