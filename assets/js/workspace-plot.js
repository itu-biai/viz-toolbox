import { decodeNumber } from "./analysis.js";

export const SERIES_COLORS = [
  "#38bdf8",
  "#f472b6",
  "#a3e635",
  "#fbbf24",
  "#c084fc",
  "#f87171",
  "#2dd4bf",
  "#fb923c",
  "#818cf8",
  "#e879f9",
];

export const SELECTION_COLORS = [
  "#facc15",
  "#22d3ee",
  "#fb7185",
  "#4ade80",
  "#a78bfa",
  "#fdba74",
];

function niceTicks(min, max, count = 5) {
  if (!(max > min)) return [min];
  const raw = (max - min) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= raw);
  const ticks = [];
  for (
    let v = Math.ceil(min / step) * step;
    v <= max + step * 1e-9;
    v += step
  ) {
    ticks.push(Number(v.toPrecision(12)));
  }
  return ticks;
}

export function formatValue(value, digits = 4) {
  const number = decodeNumber(value);
  if (typeof number !== "number") {
    return number === undefined ? "—" : String(number);
  }
  if (Number.isNaN(number)) return "—";
  if (number === Infinity) return "∞";
  if (number === -Infinity) return "−∞";
  if (Number.isInteger(number) && Math.abs(number) < 1e7) return String(number);
  const magnitude = Math.abs(number);
  if (magnitude !== 0 && (magnitude < 1e-3 || magnitude >= 1e6)) {
    return number.toExponential(2);
  }
  return number.toPrecision(digits);
}

export const DARK_PLOT = {
  background: null,
  text: "#94a3b8",
  grid: "#1e293b",
  foreground: "#f8fafc",
};

/**
 * Draws line series. Without a size the canvas fills its CSS box on screen;
 * figure exports pass a size, a scale and a light theme.
 * A series colour of "foreground" follows the theme.
 * @param {HTMLCanvasElement} canvas
 * @param {{series: {label: string, color: string, x: number[], y: number[]}[], xLabel: string, yLabel: string, logY?: boolean}} plot
 * @param {{width?: number, height?: number, scale?: number, theme?: Object, legend?: boolean}} options
 */
export function drawLinePlot(canvas, plot, options = {}) {
  const theme = { ...DARK_PLOT, ...options.theme };
  const ratio = options.scale ?? (globalThis.devicePixelRatio || 1);
  const width = options.width ?? (canvas.clientWidth || 320);
  const height = options.height ?? (canvas.clientHeight || 180);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  if (theme.background) {
    context.fillStyle = theme.background;
    context.fillRect(0, 0, width, height);
  }
  const colorOf = (series) =>
    series.color === "foreground" ? theme.foreground : series.color;
  const transformY = (value) =>
    plot.logY ? (value > 0 ? Math.log10(value) : NaN) : value;
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const series of plot.series) {
    series.x.forEach((xValue, index) => {
      const x = decodeNumber(xValue);
      const y = transformY(decodeNumber(series.y[index]));
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    });
  }
  context.font = "11px ui-monospace, monospace";
  context.fillStyle = theme.text;
  if (!Number.isFinite(xMin)) {
    context.fillText("No finite values to plot.", 12, height / 2);
    return;
  }
  if (yMax === yMin) {
    yMax += 1;
    yMin -= 1;
  }
  if (xMax === xMin) xMax += 1;
  const yTickLabel = (tick) =>
    plot.logY ? formatValue(10 ** tick, 2) : formatValue(tick, 3);
  const widestTick = Math.max(
    ...niceTicks(yMin, yMax).map((tick) =>
      context.measureText(yTickLabel(tick)).width
    ),
  );
  const pad = {
    left: Math.max(52, Math.ceil(widestTick) + 26),
    right: 10,
    top: 10,
    bottom: 30,
  };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const px = (x) => pad.left + ((x - xMin) / (xMax - xMin)) * plotWidth;
  const py = (y) => pad.top + (1 - (y - yMin) / (yMax - yMin)) * plotHeight;

  context.strokeStyle = theme.grid;
  context.lineWidth = 1;
  context.textAlign = "center";
  for (const tick of niceTicks(xMin, xMax)) {
    context.beginPath();
    context.moveTo(px(tick), pad.top);
    context.lineTo(px(tick), pad.top + plotHeight);
    context.stroke();
    context.fillText(formatValue(tick, 3), px(tick), height - 16);
  }
  context.textAlign = "right";
  for (const tick of niceTicks(yMin, yMax)) {
    context.beginPath();
    context.moveTo(pad.left, py(tick));
    context.lineTo(pad.left + plotWidth, py(tick));
    context.stroke();
    context.fillText(yTickLabel(tick), pad.left - 4, py(tick) + 3);
  }
  context.textAlign = "center";
  context.fillText(plot.xLabel, pad.left + plotWidth / 2, height - 3);
  context.save();
  context.translate(10, pad.top + plotHeight / 2);
  context.rotate(-Math.PI / 2);
  context.fillText(plot.yLabel, 0, 0);
  context.restore();

  for (const series of plot.series) {
    context.strokeStyle = colorOf(series);
    context.lineWidth = 1.5;
    context.beginPath();
    let drawing = false;
    series.x.forEach((xValue, index) => {
      const x = decodeNumber(xValue);
      const y = transformY(decodeNumber(series.y[index]));
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        drawing = false;
        return;
      }
      if (drawing) context.lineTo(px(x), py(y));
      else context.moveTo(px(x), py(y));
      drawing = true;
    });
    context.stroke();
  }
  if (options.legend) {
    drawLegend(context, plot.series, colorOf, theme, pad.left + plotWidth);
  }
}

function drawLegend(context, series, colorOf, theme, right) {
  if (!series.length) return;
  context.font = "11px ui-sans-serif, system-ui";
  context.textAlign = "left";
  context.textBaseline = "middle";
  const labelWidth = Math.max(
    ...series.map((item) => context.measureText(item.label).width),
  );
  const width = labelWidth + 34;
  const rowHeight = 15;
  const x = right - width - 6;
  const y = 16;
  context.fillStyle = theme.background ?? "rgba(2,6,23,0.8)";
  context.strokeStyle = theme.grid;
  context.fillRect(x, y, width, series.length * rowHeight + 8);
  context.strokeRect(x, y, width, series.length * rowHeight + 8);
  series.forEach((item, index) => {
    const rowY = y + 4 + rowHeight * index + rowHeight / 2;
    context.strokeStyle = colorOf(item);
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(x + 6, rowY);
    context.lineTo(x + 24, rowY);
    context.stroke();
    context.fillStyle = theme.text;
    context.fillText(item.label, x + 28, rowY);
  });
}

function buildLut(stops) {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, c0] = stops[k];
    const [t1, c1] = stops[k + 1];
    const f = (t - t0) / (t1 - t0 || 1);
    for (let channel = 0; channel < 3; channel++) {
      lut[i * 3 + channel] = c0[channel] + (c1[channel] - c0[channel]) * f;
    }
  }
  return lut;
}

export const COLORMAPS = {
  magma: buildLut([
    [0, [0, 0, 4]],
    [0.25, [81, 18, 124]],
    [0.5, [183, 55, 121]],
    [0.75, [252, 137, 97]],
    [1, [252, 253, 191]],
  ]),
  viridis: buildLut([
    [0, [68, 1, 84]],
    [0.13, [72, 36, 117]],
    [0.25, [59, 82, 139]],
    [0.38, [44, 113, 142]],
    [0.5, [33, 145, 140]],
    [0.63, [39, 174, 128]],
    [0.75, [94, 201, 98]],
    [0.88, [170, 220, 50]],
    [1, [253, 231, 37]],
  ]),
  inferno: buildLut([
    [0, [0, 0, 4]],
    [0.13, [40, 11, 84]],
    [0.25, [101, 21, 110]],
    [0.38, [159, 42, 99]],
    [0.5, [212, 72, 66]],
    [0.63, [245, 125, 21]],
    [0.75, [250, 193, 39]],
    [1, [252, 255, 164]],
  ]),
  hot: buildLut([
    [0, [11, 0, 0]],
    [0.35, [230, 0, 0]],
    [0.7, [255, 210, 0]],
    [1, [255, 255, 255]],
  ]),
  grayscale: buildLut([
    [0, [0, 0, 0]],
    [1, [255, 255, 255]],
  ]),
  diverging: buildLut([
    [0, [59, 76, 192]],
    [0.5, [221, 221, 221]],
    [1, [180, 4, 38]],
  ]),
};
