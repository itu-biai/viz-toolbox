import { measureSlices } from "./volume.js";
import { comparisonControls, linkedStacks } from "./comparison.js";
import { openComposer } from "./composer.js";
import { geometryEditor, selectionHistory } from "./selection-editor.js";
import {
  autoWindowRange,
  decodedRange,
  decodeImageFile,
  renderWindowed,
} from "./decoder.js";
import {
  decodeDicomFrame,
  frameCount,
  parseDicom,
  seriesInfo,
  sortSeries,
} from "./dicom.js";
import { sha256, sourceVersion } from "./provenance.js";
import { EXPORT_SCALE, figureGrid, LIGHT_FIGURE, savePng } from "./figure.js";
import {
  ANALYSIS_TYPES,
  decodeNumber,
  defaultParameters,
  selectionBounds,
  withDefaults,
} from "./analysis.js";
import {
  compareWorkspaces,
  createWorkspace,
  decodeWorkspaceLink,
  encodeWorkspaceLink,
  migrateSession,
  seriesHash,
  validateWorkspace,
  WORKSPACE_FORMAT,
  workspaceToProtocol,
} from "./workspace-model.js";
import { AnalysisRunner } from "./workspace-runner.js";
import {
  beginRestore,
  cachedFile,
  cacheFile,
  clearCache,
  endRestore,
  lastWorkspace,
  saveLastWorkspace,
} from "./workspace-cache.js";
import {
  LOCAL_SSIM_SCALE,
  localMapValue,
  localQualityCanvas,
} from "./local-quality-view.js";
import {
  COLORMAPS,
  drawLinePlot,
  formatValue,
  SELECTION_COLORS,
  SERIES_COLORS,
} from "./workspace-plot.js";

const EXAMPLES = [
  "gt.png",
  "BM3D.png",
  "FDK.png",
  "Noise2Inverse.png",
  "Sirt.png",
  "TV.png",
];
const MAX_IMAGES = 32;
const MEMORY_LIMIT = 1024 * 1024 * 1024;
const WINDOW_PRESETS = {
  soft: { level: 40, width: 400 },
  lung: { level: -600, width: 1500 },
  bone: { level: 500, width: 2000 },
};
const SHAPE_NAMES = {
  rect: "Rect",
  ellipse: "Ellipse",
  polygon: "Polygon",
  line: "Line",
};

const $ = (selector) => document.querySelector(selector);
const root = $("#workspace");
const privateSession = new URLSearchParams(location.search).has("private");
if (privateSession) {
  $("#privateSession").hidden = true;
  $("#storage").textContent = "Private session · autosave off";
  $("#newWorkspace").title = "Clear this private session";
}
const runner = new AnalysisRunner(root.dataset.worker);

const state = {
  images: [],
  selections: [],
  panels: [],
  activeImageId: null,
  referenceId: null,
  activeSelectionId: null,
  tool: "select",
  view: { scale: 1, x: 0, y: 0 },
  viewer: { mode: "single", columns: 0 },
  lens: { enabled: false, factor: 4, point: null },
  window: { preset: "auto", level: null, width: null, linked: true },
  pendingImport: null,
  counters: { image: 1, selection: 1, analysis: 1 },
};

const edits = selectionHistory(state, () => {
  renderSelections();
  renderPanelBindings();
  draw();
  computeAll();
});

function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function setStatus(message) {
  $("#status").textContent = message;
  $("#status").title = message;
}

function nextId(kind, taken) {
  let id;
  do {
    id = `${
      kind === "image" ? "img" : kind === "selection" ? "sel" : "a"
    }${state.counters[kind]++}`;
  } while (taken.some((item) => item.id === id));
  return id;
}

function imageById(id) {
  return state.images.find((image) => image.id === id);
}

function selectionById(id) {
  return state.selections.find((selection) => selection.id === id);
}

function activeImage() {
  return imageById(state.activeImageId);
}

function saveFile(content, type, filename) {
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(new Blob([content], { type }));
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 0);
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function keepInCache(hash, file) {
  if (privateSession) return;
  persistence.decoding.add(hash);
  cacheFile(hash, file).catch((error) =>
    console.warn(`Could not cache ${file.name}:`, error)
  );
}

async function guarded(action) {
  try {
    await action();
  } catch (error) {
    console.error(error);
    setStatus(error.message);
  }
}

/* ---------- images ---------- */

function imageBytes(image) {
  const stored = image.storedData && image.storedData !== image.data
    ? image.storedData.byteLength
    : 0;
  return image.data.byteLength + stored +
    Object.values(image.channels ?? {}).reduce(
      (sum, plane) => sum + plane.byteLength,
      0,
    );
}

function memoryUsed() {
  return state.images.reduce((sum, image) => sum + imageBytes(image), 0);
}

function renderMemory() {
  const megabytes = memoryUsed() / (1024 * 1024);
  $("#memory").textContent = state.images.length
    ? `· ${state.images.length} · ${megabytes.toFixed(0)} MB`
    : "";
}

const SIGNED_16_BIT_OFFSET = -32768;

/**
 * Suggests -32768 for a 16-bit file that stores signed values such as HU
 * shifted into the unsigned range. Its padding sits at most a few thousand
 * below 32768, so values straddle the midpoint.
 */
function suggestedValueOffset(image) {
  if (image.format === "DICOM" || image.channels || image.bitDepth !== 16) {
    return null;
  }
  const { min, max } = decodedRange({ data: image.storedData });
  return min >= 32768 - 4096 && min < 32768 && max > 32768
    ? SIGNED_16_BIT_OFFSET
    : null;
}

function applyValueOffset(image) {
  const offset = image.valueOffset;
  if (!offset) {
    image.data = image.storedData;
    return;
  }
  const shifted = new Float32Array(image.storedData.length);
  for (let i = 0; i < shifted.length; i++) {
    shifted[i] = image.storedData[i] + offset;
  }
  image.data = shifted;
}

function setValueOffset(image, offset) {
  image.valueOffset = Number.isFinite(offset) ? offset : 0;
  applyValueOffset(image);
  imageChanged(image);
  syncWindowInputs();
  renderMemory();
}

function windowFor(image) {
  const setting = state.window.linked ? state.window : image.window;
  if (WINDOW_PRESETS[setting.preset]) return WINDOW_PRESETS[setting.preset];
  if (setting.preset === "custom") {
    return { level: setting.level, width: setting.width };
  }
  return { level: null, width: null };
}

function renderDisplay(image) {
  const setting = state.window.linked ? state.window : image.window;
  if (image.bitmap && setting.preset === "auto") {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image.bitmap, 0, 0);
    image.display = canvas;
    return;
  }
  const { level, width } = windowFor(image);
  image.display = renderWindowed(
    {
      width: image.width,
      height: image.height,
      data: image.data,
      meta: image.meta,
    },
    level,
    width,
  );
}

function imageRecord(image) {
  const record = {
    id: image.id,
    name: image.name,
    sha256: image.sha256,
    width: image.width,
    height: image.height,
    unit: image.unit,
    pixelSpacing: image.pixelSpacing,
    format: image.format,
    bitDepth: image.bitDepth,
    frame: image.frame,
    frameCount: image.frameCount,
  };
  if (image.sources) record.sources = image.sources;
  if (image.pixelSpacing && !image.meta.pixelSpacing) {
    record.manualSpacing = true;
  }
  if (image.example) record.example = true;
  if (image.valueOffset) record.valueOffset = image.valueOffset;
  return record;
}

/**
 * Registers a decoded image. decoded follows decoder.js: {width, height,
 * data, bitmap?, meta}. identity carries the name, hash, sources and a
 * frame loader for stacks.
 */
function addDecodedImage(decoded, identity) {
  if (state.images.length >= MAX_IMAGES) {
    throw new Error(`A workspace holds at most ${MAX_IMAGES} images.`);
  }
  if (memoryUsed() + imageBytes(decoded) > MEMORY_LIMIT) {
    throw new Error(
      `Loading ${identity.name} would exceed the ${
        MEMORY_LIMIT / 2 ** 30
      } GB image memory limit. Remove images first.`,
    );
  }
  const id = identity.id && !imageById(identity.id)
    ? identity.id
    : nextId("image", state.images);
  const image = {
    id,
    name: identity.name,
    sha256: identity.sha256,
    sources: identity.sources ?? null,
    example: Boolean(identity.example),
    loadFrame: identity.loadFrame ?? null,
    frame: identity.frame ?? 0,
    frameCount: decoded.meta.frameCount ?? identity.frameCount ?? 1,
    width: decoded.width,
    height: decoded.height,
    storedData: decoded.data,
    valueOffset: identity.valueOffset ?? 0,
    channels: decoded.channels ?? null,
    bitmap: decoded.bitmap ?? null,
    meta: decoded.meta,
    unit: decoded.meta.unit ?? null,
    pixelSpacing: decoded.meta.pixelSpacing
      ? {
        row: decoded.meta.pixelSpacing.dy,
        column: decoded.meta.pixelSpacing.dx,
      }
      : identity.pixelSpacing ?? null,
    format: decoded.meta.format,
    bitDepth: decoded.meta.bitDepth,
    window: { preset: "auto", level: null, width: null },
    color: SERIES_COLORS[state.images.length % SERIES_COLORS.length],
  };
  applyValueOffset(image);
  renderDisplay(image);
  state.images.push(image);
  runner.putImage(image);
  if (!state.activeImageId) {
    state.activeImageId = id;
    fitView();
  }
  const looksLikeReference = (name) => /^(gt|ref)([^a-z]|$)/i.test(name);
  if (
    !state.referenceId ||
    (looksLikeReference(image.name) &&
      !looksLikeReference(imageById(state.referenceId).name))
  ) {
    state.referenceId = id;
  }
  syncWindowInputs();
  renderImages();
  renderPanelBindings();
  renderMemory();
  if (state.viewer.mode === "grid") fitView();
  draw();
  return image;
}

async function isDicomFile(file) {
  if (/\.(dcm|dicom)$/i.test(file.name)) return true;
  const head = new Uint8Array(await file.slice(128, 132).arrayBuffer());
  return String.fromCharCode(...head) === "DICM";
}

async function readDicomEntry(file) {
  const parsed = await parseDicom(new Uint8Array(await file.arrayBuffer()));
  return { file, name: file.name, parsed, info: seriesInfo(parsed) };
}

function addDicomImage(parsed, identity) {
  const frames = frameCount(parsed);
  const frame = identity.frame ?? (frames > 1 ? Math.floor(frames / 2) : 0);
  return addDecodedImage(decodeDicomFrame(parsed, frame), {
    ...identity,
    frame,
    loadFrame: frames > 1 ? (index) => decodeDicomFrame(parsed, index) : null,
  });
}

/**
 * Builds one image from single-frame files of a series. The slice order
 * follows docs/protocol.md; frame indexes that order.
 */
async function addSeries(entries, identity = {}) {
  const ordered = sortSeries(entries);
  const first = ordered[0].info;
  for (const entry of ordered) {
    if (
      entry.info.rows !== first.rows || entry.info.columns !== first.columns
    ) {
      throw new Error(
        `${entry.name} has different dimensions from the rest of its series.`,
      );
    }
  }
  const sources = [];
  for (const entry of ordered) {
    const hash = entry.sha256 ?? await sha256(entry.file);
    sources.push({ name: entry.name, sha256: hash });
    keepInCache(hash, entry.file);
  }
  const count = ordered.length;
  const decodeSlice = (index) => {
    const decoded = decodeDicomFrame(ordered[index].parsed, 0);
    decoded.meta.frameCount = count;
    return decoded;
  };
  const frame = identity.frame ?? Math.floor(count / 2);
  return addDecodedImage(decodeSlice(frame), {
    name: identity.name ??
      (first.description || `Series …${(first.seriesUid ?? "").slice(-8)}`),
    ...identity,
    sha256: await seriesHash(sources.map((source) => source.sha256)),
    sources,
    frame,
    loadFrame: decodeSlice,
  });
}

async function loadFile(file, identity = {}) {
  const hash = await sha256(file);
  if (!identity.example) keepInCache(hash, file);
  if (await isDicomFile(file)) {
    const { parsed } = await readDicomEntry(file);
    return addDicomImage(parsed, {
      name: file.name,
      sha256: hash,
      ...identity,
    });
  }
  const decoded = await decodeImageFile(file);
  return addDecodedImage(decoded, {
    name: file.name,
    sha256: hash,
    ...identity,
  });
}

async function loadFiles(files) {
  const list = Array.from(files);
  const workspaceFile = list.find((file) => /\.json$/i.test(file.name));
  if (workspaceFile) return importWorkspaceFile(workspaceFile);
  const series = new Map();
  const singles = [];
  for (const file of list) {
    if (!(await isDicomFile(file))) {
      singles.push(file);
      continue;
    }
    try {
      const entry = await readDicomEntry(file);
      const key = entry.info.frameCount === 1 && entry.info.seriesUid;
      if (key) series.set(key, [...(series.get(key) ?? []), entry]);
      else singles.push(file);
    } catch (error) {
      setStatus(`Could not read ${file.name}: ${error.message}`);
      return;
    }
  }
  let loaded = 0;
  for (const entries of series.values()) {
    if (entries.length === 1) {
      singles.push(entries[0].file);
      continue;
    }
    try {
      await addSeries(entries);
      loaded++;
    } catch (error) {
      setStatus(`Could not load the series: ${error.message}`);
      return;
    }
  }
  for (const file of singles) {
    try {
      await loadFile(file);
      loaded++;
    } catch (error) {
      setStatus(`Could not load ${file.name}: ${error.message}`);
      return;
    }
  }
  if (loaded) setStatus(`Loaded ${loaded} image${loaded === 1 ? "" : "s"}.`);
}

async function fetchExample(name) {
  const response = await fetch(`/examples/${name}`);
  if (!response.ok) throw new Error(`Could not load example ${name}.`);
  return new File([await response.blob()], name, { type: "image/png" });
}

async function loadExamples() {
  for (const name of EXAMPLES) {
    if (state.images.some((image) => image.name === name && image.example)) {
      continue;
    }
    await loadFile(await fetchExample(name), { example: true });
  }
  setStatus("Loaded the example reconstructions. gt.png is the reference.");
}

function removeImage(id) {
  const index = state.images.findIndex((image) => image.id === id);
  if (index < 0) return;
  state.images.splice(index, 1);
  runner.dropImage(id);
  if (state.activeImageId === id) {
    state.activeImageId = state.images[Math.max(0, index - 1)]?.id ?? null;
  }
  if (state.referenceId === id) state.referenceId = state.images[0]?.id ?? null;
  for (const panel of state.panels) {
    const analysis = panel.analysis;
    const affected = analysis.images.includes(id) || analysis.reference === id;
    analysis.images = analysis.images.filter((item) => item !== id);
    if (analysis.reference === id) analysis.reference = null;
    if (affected) {
      schedule(panel);
    }
  }
  renderImages();
  renderPanelBindings();
  renderMemory();
  if (state.viewer.mode === "grid") fitView();
  draw();
}

function imageChanged(image) {
  runner.putImage(image);
  renderDisplay(image);
  for (const panel of state.panels) {
    if (
      panel.analysis.images.includes(image.id) ||
      panel.analysis.reference === image.id
    ) schedule(panel);
  }
  renderImages();
  draw();
}

function setFrame(image, frame) {
  if (!image?.loadFrame) return;
  try {
    const targets = $("#linkSlices").checked
      ? linkedStacks(state.images)
      : [image];
    const changes = targets.filter((target) => target.frame !== frame).map(
      (target) => [target, target.loadFrame(frame)],
    );
    for (const [target, decoded] of changes) applyFrame(target, frame, decoded);
  } catch (error) {
    $("#linkSlices").checked = false;
    renderImages();
    throw error;
  }
}

function applyFrame(image, frame, decoded) {
  image.frame = frame;
  image.storedData = decoded.data;
  applyValueOffset(image);
  image.channels = decoded.channels ?? null;
  image.meta = decoded.meta;
  image.unit = decoded.meta.unit ?? image.unit;
  if (decoded.meta.pixelSpacing) {
    image.pixelSpacing = {
      row: decoded.meta.pixelSpacing.dy,
      column: decoded.meta.pixelSpacing.dx,
    };
  }
  imageChanged(image);
}

/* ---------- sidebar ---------- */

function renderImages() {
  $("#compareTools").hidden = state.images.length < 2;
  $("#linkControl").hidden = state.images.filter((i) => i.loadFrame).length < 2;
  if ($("#linkControl").hidden) $("#linkSlices").checked = false;
  comparison.sync();
  const list = $("#imageList");
  list.replaceChildren();
  for (const image of state.images) {
    const item = element(
      "li",
      image.id === state.activeImageId ? "list-item is-active" : "list-item",
    );
    const top = element("div", "item-row");
    const dot = element("span", "color-dot");
    dot.style.background = image.color;
    const name = element("button", "item-name", image.name);
    name.type = "button";
    name.title = `Show ${image.name}`;
    name.addEventListener("click", () => setActiveImage(image.id));
    const reference = element(
      "button",
      "icon-btn",
      image.id === state.referenceId ? "★" : "☆",
    );
    reference.type = "button";
    reference.title = "Default reference for new panels";
    reference.setAttribute(
      "aria-pressed",
      String(image.id === state.referenceId),
    );
    reference.addEventListener("click", () => {
      state.referenceId = image.id;
      renderImages();
    });
    const remove = element("button", "icon-btn icon-btn-danger", "✕");
    remove.type = "button";
    remove.title = `Remove ${image.name}`;
    remove.addEventListener("click", () => removeImage(image.id));
    top.append(dot, name, reference, remove);
    const details = element("div", "item-meta");
    details.append(
      element("span", "", `${image.width}×${image.height}`),
      element("span", "", image.unit ?? "unit ?"),
      element("span", "", `${image.bitDepth}-bit ${image.format}`),
    );
    if (image.frameCount > 1) {
      details.append(
        element("span", "", `slice ${image.frame + 1}/${image.frameCount}`),
      );
    }
    item.append(top, details);
    const spacing = element("div", "item-spacing");
    spacing.append(element("span", "", "mm/px"));
    for (const axis of ["row", "column"]) {
      const input = element("input", "input input-tiny");
      input.type = "number";
      input.step = "any";
      input.min = "0";
      input.placeholder = axis;
      input.title = `${axis === "row" ? "Row" : "Column"} spacing in mm`;
      input.value = image.pixelSpacing?.[axis] ?? "";
      input.disabled = Boolean(image.meta.pixelSpacing);
      input.addEventListener("change", () => {
        const row = Number(spacing.querySelector('[placeholder="row"]').value);
        const column = Number(
          spacing.querySelector('[placeholder="column"]').value,
        );
        if ((row > 0) !== (column > 0)) {
          setStatus("Enter both spacings, or clear both to remove spacing.");
          return;
        }
        image.pixelSpacing = row > 0 && column > 0 ? { row, column } : null;
        imageChanged(image);
      });
      spacing.append(input);
    }
    item.append(spacing);
    if (!image.channels && !image.bitmap) item.append(valueOffsetRow(image));
    list.append(item);
  }
  const select = $("#activeImage");
  select.replaceChildren(
    ...state.images.map((image) => {
      const option = element("option", "", image.name);
      option.value = image.id;
      return option;
    }),
  );
  select.value = state.activeImageId ?? "";
  const image = activeImage();
  $("#viewerEmpty").hidden = Boolean(image);
  $("#frameControl").hidden = !(image?.frameCount > 1);
  if (image?.frameCount > 1) {
    $("#frameSlider").max = String(image.frameCount - 1);
    $("#frameSlider").value = String(image.frame);
    $("#frameLabel").textContent = `${image.frame + 1}/${image.frameCount}`;
  }
}

function valueOffsetRow(image) {
  const row = element("div", "item-spacing");
  const input = element("input", "input input-tiny");
  input.type = "number";
  input.step = "any";
  input.placeholder = "0";
  input.title =
    "Added to every stored value before display and analysis, for example -32768 for HU saved as unsigned 16-bit";
  input.value = image.valueOffset ? String(image.valueOffset) : "";
  input.addEventListener(
    "change",
    () => setValueOffset(image, Number(input.value)),
  );
  row.append(element("span", "", "offset"), input);
  const suggestion = image.valueOffset ? null : suggestedValueOffset(image);
  if (suggestion !== null) {
    const apply = element("button", "btn", `Use ${suggestion}`);
    apply.type = "button";
    apply.title = "Values look like signed data stored with a +32768 shift";
    apply.addEventListener("click", () => setValueOffset(image, suggestion));
    row.append(apply);
  }
  return row;
}

function setActiveImage(id) {
  const next = imageById(id);
  if (!next) return;
  const previous = activeImage();
  state.activeImageId = id;
  renderImages();
  syncWindowInputs();
  if (
    state.viewer.mode !== "grid" &&
    (!previous || previous.width !== next.width ||
      previous.height !== next.height)
  ) {
    fitView();
  }
  draw();
}

function stepImage(offset) {
  if (!state.images.length) return;
  const index = state.images.findIndex((image) =>
    image.id === state.activeImageId
  );
  const next = (index + offset + state.images.length) % state.images.length;
  setActiveImage(state.images[next].id);
}

function describeSelection(selection) {
  const round = (value) => Math.round(value * 10) / 10;
  if (selection.shape === "line") {
    const length = Math.hypot(
      selection.x1 - selection.x0,
      selection.y1 - selection.y0,
    );
    return `${round(length)} px`;
  }
  if (selection.shape === "polygon") return `${selection.points.length} points`;
  return `${round(selection.w)}×${round(selection.h)} @ ${round(selection.x)},${
    round(selection.y)
  }`;
}

function renderSelections() {
  const list = $("#selectionList");
  list.replaceChildren();
  if (!state.selections.length) {
    list.append(element("li", "empty-note", "No selections yet."));
  }
  for (const selection of state.selections) {
    const active = selection.id === state.activeSelectionId;
    const item = element(
      "li",
      `list-item selection-item${active ? " is-active" : ""}`,
    );
    const dot = element("button", "color-dot color-square");
    dot.type = "button";
    dot.style.background = selection.color;
    dot.title = `Select ${selection.name}`;
    dot.addEventListener("click", () => setActiveSelection(selection.id));
    const name = element("input", "inline-edit");
    name.value = selection.name;
    name.setAttribute("aria-label", "Selection name");
    name.addEventListener(
      "focus",
      () => setActiveSelection(selection.id, false),
    );
    name.addEventListener("change", () => {
      edits.record();
      selection.name = name.value.trim() || selection.name;
      renderPanelBindings();
      draw();
    });
    const info = element(
      "span",
      "item-info",
      `${SHAPE_NAMES[selection.shape]} ${describeSelection(selection)}`,
    );
    const remove = element("button", "icon-btn icon-btn-danger", "✕");
    remove.type = "button";
    remove.title = `Delete ${selection.name}`;
    remove.addEventListener("click", () => removeSelection(selection.id));
    item.append(dot, name, info, remove);
    if (active) {
      item.append(geometryEditor(selection, (geometry) => {
        edits.record();
        Object.assign(selection, geometry);
        selectionChanged(selection);
      }));
    }
    list.append(item);
  }
}

function setActiveSelection(id, redraw = true) {
  state.activeSelectionId = id;
  if (redraw) renderSelections();
  draw();
}

/* ---------- selections ---------- */

function roleAccepts(role, selection) {
  return role === "line"
    ? selection.shape === "line"
    : selection.shape !== "line";
}

function addSelection(shape, geometry) {
  edits.record();
  const count = state.selections.filter((item) => item.shape === shape).length +
    1;
  const selection = {
    id: nextId("selection", state.selections),
    name: `${SHAPE_NAMES[shape]} ${count}`,
    shape,
    ...geometry,
    color: SELECTION_COLORS[state.selections.length % SELECTION_COLORS.length],
  };
  state.selections.push(selection);
  state.activeSelectionId = selection.id;
  for (const panel of state.panels) {
    const roles = ANALYSIS_TYPES[panel.analysis.type].roles;
    for (const [role, kind] of Object.entries(roles)) {
      if (!roleAccepts(role, selection)) continue;
      const bindings = panel.analysis.selections;
      if (kind === "list" && !(bindings[role]?.length)) {
        bindings[role] = [selection.id];
        schedule(panel);
        break;
      }
      if (kind === "required" && !bindings[role]) {
        bindings[role] = selection.id;
        schedule(panel);
        break;
      }
    }
  }
  renderSelections();
  renderPanelBindings();
  draw();
  return selection;
}

function selectionChanged(selection) {
  renderSelections();
  for (const panel of state.panels) {
    if (
      Object.values(panel.analysis.selections).flat().includes(selection.id)
    ) {
      schedule(panel);
    }
  }
  draw();
}

function removeSelection(id) {
  edits.record();
  state.selections = state.selections.filter((item) => item.id !== id);
  if (state.activeSelectionId === id) state.activeSelectionId = null;
  for (const panel of state.panels) {
    const bindings = panel.analysis.selections;
    let changed = false;
    for (const [role, value] of Object.entries(bindings)) {
      if (Array.isArray(value) && value.includes(id)) {
        bindings[role] = value.filter((item) => item !== id);
        changed = true;
      } else if (value === id) {
        bindings[role] = null;
        changed = true;
      }
    }
    if (changed) schedule(panel);
  }
  renderSelections();
  renderPanelBindings();
  draw();
}

function translateSelection(selection, dx, dy) {
  if (selection.shape === "line") {
    selection.x0 += dx;
    selection.x1 += dx;
    selection.y0 += dy;
    selection.y1 += dy;
  } else if (selection.shape === "polygon") {
    selection.points = selection.points.map(([x, y]) => [x + dx, y + dy]);
  } else {
    selection.x += dx;
    selection.y += dy;
  }
}

function hitTest(selection, x, y, tolerance) {
  if (selection.shape === "line") {
    const dx = selection.x1 - selection.x0;
    const dy = selection.y1 - selection.y0;
    const lengthSq = dx * dx + dy * dy || 1;
    const t = Math.max(
      0,
      Math.min(
        1,
        ((x - selection.x0) * dx + (y - selection.y0) * dy) / lengthSq,
      ),
    );
    return Math.hypot(x - selection.x0 - t * dx, y - selection.y0 - t * dy) <=
      tolerance;
  }
  if (selection.shape === "rect") {
    return x >= selection.x && x <= selection.x + selection.w &&
      y >= selection.y && y <= selection.y + selection.h;
  }
  if (selection.shape === "ellipse") {
    const a = selection.w / 2;
    const b = selection.h / 2;
    return ((x - selection.x - a) / a) ** 2 +
        ((y - selection.y - b) / b) ** 2 <= 1;
  }
  let inside = false;
  const points = selection.points;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/* ---------- viewer ---------- */

const viewer = $("#viewer");
const viewerContext = viewer.getContext("2d");
let viewerSize = { width: 0, height: 0 };
let draft = null;
let polygonDraft = null;
let drag = null;
let spaceHeld = false;

const comparison = comparisonControls(state, activeImage, draw, setStatus);
function resizeViewer() {
  const rect = viewer.getBoundingClientRect();
  const ratio = globalThis.devicePixelRatio || 1;
  viewerSize = { width: rect.width, height: rect.height };
  viewer.width = Math.round(rect.width * ratio);
  viewer.height = Math.round(rect.height * ratio);
  draw();
}

const TILE_GAP = 4;

/**
 * Screen rectangles for the images on show. Single mode shows the active
 * image; grid mode shows every image side by side. All tiles share one
 * view transform, so the same region of each image is visible.
 */
function tiles() {
  if (state.viewer.mode !== "grid") {
    const image = activeImage();
    return image
      ? [{ image, x: 0, y: 0, w: viewerSize.width, h: viewerSize.height }]
      : [];
  }
  const images = state.images;
  if (!images.length) return [];
  const columns = viewerColumns();
  const rows = Math.ceil(images.length / columns);
  const w = (viewerSize.width - TILE_GAP * (columns - 1)) / columns;
  const h = (viewerSize.height - TILE_GAP * (rows - 1)) / rows;
  return images.map((image, index) => ({
    image,
    x: (index % columns) * (w + TILE_GAP),
    y: Math.floor(index / columns) * (h + TILE_GAP),
    w,
    h,
  }));
}

function viewerColumns() {
  return state.viewer.columns ||
    (state.images.length ? bestColumns(state.images.length) : 1);
}

function bestColumns(count) {
  const image = activeImage() ?? state.images[0];
  let best = 1;
  let bestScale = 0;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const w = (viewerSize.width - TILE_GAP * (columns - 1)) / columns;
    const h = (viewerSize.height - TILE_GAP * (rows - 1)) / rows;
    const scale = Math.min(w / image.width, h / image.height);
    if (scale > bestScale) {
      bestScale = scale;
      best = columns;
    }
  }
  return best;
}

function tileSize() {
  const [first] = tiles();
  return first
    ? { width: first.w, height: first.h }
    : { width: viewerSize.width, height: viewerSize.height };
}

function fitView() {
  const image = activeImage();
  if (!image || !viewerSize.width) return;
  const size = tileSize();
  const scale = Math.min(size.width / image.width, size.height / image.height) *
    0.96;
  state.view = {
    scale,
    x: (size.width - image.width * scale) / 2,
    y: (size.height - image.height * scale) / 2,
  };
  draw();
}

function zoomAt(factor, screenX, screenY) {
  const size = tileSize();
  screenX ??= size.width / 2;
  screenY ??= size.height / 2;
  const view = state.view;
  const scale = Math.max(0.05, Math.min(64, view.scale * factor));
  const imageX = (screenX - view.x) / view.scale;
  const imageY = (screenY - view.y) / view.scale;
  state.view = {
    scale,
    x: screenX - imageX * scale,
    y: screenY - imageY * scale,
  };
  draw();
}

let currentTile = { x: 0, y: 0 };

function toScreen(x, y) {
  return [
    currentTile.x + state.view.x + x * state.view.scale,
    currentTile.y + state.view.y + y * state.view.scale,
  ];
}

function tileAt(clientX, clientY) {
  const rect = viewer.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const all = tiles();
  return all.find((tile) =>
    x >= tile.x && x < tile.x + tile.w && y >= tile.y && y < tile.y + tile.h
  ) ?? all[0];
}

function toImage(
  event,
  tile = drag?.tile ?? tileAt(event.clientX, event.clientY),
) {
  const rect = viewer.getBoundingClientRect();
  const screenX = event.clientX - rect.left - (tile?.x ?? 0);
  const screenY = event.clientY - rect.top - (tile?.y ?? 0);
  return {
    x: (screenX - state.view.x) / state.view.scale,
    y: (screenY - state.view.y) / state.view.scale,
    screenX,
    screenY,
    tile,
  };
}

function traceShape(
  context,
  selection,
  map = toScreen,
  scale = state.view.scale,
) {
  context.beginPath();
  if (selection.shape === "line") {
    context.moveTo(...map(selection.x0, selection.y0));
    context.lineTo(...map(selection.x1, selection.y1));
  } else if (selection.shape === "rect") {
    const [x, y] = map(selection.x, selection.y);
    context.rect(x, y, selection.w * scale, selection.h * scale);
  } else if (selection.shape === "ellipse") {
    const [cx, cy] = map(
      selection.x + selection.w / 2,
      selection.y + selection.h / 2,
    );
    context.ellipse(
      cx,
      cy,
      Math.max(0.5, (selection.w / 2) * scale),
      Math.max(0.5, (selection.h / 2) * scale),
      0,
      0,
      Math.PI * 2,
    );
  } else {
    selection.points.forEach(([x, y], index) => {
      const point = map(x, y);
      if (index) context.lineTo(...point);
      else context.moveTo(...point);
    });
    if (!selection.open) context.closePath();
  }
}

const LENS_SIZE = 160;

/** Magnifies the same image point on every tile, so views stay comparable. */
function drawLens(context, image) {
  const point = state.lens.point;
  const [cx, cy] = toScreen(point.x, point.y);
  const source = LENS_SIZE / (state.view.scale * state.lens.factor);
  const x = cx - LENS_SIZE / 2;
  const y = cy - LENS_SIZE / 2;
  context.save();
  context.imageSmoothingEnabled = false;
  context.fillStyle = "#000";
  context.fillRect(x, y, LENS_SIZE, LENS_SIZE);
  context.drawImage(
    image.display,
    point.x - source / 2,
    point.y - source / 2,
    source,
    source,
    x,
    y,
    LENS_SIZE,
    LENS_SIZE,
  );
  context.lineWidth = 2;
  context.strokeStyle = image.color;
  context.strokeRect(x, y, LENS_SIZE, LENS_SIZE);
  context.restore();
}

function drawTile(context, tile, grid, options) {
  const { image } = tile;
  currentTile = tile;
  context.save();
  context.beginPath();
  context.rect(tile.x, tile.y, tile.w, tile.h);
  context.clip();
  context.imageSmoothingEnabled = state.view.scale < 1;
  context.drawImage(
    image.display,
    tile.x + state.view.x,
    tile.y + state.view.y,
    image.width * state.view.scale,
    image.height * state.view.scale,
  );
  if (!grid) comparison.paint(context, tile);
  const shapes = [...state.selections];
  if (draft) shapes.push(draft);
  if (polygonDraft) shapes.push({ ...polygonDraft, open: true });
  for (const selection of shapes) {
    const active = selection.id === state.activeSelectionId ||
      selection === draft;
    context.lineWidth = active ? 2.5 : 1.5;
    context.strokeStyle = "rgba(0,0,0,0.7)";
    traceShape(context, selection);
    context.lineWidth += 2;
    context.stroke();
    context.lineWidth -= 2;
    context.strokeStyle = selection.color ?? "#facc15";
    traceShape(context, selection);
    context.stroke();
    if (selection.name) {
      const bounds = selectionBounds(selection);
      const [x, y] = toScreen(bounds.left, bounds.top);
      context.font = "11px ui-sans-serif, system-ui";
      const width = context.measureText(selection.name).width + 8;
      context.fillStyle = "rgba(2,6,23,0.8)";
      context.fillRect(x, y - 16, width, 15);
      context.fillStyle = selection.color;
      context.fillText(selection.name, x + 4, y - 5);
    }
  }
  if (options.lens && state.lens.enabled && state.lens.point) {
    drawLens(
      context,
      comparison.visibleImage(
        image,
        toScreen(state.lens.point.x, state.lens.point.y)[0] / viewerSize.width,
      ),
    );
  }
  if (grid) {
    context.font = "12px ui-sans-serif, system-ui";
    const label = image.frameCount > 1
      ? `${imageLabel(image.id)} · ${image.frame + 1}/${image.frameCount}`
      : imageLabel(image.id);
    const width = context.measureText(label).width + 12;
    context.fillStyle = "rgba(2,6,23,0.8)";
    context.fillRect(tile.x + tile.w - width - 4, tile.y + 4, width, 18);
    context.fillStyle = image.color;
    context.fillText(label, tile.x + tile.w - width + 2, tile.y + 17);
  }
  context.restore();
  if (options.highlight && grid && image.id === state.activeImageId) {
    context.strokeStyle = "#38bdf8";
    context.lineWidth = 2;
    context.strokeRect(tile.x + 1, tile.y + 1, tile.w - 2, tile.h - 2);
  }
}

function draw() {
  paintViewer(viewerContext, globalThis.devicePixelRatio || 1, {
    lens: true,
    highlight: true,
  });
}

function paintViewer(context, ratio, options) {
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.fillStyle = state.viewer.mode === "grid" ? "#0f172a" : "#000";
  context.fillRect(0, 0, viewerSize.width, viewerSize.height);
  const grid = state.viewer.mode === "grid";
  for (const tile of tiles()) {
    if (grid) {
      context.fillStyle = "#000";
      context.fillRect(tile.x, tile.y, tile.w, tile.h);
    }
    drawTile(context, tile, grid, options);
  }
  currentTile = { x: 0, y: 0 };
}

async function exportViewer() {
  if (!state.images.length) throw new Error("Add images first.");
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewerSize.width * EXPORT_SCALE);
  canvas.height = Math.round(viewerSize.height * EXPORT_SCALE);
  paintViewer(canvas.getContext("2d"), EXPORT_SCALE, {
    lens: false,
    highlight: false,
  });
  await savePng(canvas, `viewer-${dateStamp()}.png`);
  setStatus("Viewer exported as a 300 DPI PNG.");
}

function setLens(enabled, factor = state.lens.factor) {
  state.lens = { ...state.lens, enabled, factor };
  $("#lensToggle").setAttribute("aria-pressed", String(enabled));
  $("#lensFactor").hidden = !enabled;
  $("#lensFactor").value = String(factor);
  draw();
}

function setViewerMode(mode, columns = state.viewer.columns) {
  state.viewer = { mode, columns };
  const grid = mode === "grid";
  $("#gridToggle").setAttribute("aria-pressed", String(grid));
  $("#gridColumns").hidden = !grid;
  $("#gridColumns").value = String(columns);
  comparison.sync();
  fitView();
  draw();
}

function setTool(tool) {
  state.tool = tool;
  polygonDraft = null;
  for (const button of document.querySelectorAll("[data-tool]")) {
    button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
  }
  viewer.style.cursor = tool === "pan"
    ? "grab"
    : tool === "select"
    ? "default"
    : "crosshair";
  draw();
}

function updateReadout(point) {
  const image = comparison.visibleImage(
    point.tile?.image ?? activeImage(),
    toScreen(point.x, point.y)[0] / viewerSize.width,
  );
  if (!image) return;
  const column = Math.floor(point.x);
  const row = Math.floor(point.y);
  if (column < 0 || row < 0 || column >= image.width || row >= image.height) {
    $("#readout").textContent = `${image.name} · outside the image`;
    return;
  }
  const value = image.data[row * image.width + column];
  const unit = image.unit ? ` ${image.unit}` : "";
  const spacing = image.pixelSpacing
    ? ` · ${(point.x * image.pixelSpacing.column).toFixed(1)}, ${
      (point.y * image.pixelSpacing.row).toFixed(1)
    } mm`
    : "";
  $("#readout").textContent =
    `${image.name} · column ${column}, row ${row}${spacing} · ${
      formatValue(value, 6)
    }${unit}`;
}

function finishPolygon() {
  if (polygonDraft && polygonDraft.points.length >= 3) {
    addSelection("polygon", {
      points: polygonDraft.points.map(([x, y]) => [
        Math.round(x * 100) / 100,
        Math.round(y * 100) / 100,
      ]),
    });
  }
  polygonDraft = null;
  draw();
}

viewer.addEventListener("pointerdown", (event) => {
  if (!activeImage()) return;
  viewer.focus({ preventScroll: true });
  viewer.setPointerCapture(event.pointerId);
  const point = toImage(event);
  if (point.tile && point.tile.image.id !== state.activeImageId) {
    state.activeImageId = point.tile.image.id;
    renderImages();
    syncWindowInputs();
  }
  if (state.tool === "pan" || spaceHeld || event.button === 1) {
    drag = {
      kind: "pan",
      tile: point.tile,
      startX: event.clientX,
      startY: event.clientY,
      view: { ...state.view },
    };
    viewer.style.cursor = "grabbing";
    return;
  }
  if (state.tool === "select") {
    const tolerance = 6 / state.view.scale;
    const hit = [...state.selections].reverse().find((selection) =>
      hitTest(selection, point.x, point.y, tolerance)
    );
    state.activeSelectionId = hit?.id ?? null;
    renderSelections();
    if (hit) {
      drag = {
        kind: "move",
        tile: point.tile,
        selection: hit,
        last: point,
        moved: false,
      };
    }
    draw();
    return;
  }
  if (state.tool === "polygon") {
    polygonDraft ??= { shape: "polygon", points: [], color: "#facc15" };
    const first = polygonDraft.points[0];
    if (
      first && polygonDraft.points.length >= 3 &&
      Math.hypot(first[0] - point.x, first[1] - point.y) * state.view.scale < 8
    ) {
      finishPolygon();
      return;
    }
    polygonDraft.points.push([point.x, point.y]);
    draw();
    return;
  }
  drag = { kind: "draw", tile: point.tile, start: point };
  draft = state.tool === "line"
    ? {
      shape: "line",
      x0: point.x,
      y0: point.y,
      x1: point.x,
      y1: point.y,
      color: "#facc15",
    }
    : {
      shape: state.tool,
      x: point.x,
      y: point.y,
      w: 0,
      h: 0,
      color: "#facc15",
    };
});

viewer.addEventListener("pointermove", (event) => {
  const point = toImage(event);
  updateReadout(point);
  if (state.lens.enabled) {
    state.lens.point = { x: point.x, y: point.y };
    if (!drag) draw();
  }
  if (!drag) return;
  if (drag.kind === "pan") {
    state.view.x = drag.view.x + event.clientX - drag.startX;
    state.view.y = drag.view.y + event.clientY - drag.startY;
  } else if (drag.kind === "move") {
    if (!drag.moved) edits.record();
    translateSelection(
      drag.selection,
      point.x - drag.last.x,
      point.y - drag.last.y,
    );
    drag.last = point;
    drag.moved = true;
    markSelectionStale(drag.selection.id);
  } else if (drag.kind === "draw") {
    if (draft.shape === "line") {
      draft.x1 = point.x;
      draft.y1 = point.y;
    } else {
      draft.x = Math.min(drag.start.x, point.x);
      draft.y = Math.min(drag.start.y, point.y);
      draft.w = Math.abs(point.x - drag.start.x);
      draft.h = Math.abs(point.y - drag.start.y);
    }
  }
  draw();
});

function snapArea(selection) {
  const x0 = Math.round(selection.x);
  const y0 = Math.round(selection.y);
  return {
    x: x0,
    y: y0,
    w: Math.round(selection.x + selection.w) - x0,
    h: Math.round(selection.y + selection.h) - y0,
  };
}

viewer.addEventListener("pointerup", () => {
  if (!drag) return;
  const finished = drag;
  drag = null;
  setTool(state.tool);
  if (finished.kind === "move" && finished.moved) {
    const selection = finished.selection;
    if (selection.shape === "rect" || selection.shape === "ellipse") {
      Object.assign(selection, snapArea(selection));
    }
    selectionChanged(selection);
  } else if (finished.kind === "draw") {
    const shape = draft;
    draft = null;
    if (shape.shape === "line") {
      const round = (value) => Math.round(value * 100) / 100;
      if (
        Math.hypot(shape.x1 - shape.x0, shape.y1 - shape.y0) *
            state.view.scale > 3
      ) {
        addSelection("line", {
          x0: round(shape.x0),
          y0: round(shape.y0),
          x1: round(shape.x1),
          y1: round(shape.y1),
          thickness: 1,
        });
      }
    } else {
      const snapped = snapArea(shape);
      if (snapped.w >= 1 && snapped.h >= 1) addSelection(shape.shape, snapped);
    }
    draw();
  }
});

viewer.addEventListener("dblclick", () => {
  if (state.tool === "polygon") finishPolygon();
});

viewer.addEventListener("wheel", (event) => {
  event.preventDefault();
  const point = toImage(event);
  zoomAt(Math.exp(-event.deltaY * 0.0015), point.screenX, point.screenY);
}, { passive: false });

viewer.addEventListener("pointerleave", () => {
  if (activeImage()) $("#readout").textContent = activeImage().name;
  if (state.lens.point) {
    state.lens.point = null;
    draw();
  }
});

function typingTarget(target) {
  return target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement || target?.isContentEditable;
}

document.addEventListener("keydown", (event) => {
  if (
    !typingTarget(event.target) && (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "z"
  ) {
    event.preventDefault();
    if (!drag) $(event.shiftKey ? "#redo" : "#undo").click();
    return;
  }
  if (
    typingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey
  ) return;
  const tools = {
    v: "select",
    h: "pan",
    r: "rect",
    e: "ellipse",
    p: "polygon",
    l: "line",
  };
  const key = event.key.toLowerCase();
  if (tools[key]) {
    setTool(tools[key]);
  } else if (event.key === " ") {
    spaceHeld = true;
    viewer.style.cursor = "grab";
    if (event.target === viewer) event.preventDefault();
  } else if (key === "g") {
    setViewerMode(state.viewer.mode === "grid" ? "single" : "grid");
  } else if (key === "z") {
    setLens(!state.lens.enabled);
  } else if (event.key === "[") stepImage(-1);
  else if (event.key === "]") stepImage(1);
  else if (event.key === "+" || event.key === "=") zoomAt(1.25);
  else if (event.key === "-") zoomAt(0.8);
  else if (event.key === "0") fitView();
  else if (event.key === "Escape") {
    polygonDraft = null;
    draft = null;
    drag = null;
    draw();
  } else if (event.key === "Enter" && polygonDraft) {
    finishPolygon();
  } else if (
    (event.key === "Delete" || event.key === "Backspace") &&
    state.activeSelectionId
  ) {
    event.preventDefault();
    removeSelection(state.activeSelectionId);
  } else if (
    event.key.startsWith("Arrow") && selectionById(state.activeSelectionId)
  ) {
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const delta = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }[event.key];
    const selection = selectionById(state.activeSelectionId);
    edits.record();
    translateSelection(selection, ...delta);
    selectionChanged(selection);
  }
});

document.addEventListener("keyup", (event) => {
  if (event.key === " ") {
    spaceHeld = false;
    setTool(state.tool);
  }
});

/* ---------- display window ---------- */

function syncWindowInputs() {
  const image = activeImage();
  const setting = state.window.linked || !image ? state.window : image.window;
  $("#windowPreset").value = setting.preset;
  if (!image) return;
  const preset = WINDOW_PRESETS[setting.preset];
  if (preset) {
    $("#windowLevel").value = preset.level;
    $("#windowWidth").value = preset.width;
  } else if (setting.preset === "custom") {
    $("#windowLevel").value = setting.level;
    $("#windowWidth").value = setting.width;
  } else {
    const range = autoWindowRange(image.data);
    const rounded = (value) => String(Number(value.toPrecision(6)));
    $("#windowLevel").value = rounded(
      image.meta.windowCenter ?? (range.min + range.max) / 2,
    );
    $("#windowWidth").value = rounded(
      image.meta.windowWidth ?? Math.max(1e-6, range.max - range.min),
    );
  }
}

function applyWindow(change) {
  const targets = state.window.linked
    ? state.images
    : [activeImage()].filter(Boolean);
  if (state.window.linked) Object.assign(state.window, change);
  else Object.assign(activeImage()?.window ?? {}, change);
  for (const image of targets) renderDisplay(image);
  syncWindowInputs();
  draw();
  refreshDisplayPanels();
}

$("#windowPreset").addEventListener(
  "change",
  (event) => applyWindow({ preset: event.target.value }),
);
for (const input of ["#windowLevel", "#windowWidth"]) {
  $(input).addEventListener("change", () =>
    applyWindow({
      preset: "custom",
      level: Number($("#windowLevel").value),
      width: Math.max(1e-6, Number($("#windowWidth").value)),
    }));
}
$("#windowLinked").addEventListener("change", (event) => {
  state.window.linked = event.target.checked;
  if (!state.window.linked) {
    for (const image of state.images) image.window = { ...state.window };
  }
  for (const image of state.images) renderDisplay(image);
  syncWindowInputs();
  draw();
});

/* ---------- panels ---------- */

/** Display-only panel settings. They shape plots and figures, never results. */
const DISPLAY_DEFAULTS = {
  quality: { inset: 2 },
  "local-quality": { overlay: false, markWorst: true },
  contrast: { inset: 2 },
  "masked-statistics": { percent: false, skipLowBins: 0 },
  statistics: { percent: false, skipLowBins: 0 },
  profile: { normalize: false, subtract: null },
  "roi-robustness": { anchor: 0 },
};

function defaultBindings(type) {
  const spec = ANALYSIS_TYPES[type];
  const areas = state.selections.filter((selection) =>
    selection.shape !== "line"
  );
  const lines = state.selections.filter((selection) =>
    selection.shape === "line"
  );
  const active = selectionById(state.activeSelectionId);
  const bindings = {};
  const used = new Set();
  for (const [role, kind] of Object.entries(spec.roles)) {
    const pool = role === "line" ? lines : areas;
    const preferred =
      active && roleAccepts(role, active) && !used.has(active.id)
        ? active
        : pool.find((selection) => !used.has(selection.id));
    if (kind === "list") bindings[role] = preferred ? [preferred.id] : [];
    else if (
      kind === "required" || (kind === "optional" && type !== "difference")
    ) {
      bindings[role] = kind === "optional" && !active
        ? null
        : preferred?.id ?? null;
    } else bindings[role] = null;
    if (preferred) used.add(preferred.id);
  }
  return bindings;
}

function addPanel(type, analysis = null, layout = {}) {
  const spec = ANALYSIS_TYPES[type];
  const reference = type === "masked-statistics"
    ? state.images.at(-1)?.id ?? null
    : spec.needsReference
    ? state.referenceId
    : null;
  const record = analysis ?? {
    id: nextId("analysis", state.panels.map((panel) => panel.analysis)),
    type,
    label: spec.label,
    images: state.images
      .filter((image) => !spec.needsReference || image.id !== reference)
      .map((image) => image.id)
      .slice(0, type === "roi-robustness" ? 2 : undefined),
    reference,
    selections: defaultBindings(type),
    parameters: defaultParameters(type),
  };
  const panel = {
    analysis: record,
    pinned: Boolean(layout.pinned),
    collapsed: Boolean(layout.collapsed),
    logScale: layout.logScale ?? type === "nps",
    display: { ...DISPLAY_DEFAULTS[type], ...layout.display },
    status: "stale",
    results: null,
    element: null,
  };
  buildPanel(panel);
  state.panels.push(panel);
  orderPanels();
  schedule(panel);
  return panel;
}

function orderPanels() {
  const container = $("#panels");
  const ordered = [
    ...state.panels.filter((panel) => panel.pinned),
    ...state.panels.filter((panel) => !panel.pinned),
  ];
  state.panels = ordered;
  container.replaceChildren(...ordered.map((panel) => panel.element));
}

function movePanel(panel, offset) {
  const index = state.panels.indexOf(panel);
  const target = index + offset;
  if (target < 0 || target >= state.panels.length) return;
  if (state.panels[target].pinned !== panel.pinned) return;
  state.panels.splice(index, 1);
  state.panels.splice(target, 0, panel);
  orderPanels();
  panel.element.querySelector(
    offset < 0 ? "[data-move='up']" : "[data-move='down']",
  )?.focus();
}

function closePanel(panel) {
  runner.cancel(panel.analysis.id);
  state.panels = state.panels.filter((item) => item !== panel);
  panel.element.remove();
}

function iconButton(label, title, handler) {
  const button = element("button", "tool", label);
  button.type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.addEventListener("click", handler);
  return button;
}

function buildPanel(panel) {
  const analysis = panel.analysis;
  const card = element("article", "analysis");
  const header = element("header", "analysis-header");
  const title = element("input", "analysis-title");
  title.value = analysis.label ?? ANALYSIS_TYPES[analysis.type].label;
  title.setAttribute("aria-label", "Panel title");
  title.addEventListener("change", () => {
    analysis.label = title.value;
  });
  const status = element("span", "status-pill");
  const pin = iconButton("📌", "Pin to top", () => {
    panel.pinned = !panel.pinned;
    pin.setAttribute("aria-pressed", String(panel.pinned));
    orderPanels();
  });
  pin.setAttribute("aria-pressed", String(panel.pinned));
  const collapse = iconButton(
    panel.collapsed ? "+" : "−",
    "Collapse or expand",
    () => {
      panel.collapsed = !panel.collapsed;
      body.hidden = panel.collapsed;
      collapse.textContent = panel.collapsed ? "+" : "−";
      collapse.setAttribute("aria-expanded", String(!panel.collapsed));
    },
  );
  collapse.setAttribute("aria-expanded", String(!panel.collapsed));
  const up = iconButton("↑", "Move up", () => movePanel(panel, -1));
  up.dataset.move = "up";
  const down = iconButton("↓", "Move down", () => movePanel(panel, 1));
  down.dataset.move = "down";
  const duplicate = iconButton("⧉", "Duplicate panel", () => {
    const copy = structuredClone(analysis);
    copy.id = nextId("analysis", state.panels.map((item) => item.analysis));
    copy.label = `${title.value} (copy)`;
    addPanel(copy.type, copy, {
      logScale: panel.logScale,
      display: structuredClone(panel.display),
    });
  });
  const close = iconButton("✕", "Close panel", () => closePanel(panel));
  header.append(title, status, pin, collapse, up, down, duplicate, close);

  const body = element("div", "analysis-body");
  body.hidden = panel.collapsed;
  const settings = element("details", "analysis-settings");
  settings.open = true;
  settings.append(element("summary", "", "Inputs and parameters"));
  const bindings = element("div", "bindings");
  const parameters = element("div", "parameters");
  settings.append(bindings, parameters);
  const message = element("p", "analysis-message");
  message.hidden = true;
  const results = element("div", "analysis-results");
  body.append(settings, message, results);
  card.append(header, body);
  panel.element = card;
  panel.parts = { status, bindings, parameters, message, results };
  buildParameters(panel);
  renderBindings(panel);
  renderStatus(panel);
}

function labelled(text, control) {
  const label = element("label", "inline-field");
  label.append(text, control);
  return label;
}

function selectControl(options, value, onChange) {
  const select = element("select", "input");
  for (const [optionValue, text] of options) {
    const option = element("option", "", text);
    option.value = optionValue;
    select.append(option);
  }
  select.value = value ?? "";
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

function numberControl(value, onChange, attributes = {}) {
  const input = element("input", "input input-num");
  input.type = "number";
  input.step = "any";
  Object.assign(input, attributes);
  input.value = value ?? "";
  input.addEventListener(
    "change",
    () => onChange(input.value === "" ? null : Number(input.value)),
  );
  return input;
}

function checkboxControl(text, checked, onChange) {
  const label = element("label", "inline-field");
  const input = element("input");
  input.type = "checkbox";
  input.checked = Boolean(checked);
  input.addEventListener("change", () => onChange(input.checked));
  label.append(input, text);
  return label;
}

function dataRangeControls(parameters, update) {
  const fixed = numberControl(
    parameters.dataRange.value,
    (value) => update({ dataRange: { ...parameters.dataRange, value } }),
    { min: "0" },
  );
  const fixedField = labelled("Fixed range", fixed);
  fixedField.hidden = parameters.dataRange.mode !== "fixed";
  return [
    labelled(
      "Data range",
      selectControl(
        [["reference", "From reference"], ["pair", "From image pair"], [
          "fixed",
          "Fixed",
        ]],
        parameters.dataRange.mode,
        (mode) => {
          fixedField.hidden = mode !== "fixed";
          update({ dataRange: { ...parameters.dataRange, mode } });
        },
      ),
    ),
    fixedField,
  ];
}

function buildParameters(panel) {
  const analysis = panel.analysis;
  const parameters = withDefaults(analysis.type, analysis.parameters);
  analysis.parameters = parameters;
  const container = panel.parts.parameters;
  const update = (change) => {
    Object.assign(parameters, change);
    schedule(panel);
  };
  const display = panel.display;
  const redisplay = (change) => {
    Object.assign(display, change);
    renderResults(panel);
  };
  const logScaleControl = () =>
    checkboxControl("Log scale", panel.logScale, (logScale) => {
      panel.logScale = logScale;
      renderResults(panel);
    });
  const insetControl = () =>
    labelled(
      "Figure inset",
      selectControl(
        [["0", "Off"], ...[2, 3, 4, 6, 8].map((f) => [String(f), `${f}×`])],
        String(display.inset),
        (inset) => redisplay({ inset: Number(inset) }),
      ),
    );
  const controls = [];
  switch (analysis.type) {
    case "quality":
    case "local-quality": {
      const fixed = numberControl(
        parameters.dataRange.value,
        (value) => update({ dataRange: { ...parameters.dataRange, value } }),
        { min: "0" },
      );
      const fixedField = labelled("Fixed range", fixed);
      fixedField.hidden = parameters.dataRange.mode !== "fixed";
      controls.push(
        labelled(
          "Data range",
          selectControl(
            [["reference", "From reference"], ["pair", "From image pair"], [
              "fixed",
              "Fixed",
            ]],
            parameters.dataRange.mode,
            (mode) => {
              fixedField.hidden = mode !== "fixed";
              update({ dataRange: { ...parameters.dataRange, mode } });
            },
          ),
        ),
        fixedField,
        labelled(
          "SSIM window",
          numberControl(parameters.winSize, (winSize) => update({ winSize }), {
            min: "3",
            step: "2",
          }),
        ),
      );
      if (analysis.type === "quality") {
        controls.push(insetControl());
      } else {
        controls.push(
          labelled(
            "Low SSIM threshold",
            numberControl(
              parameters.threshold,
              (threshold) => update({ threshold }),
              { min: "-1", max: "1", step: "0.05" },
            ),
          ),
          checkboxControl(
            "Overlay on image",
            display.overlay,
            (overlay) => redisplay({ overlay }),
          ),
          checkboxControl(
            "Mark lowest window",
            display.markWorst,
            (markWorst) => redisplay({ markWorst }),
          ),
        );
      }
      break;
    }
    case "roi-robustness": {
      const grid = (key, attributes = {}) =>
        numberControl(
          parameters.grid[key],
          (value) => update({ grid: { ...parameters.grid, [key]: value } }),
          attributes,
        );
      controls.push(
        labelled(
          "Metric",
          selectControl(
            [["ssim", "Mean SSIM"], ["psnr", "PSNR"], [
              "ssim-lower-tail",
              "Worst 5% local SSIM",
            ]],
            parameters.metric,
            (metric) => update({ metric }),
          ),
        ),
        ...dataRangeControls(parameters, update),
        labelled(
          "SSIM window",
          numberControl(parameters.winSize, (winSize) => update({ winSize }), {
            min: "3",
            step: "2",
          }),
        ),
        labelled(
          "Search radius px",
          numberControl(parameters.radius, (radius) => update({ radius }), {
            min: "0",
            max: "64",
            step: "1",
          }),
        ),
        labelled(
          "Tie tolerance",
          numberControl(
            parameters.tolerance,
            (tolerance) => update({ tolerance: tolerance ?? 0 }),
            { min: "0" },
          ),
        ),
        labelled(
          "Guard band",
          numberControl(
            parameters.guardBand,
            (guardBand) => update({ guardBand }),
            { min: "0", placeholder: "auto" },
          ),
        ),
      );
      if (!analysis.selections.roi) {
        controls.push(
          element("span", "binding-label", "Grid scan:"),
          labelled("Side px", grid("side", { min: "1", step: "1" })),
          labelled("Stride", grid("stride", { min: "1", step: "1" })),
          labelled("Max ROIs", grid("maxAnchors", { min: "1", step: "1" })),
          labelled(
            "Min in-range fraction",
            grid("minimumFraction", { min: "0", max: "1", step: "0.05" }),
          ),
          labelled("Reference above", grid("lower", { placeholder: "none" })),
          labelled("and below", grid("upper", { placeholder: "none" })),
        );
      }
      break;
    }
    case "contrast":
      controls.push(insetControl());
      break;
    case "masked-statistics":
    case "statistics": {
      const min = numberControl(
        parameters.range.min,
        (value) => update({ range: { ...parameters.range, min: value } }),
      );
      const max = numberControl(
        parameters.range.max,
        (value) => update({ range: { ...parameters.range, max: value } }),
      );
      min.placeholder = "min";
      max.placeholder = "max";
      min.hidden = max.hidden = parameters.range.mode !== "fixed";
      controls.push(
        labelled(
          "Bins",
          numberControl(parameters.bins, (bins) => update({ bins }), {
            min: "1",
            step: "1",
          }),
        ),
        labelled(
          "Range",
          selectControl(
            [["shared", "Shared by images"], ["fixed", "Fixed"]],
            parameters.range.mode,
            (mode) => {
              min.hidden = max.hidden = mode !== "fixed";
              update({ range: { ...parameters.range, mode } });
            },
          ),
        ),
        min,
        max,
        labelled(
          "Channel",
          selectControl(
            [
              ["value", "Value"],
              ["red", "Red"],
              ["green", "Green"],
              ["blue", "Blue"],
            ],
            parameters.channel,
            (channel) => update({ channel }),
          ),
        ),
        checkboxControl(
          "Percent",
          display.percent,
          (percent) => redisplay({ percent }),
        ),
        labelled(
          "Hide first bins",
          numberControl(
            display.skipLowBins,
            (skip) => redisplay({ skipLowBins: Math.max(0, skip ?? 0) }),
            { min: "0", step: "1" },
          ),
        ),
        logScaleControl(),
      );
      break;
    }
    case "profile":
      controls.push(
        labelled(
          "Thickness",
          numberControl(
            parameters.thickness,
            (thickness) => update({ thickness }),
            { min: "1", step: "1" },
          ),
        ),
        checkboxControl(
          "Min-max normalize",
          display.normalize,
          (normalize) => redisplay({ normalize }),
        ),
        labelled(
          "Subtract",
          selectControl(
            [
              ["", "Nothing"],
              ...state.images.map((image) => [image.id, image.name]),
            ],
            display.subtract,
            (subtract) => redisplay({ subtract: subtract || null }),
          ),
        ),
      );
      break;
    case "mtf":
      controls.push(
        labelled(
          "Edge",
          selectControl(
            [["x", "Vertical"], ["y", "Horizontal"], [
              "radial",
              "Circular insert (TTF)",
            ]],
            parameters.axis,
            (axis) => update({ axis }),
          ),
        ),
        labelled(
          "Frequency",
          selectControl(
            [["mm", "Cycles/mm"], ["pixel", "Cycles/pixel"]],
            parameters.frequencyUnit,
            (frequencyUnit) => update({ frequencyUnit }),
          ),
        ),
      );
      break;
    case "nps": {
      const draftSpacing = { ...parameters.pixelSpacing };
      const spacing = (axis) =>
        numberControl(parameters.pixelSpacing?.[axis], (value) => {
          const next = Object.assign(draftSpacing, { [axis]: value });
          update({
            pixelSpacing: next.row > 0 && next.column > 0 ? { ...next } : null,
          });
        }, { min: "0", placeholder: axis });
      controls.push(
        labelled(
          "Frequency",
          selectControl(
            [["mm", "Cycles/mm"], ["pixel", "Cycles/pixel"]],
            parameters.frequencyUnit,
            (frequencyUnit) => {
              update({ frequencyUnit });
              buildParameters(panel);
            },
          ),
        ),
        labelled(
          "Patch",
          selectControl(
            [8, 16, 32, 64, 128, 256].map((
              size,
            ) => [String(size), `${size} px`]),
            String(parameters.size),
            (size) => update({ size: Number(size) }),
          ),
        ),
        labelled(
          "Detrend",
          selectControl(
            [["mean", "Mean"], ["plane", "Plane"]],
            parameters.detrend,
            (detrend) => update({ detrend }),
          ),
        ),
        checkboxControl("Hann", parameters.hann, (hann) => update({ hann })),
        checkboxControl(
          "Pool images",
          parameters.pool,
          (pool) => update({ pool }),
        ),
        ...(parameters.frequencyUnit === "pixel" ? [] : [
          labelled("Spacing override mm", spacing("row")),
          spacing("column"),
        ]),
        logScaleControl(),
      );
      break;
    }
    case "difference": {
      const colormap = labelled(
        "Colormap",
        selectControl(
          [["magma", "Magma"], ["viridis", "Viridis"], ["inferno", "Inferno"], [
            "hot",
            "Hot",
          ], ["grayscale", "Grayscale"]],
          parameters.colormap,
          (value) => {
            parameters.colormap = value;
            renderResults(panel);
          },
        ),
      );
      colormap.hidden = parameters.mode === "signed";
      controls.push(
        labelled(
          "Map",
          selectControl(
            [["absolute", "Absolute"], ["squared", "Squared"], [
              "signed",
              "Signed",
            ]],
            parameters.mode,
            (mode) => {
              parameters.mode = mode;
              colormap.hidden = mode === "signed";
              renderResults(panel);
            },
          ),
        ),
        colormap,
        labelled(
          "Gain",
          numberControl(parameters.gain, (gain) => {
            parameters.gain = gain > 0 ? gain : 1;
            renderResults(panel);
          }, { min: "0.1" }),
        ),
      );
      break;
    }
    case "zoom":
      controls.push(
        labelled(
          "Magnification",
          selectControl(
            [1, 2, 3, 4, 6, 8, 12, 16].map((f) => [String(f), `${f}×`]),
            String(parameters.factor),
            (factor) => {
              parameters.factor = Number(factor);
              renderResults(panel);
            },
          ),
        ),
      );
      break;
  }
  container.replaceChildren(...controls);
  container.hidden = !controls.length;
}

function renderBindings(panel) {
  const analysis = panel.analysis;
  const spec = ANALYSIS_TYPES[analysis.type];
  const container = panel.parts.bindings;
  const rows = [];

  if (analysis.type === "roi-robustness") {
    const choices = [
      ["", "Choose…"],
      ...state.images.map((image) => [image.id, image.name]),
    ];
    for (const [index, text] of [[0, "Method A"], [1, "Method B"]]) {
      rows.push(
        labelled(
          text,
          selectControl(choices, analysis.images[index], (value) => {
            const next = [...analysis.images];
            next[index] = value || null;
            analysis.images = next.filter(Boolean);
            schedule(panel);
          }),
        ),
      );
    }
  }
  const imageRow = element("div", "binding-row");
  imageRow.hidden = analysis.type === "roi-robustness";
  imageRow.append(element("span", "binding-label", "Images"));
  for (const image of state.images) {
    const box = checkboxControl(
      image.name,
      analysis.images.includes(image.id),
      (checked) => {
        analysis.images = state.images
          .map((item) => item.id)
          .filter((id) =>
            id === image.id ? checked : analysis.images.includes(id)
          );
        schedule(panel);
      },
    );
    box.style.color = image.color;
    imageRow.append(box);
  }
  if (!state.images.length) {
    imageRow.append(element("span", "binding-label", "none loaded"));
  }
  rows.push(imageRow);

  if (spec.needsReference) {
    rows.push(
      labelled(
        analysis.type === "masked-statistics" ? "Mask (nonzero)" : "Reference",
        selectControl(
          [
            ["", "Choose…"],
            ...state.images.map((image) => [image.id, image.name]),
          ],
          analysis.reference,
          (value) => {
            if (analysis.type === "masked-statistics") {
              analysis.images = state.images.filter((image) =>
                image.id !== value &&
                (analysis.images.includes(image.id) ||
                  image.id === analysis.reference)
              ).map((i) => i.id);
            }
            analysis.reference = value || null;
            if (analysis.type === "masked-statistics") renderBindings(panel);
            schedule(panel);
          },
        ),
      ),
    );
  }

  for (const [role, kind] of Object.entries(spec.roles)) {
    const pool = state.selections.filter((selection) =>
      roleAccepts(role, selection)
    );
    if (kind === "list") {
      const row = element("div", "binding-row");
      row.append(element("span", "binding-label", "ROIs"));
      const chosen = analysis.selections[role] ?? [];
      for (const selection of pool) {
        const box = checkboxControl(
          selection.name,
          chosen.includes(selection.id),
          (checked) => {
            const current = analysis.selections[role] ?? [];
            analysis.selections[role] = checked
              ? [...current, selection.id]
              : current.filter((id) => id !== selection.id);
            schedule(panel);
          },
        );
        box.style.color = selection.color;
        row.append(box);
      }
      if (!pool.length) {
        row.append(element("span", "binding-label", "draw an area selection"));
      }
      rows.push(row);
      continue;
    }
    const blank = kind !== "optional"
      ? "Choose…"
      : analysis.type === "roi-robustness"
      ? "Grid scan (no ROI)"
      : "Whole image";
    const options = [
      ["", blank],
      ...pool.map((selection) => [selection.id, selection.name]),
    ];
    rows.push(
      labelled(
        role[0].toUpperCase() + role.slice(1),
        selectControl(options, analysis.selections[role], (value) => {
          analysis.selections[role] = value || null;
          if (analysis.type === "roi-robustness") buildParameters(panel);
          schedule(panel);
        }),
      ),
    );
  }
  container.replaceChildren(...rows);
}

function renderPanelBindings() {
  for (const panel of state.panels) {
    renderBindings(panel);
    if (panel.analysis.type === "profile") buildParameters(panel);
  }
}

const STATUS_LABELS = {
  stale: "stale",
  pending: "computing…",
  ok: "current",
  invalid: "invalid",
};

function renderStatus(panel) {
  panel.parts.status.dataset.status = panel.status;
  panel.parts.status.textContent = STATUS_LABELS[panel.status];
  const invalid = panel.status === "invalid" ||
    (panel.status !== "pending" && panel.results?.status === "invalid");
  panel.parts.message.hidden = !invalid;
  panel.parts.message.textContent = invalid ? panel.results?.message ?? "" : "";
  panel.element.classList.toggle(
    "is-busy",
    panel.status === "stale" || panel.status === "pending",
  );
}

function markSelectionStale(selectionId) {
  for (const panel of state.panels) {
    if (Object.values(panel.analysis.selections).flat().includes(selectionId)) {
      panel.status = "stale";
      renderStatus(panel);
      if (panel.analysis.type === "zoom") renderResults(panel);
    }
  }
}

function selectionsFor(analysis) {
  const ids = new Set(
    Object.values(analysis.selections).flat().filter(Boolean),
  );
  return state.selections
    .filter((selection) => ids.has(selection.id))
    .map(({ color: _color, ...selection }) => selection);
}

function schedule(panel) {
  panel.status = "pending";
  renderStatus(panel);
  const request = runner.run(
    panel.analysis.id,
    panel.analysis,
    selectionsFor(panel.analysis),
  );
  panel.request = request;
  panel.done = request.then((results) => {
    if (
      !results || panel.request !== request || !state.panels.includes(panel)
    ) return;
    const { maps, ...summary } = results;
    panel.maps = maps;
    panel.results = summary;
    panel.status = results.status === "ok" ? "ok" : "invalid";
    renderStatus(panel);
    renderResults(panel);
  });
  return panel.done;
}

function computeAll() {
  return Promise.all(state.panels.map((panel) => schedule(panel)));
}

/* ---------- results ---------- */

function imageName(id) {
  return imageById(id)?.name ?? id;
}

function imageLabel(id) {
  return imageName(id).replace(
    /\.(?:avif|bmp|dcm|dicom|gif|jpe?g|png|svg|tiff?|webp)$/i,
    "",
  );
}

function table(columns, rows) {
  const node = element("table", "data-table data-table-compact");
  const head = element("tr");
  for (const column of columns) head.append(element("th", "", column));
  node.append(element("thead"));
  node.tHead.append(head);
  const body = element("tbody");
  for (const row of rows) {
    const tr = element("tr");
    row.forEach((cell, index) => {
      const td = element("td", "", index === 0 ? cell : formatValue(cell));
      if (index === 0 && row.color) td.style.color = row.color;
      tr.append(td);
    });
    body.append(tr);
  }
  node.append(body);
  const wrap = element("div", "table-wrap");
  wrap.append(node);
  return { wrap, columns, rows };
}

function csvButton(panel, columns, rows, label = "Download CSV", note = "") {
  const button = element("button", "tool", label);
  button.type = "button";
  button.addEventListener("click", () => {
    const escape = (value) => {
      const text = String(value ?? "");
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [columns, ...rows].map((row) => row.map(escape).join(","));
    saveFile(
      `# viz-toolbox ${sourceVersion()} · ${
        panel.analysis.label ?? panel.analysis.type
      }${note ? ` · ${note}` : ""}\n${lines.join("\n")}\n`,
      "text/csv",
      `${panel.analysis.type}-${dateStamp()}.csv`,
    );
  });
  return button;
}

function perImageRows(results, fields) {
  return Object.entries(results.perImage ?? {}).map(([id, values]) => {
    const row = values.error
      ? [imageName(id), values.error, ...fields.slice(1).map(() => null)]
      : [imageName(id), ...fields.map((field) => values[field] ?? null)];
    row.color = imageById(id)?.color;
    return row;
  });
}

const LIGHT_PLOT = {
  background: LIGHT_FIGURE.background,
  text: LIGHT_FIGURE.muted,
  grid: LIGHT_FIGURE.grid,
  foreground: LIGHT_FIGURE.text,
};

function plotCanvas(plot) {
  const canvas = element("canvas", "chart");
  requestAnimationFrame(() => drawLinePlot(canvas, plot));
  canvas.redraw = () => drawLinePlot(canvas, plot);
  return canvas;
}

function plotFigure(plot) {
  const canvas = document.createElement("canvas");
  drawLinePlot(canvas, plot, {
    width: 640,
    height: 400,
    scale: EXPORT_SCALE,
    theme: LIGHT_PLOT,
    legend: true,
  });
  return canvas;
}

function fileSlug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") ||
    "figure";
}

function pngButton(panel, buildFigure) {
  const button = element("button", "tool", "Download PNG");
  button.type = "button";
  button.addEventListener("click", () =>
    guarded(async () => {
      const figure = buildFigure();
      if (!figure) throw new Error("Nothing to export yet.");
      await savePng(
        figure,
        `${
          fileSlug(panel.analysis.label ?? panel.analysis.type)
        }-${dateStamp()}.png`,
      );
    }));
  return button;
}

function exportRow(...buttons) {
  const row = element("div", "export-row");
  row.append(...buttons);
  return row;
}

function histogramPlot(panel, results) {
  const { percent, skipLowBins } = panel.display;
  return {
    xLabel: "Value",
    yLabel: percent ? "Percent of ROI pixels" : "Count",
    logY: panel.logScale,
    series: Object.entries(results.perImage).map(([id, values]) => {
      const n = decodeNumber(values.n);
      const centres = values.edges.slice(0, -1).map((edge, index) =>
        (decodeNumber(edge) + decodeNumber(values.edges[index + 1])) / 2
      );
      const counts = values.counts.map((count) =>
        percent ? (n ? (decodeNumber(count) / n) * 100 : NaN) : count
      );
      return {
        label: imageLabel(id),
        color: imageById(id)?.color ?? "#fff",
        x: centres.slice(skipLowBins),
        y: counts.slice(skipLowBins),
      };
    }),
  };
}

/**
 * Profile curves as displayed: optionally min-max normalized per image, then
 * optionally minus the curve of one image, which is then left out.
 */
function profileCurves(panel, results) {
  const { normalize, subtract } = panel.display;
  const curves = new Map(
    Object.entries(results.perImage).map(([id, values]) => [
      id,
      values.values.map(decodeNumber),
    ]),
  );
  if (normalize) {
    for (const [id, curve] of curves) {
      const finite = curve.filter(Number.isFinite);
      const low = Math.min(...finite);
      const span = Math.max(...finite) - low;
      curves.set(
        id,
        curve.map((value) => span > 0 ? (value - low) / span : 0),
      );
    }
  }
  const base = subtract ? curves.get(subtract) : null;
  if (base) {
    curves.delete(subtract);
    for (const [id, curve] of curves) {
      curves.set(id, curve.map((value, index) => value - base[index]));
    }
  }
  const notes = [];
  if (normalize) notes.push("min-max normalized");
  if (base) notes.push(`minus ${imageLabel(subtract)}`);
  return { curves, note: notes.join(", "), missingBase: subtract && !base };
}

function volumeButton(panel, sources) {
  const button = element("button", "tool", "All slices CSV");
  let running = false;
  button.onclick = () =>
    guarded(async () => {
      if (running) {
        running = false;
        return;
      }
      running = true;
      try {
        const rows = await measureSlices(
          root.dataset.worker,
          sources.map((image) => ({ ...image })),
          structuredClone(panel.analysis),
          structuredClone(selectionsFor(panel.analysis)),
          (frame, count) => {
            button.textContent = "Cancel · " + (frame + 1) + "/" + count;
            return running && button.isConnected;
          },
        );
        if (rows && running && button.isConnected) {
          csvButton(
            panel,
            ["frame", "image_id", "metric", "value"],
            rows,
            "",
            "All slices, zero-based",
          ).click();
        }
      } finally {
        running = false;
        button.textContent = "All slices CSV";
      }
    });
  return button;
}

function renderResults(panel) {
  const container = panel.parts.results;
  const results = panel.results;
  const type = panel.analysis.type;
  if (type === "zoom") return renderZoom(panel);
  if (!results || results.status !== "ok") {
    container.replaceChildren();
    return;
  }
  if (type === "roi-robustness") return renderRobustness(panel);
  const before = [];
  const after = [];
  const exports = [];
  let columns;
  let rows;
  if (type === "quality") {
    columns = ["Image", "PSNR dB", "SSIM", "ROI PSNR", "ROI SSIM", "Range"];
    rows = perImageRows(results, [
      "psnr",
      "ssim",
      "roiPsnr",
      "roiSsim",
      "dataRange",
    ]);
    exports.push(pngButton(panel, () => selectionFigure(panel)));
  } else if (type === "local-quality") {
    columns = [
      "Image",
      "Mean SSIM",
      "5th percentile",
      "Worst 5% mean",
      "SD",
      "Minimum",
      `SSIM < ${panel.analysis.parameters.threshold} (%)`,
      "Windows",
      "Worst x",
      "Worst y",
      "Range",
    ];
    rows = perImageRows(results, [
      "mean",
      "p05",
      "lowerTailMean",
      "std",
      "min",
      "belowThresholdPercent",
      "n",
      "worstX",
      "worstY",
      "dataRange",
    ]);
    before.push(localQualityView(panel));
    exports.push(
      pngButton(panel, () => localQualityFigure(panel)),
      localMapCsvButton(panel),
    );
  } else if (type === "contrast") {
    columns = [
      "Image",
      "CNR",
      "SNR",
      "CV %",
      "NSD %",
      "μ signal",
      "μ bg",
      "σ bg",
    ];
    rows = perImageRows(results, [
      "cnr",
      "snr",
      "cv",
      "nsd",
      "muS",
      "muB",
      "sigB",
    ]);
    exports.push(pngButton(panel, () => selectionFigure(panel)));
  } else if (type === "statistics" || type === "masked-statistics") {
    columns = ["Image", "n", "Mean", "SD", "Min", "Max", "NaN"];
    rows = perImageRows(results, [
      "n",
      "mean",
      "std",
      "min",
      "max",
      "excluded",
    ]);
    const plot = histogramPlot(panel, results);
    before.push(plotCanvas(plot));
    exports.push(pngButton(panel, () => plotFigure(plot)));
  } else if (type === "profile") {
    const physical = Array.isArray(results.axis.distanceMm);
    const x = physical ? results.axis.distanceMm : results.axis.distancePx;
    columns = ["Image", "Min", "Max", "Mean"];
    rows = Object.entries(results.perImage).map(([id, values]) => {
      const finite = values.values.map(decodeNumber).filter(Number.isFinite);
      const row = [
        imageName(id),
        finite.length ? Math.min(...finite) : null,
        finite.length ? Math.max(...finite) : null,
        finite.length
          ? finite.reduce((a, b) => a + b, 0) / finite.length
          : null,
      ];
      row.color = imageById(id)?.color;
      return row;
    });
    const { curves, note, missingBase } = profileCurves(panel, results);
    const unit = imageById(panel.analysis.images[0])?.unit ?? "Value";
    const plot = {
      xLabel: physical ? "Distance (mm)" : "Distance (px)",
      yLabel: note
        ? `${panel.display.normalize ? "Normalized" : unit} (${note})`
        : unit,
      series: [...curves].map(([id, y]) => ({
        label: imageLabel(id),
        color: imageById(id)?.color ?? "#fff",
        x,
        y,
      })),
    };
    before.push(plotCanvas(plot));
    if (missingBase) {
      before.push(
        element(
          "p",
          "analysis-note",
          `Tick ${
            imageName(panel.display.subtract)
          } under Images to subtract it.`,
        ),
      );
    }
    const profileRows = x.map((distance, index) => [
      distance,
      ...[...curves.values()].map((curve) => curve[index]),
    ]);
    exports.push(
      csvButton(
        panel,
        [
          physical ? "distance_mm" : "distance_px",
          ...[...curves.keys()].map(imageName),
        ],
        profileRows,
        "Profile CSV",
        note,
      ),
      pngButton(panel, () => plotFigure(plot)),
    );
  } else if (type === "nps") {
    const pixelFrequency = panel.analysis.parameters.frequencyUnit === "pixel";
    const frequencyUnit = pixelFrequency ? "px⁻¹" : "mm⁻¹";
    columns = [
      "Image",
      "Patches",
      "Noise SD",
      "∫NPS",
      `Peak ${frequencyUnit}`,
      `Mean ${frequencyUnit}`,
    ];
    const fields = [
      "roiCount",
      "noiseMagnitude",
      "integratedVariance",
      "peakFrequency",
      "averageFrequency",
    ];
    rows = perImageRows(results, fields);
    if (results.pooled) {
      rows.push(["Pooled", ...fields.map((field) => results.pooled[field])]);
    }
    const series = Object.entries(results.perImage)
      .filter(([, values]) => !values.error)
      .map(([id, values]) => ({
        label: imageLabel(id),
        color: imageById(id)?.color ?? "#fff",
        x: values.frequency.slice(1),
        y: values.nps.slice(1),
      }));
    if (results.pooled) {
      series.push({
        label: "Pooled",
        color: "foreground",
        x: results.pooled.frequency.slice(1),
        y: results.pooled.nps.slice(1),
      });
    }
    const unit = imageById(panel.analysis.images[0])?.unit;
    const areaUnit = pixelFrequency ? "px²" : "mm²";
    const plot = {
      xLabel: `Spatial frequency (${pixelFrequency ? "cycles/pixel" : "mm⁻¹"})`,
      yLabel: `NPS (${unit ?? "value"}² ${areaUnit})`,
      logY: panel.logScale,
      series,
    };
    before.push(plotCanvas(plot));
    exports.push(pngButton(panel, () => plotFigure(plot)));
  } else if (type === "mtf") {
    const unit = panel.analysis.parameters.frequencyUnit === "mm"
      ? "cycles/mm"
      : "cycles/pixel";
    columns = ["Image", "Contrast", "f50 (" + unit + ")", "f10 (" + unit + ")"];
    rows = perImageRows(results, ["contrast", "f50", "f10"]);
    const series = Object.entries(results.perImage).map(([id, v]) => ({
      label: imageLabel(id),
      x: v.frequency,
      y: v.mtf,
      color: imageById(id)?.color,
    }));
    const yLabel = panel.analysis.parameters.axis === "radial" ? "TTF" : "MTF";
    const plot = { xLabel: unit, yLabel, series };
    before.push(plotCanvas(plot));
    exports.push(
      pngButton(panel, () => plotFigure(plot)),
      csvButton(
        panel,
        ["Image", unit, yLabel],
        series.flatMap((line) =>
          line.x.map((x, i) => [line.label, x, line.y[i]])
        ),
        "Curve CSV",
      ),
    );
  } else if (type === "difference") {
    columns = ["Image", "MAE", "RMSE", "Max", "Mean signed", "n"];
    rows = perImageRows(results, ["mae", "rmse", "maxErr", "meanSigned", "n"]);
    after.push(differenceView(panel));
    exports.push(pngButton(panel, () => differenceFigure(panel)));
  }
  const sources = [
    ...new Set(
      [...panel.analysis.images, panel.analysis.reference].filter(Boolean),
    ),
  ].map(imageById);
  if (
    type !== "profile" && sources.length &&
    sources.every((image) => image?.loadFrame)
  ) exports.push(volumeButton(panel, sources));
  const tableView = table(columns, rows);
  container.replaceChildren(
    ...before,
    tableView.wrap,
    ...after,
    exportRow(csvButton(panel, columns, rows), ...exports),
  );
}

/* Figures that show the images with the analysis selections drawn on them. */

function traceInImage(context, selection) {
  const identity = (x, y) => [x, y];
  traceShape(context, selection, identity, 1);
}

function insetRegion(selection, image) {
  const bounds = selectionBounds(selection);
  const x = Math.max(0, Math.floor(bounds.left));
  const y = Math.max(0, Math.floor(bounds.top));
  return {
    x,
    y,
    w: Math.max(1, Math.min(image.width, Math.ceil(bounds.right)) - x),
    h: Math.max(1, Math.min(image.height, Math.ceil(bounds.bottom)) - y),
  };
}

function annotatedImage(image, selections, focus, factor) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  context.drawImage(image.display, 0, 0);
  const line = Math.max(1, Math.round(image.width / 300));
  for (const selection of selections) {
    context.lineWidth = line;
    context.strokeStyle = selection.color;
    traceInImage(context, selection);
    context.stroke();
  }
  if (!focus || !factor) return canvas;
  const region = insetRegion(focus, image);
  const margin = Math.round(image.width * 0.02);
  const fit = Math.min(
    factor,
    (image.width * 0.45) / region.w,
    (image.height * 0.45) / region.h,
  );
  const w = Math.round(region.w * fit);
  const h = Math.round(region.h * fit);
  const x = image.width - w - margin;
  const y = image.height - h - margin;
  context.imageSmoothingEnabled = false;
  context.drawImage(
    image.display,
    region.x,
    region.y,
    region.w,
    region.h,
    x,
    y,
    w,
    h,
  );
  context.lineWidth = line * 2;
  context.strokeStyle = focus.color;
  context.strokeRect(x, y, w, h);
  return canvas;
}

function metricNote(type, values) {
  if (!values) return "";
  if (values.error) return values.error;
  if (type === "quality") {
    const psnr = values.roiPsnr ?? values.psnr;
    const ssim = values.roiSsim ?? values.ssim;
    return `PSNR ${formatValue(psnr)} dB · SSIM ${formatValue(ssim)}`;
  }
  return `CNR ${formatValue(values.cnr)} · SNR ${formatValue(values.snr)}`;
}

function selectionFigure(panel) {
  const analysis = panel.analysis;
  const bound = new Set(
    Object.values(analysis.selections).flat().filter(Boolean),
  );
  const selections = state.selections.filter((selection) =>
    bound.has(selection.id) && selection.shape !== "line"
  );
  const focus = selections[0];
  const ids = [
    ...(ANALYSIS_TYPES[analysis.type].needsReference && analysis.reference
      ? [analysis.reference]
      : []),
    ...analysis.images,
  ];
  const tiles = ids.map(imageById).filter(Boolean).map((image) => ({
    canvas: annotatedImage(image, selections, focus, panel.display.inset),
    caption: image.id === analysis.reference
      ? `${imageLabel(image.id)} (reference)`
      : imageLabel(image.id),
    note: image.id === analysis.reference
      ? ""
      : metricNote(analysis.type, panel.results?.perImage?.[image.id]),
  }));
  return tiles.length ? figureGrid(tiles, { columns: viewerColumns() }) : null;
}

/* Difference maps */

function differenceScale(panel) {
  const reference = imageById(panel.analysis.reference);
  const { mode, gain, colormap } = panel.analysis.parameters;
  const range = decodedRange({ data: reference.data });
  const span = Math.max(1e-12, range.max - range.min);
  const lut = mode === "signed"
    ? COLORMAPS.diverging
    : COLORMAPS[colormap] ?? COLORMAPS.magma;
  const index = mode === "signed"
    ? (delta) => 127.5 + (delta / span) * 127.5 * gain
    : mode === "squared"
    ? (delta) => (delta / span) ** 2 * 255 * gain
    : (delta) => (Math.abs(delta) / span) * 255 * gain;
  const top = mode === "squared" ? span ** 2 / gain : span / gain;
  const label = mode === "signed"
    ? "image - reference"
    : mode === "squared"
    ? "(image - reference)²"
    : "|image - reference|";
  return {
    reference,
    lut,
    index,
    min: mode === "signed" ? -top : 0,
    max: top,
    label,
  };
}

function differenceCanvases(panel) {
  if (!imageById(panel.analysis.reference)) return null;
  const scale = differenceScale(panel);
  const { reference, lut } = scale;
  const maps = [];
  for (const id of panel.analysis.images) {
    const image = imageById(id);
    if (
      !image || image.width !== reference.width ||
      image.height !== reference.height
    ) continue;
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    const pixels = context.createImageData(image.width, image.height);
    for (let i = 0; i < image.data.length; i++) {
      const delta = image.data[i] - reference.data[i];
      const index = Number.isFinite(delta)
        ? Math.max(0, Math.min(255, Math.round(scale.index(delta))))
        : 0;
      pixels.data[i * 4] = lut[index * 3];
      pixels.data[i * 4 + 1] = lut[index * 3 + 1];
      pixels.data[i * 4 + 2] = lut[index * 3 + 2];
      pixels.data[i * 4 + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    maps.push({ image, canvas });
  }
  return { scale, maps };
}

function drawColorbar(context, width, scale, textColor) {
  const barHeight = 10;
  for (let i = 0; i < 256; i++) {
    context.fillStyle = `rgb(${scale.lut[i * 3]},${scale.lut[i * 3 + 1]},${
      scale.lut[i * 3 + 2]
    })`;
    context.fillRect((i / 256) * width, 0, width / 256 + 0.5, barHeight);
  }
  context.fillStyle = textColor;
  context.font = "11px ui-monospace, monospace";
  context.textBaseline = "top";
  context.textAlign = "left";
  context.fillText(formatValue(scale.min, 3), 0, barHeight + 3);
  context.textAlign = "right";
  context.fillText(formatValue(scale.max, 3), width, barHeight + 3);
  context.textAlign = "center";
  context.fillText(scale.label, width / 2, barHeight + 3);
  context.textAlign = "left";
}

function colorbarElement(scale) {
  const canvas = element("canvas", "colorbar");
  const draw = () => {
    const ratio = globalThis.devicePixelRatio || 1;
    const width = canvas.clientWidth || 240;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(28 * ratio);
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawColorbar(context, width, scale, "#94a3b8");
  };
  requestAnimationFrame(draw);
  canvas.redraw = draw;
  return canvas;
}

function captionedThumb(canvas, image, pixelated) {
  canvas.className = pixelated ? "thumb thumb-pixelated" : "thumb";
  const figure = element("figure", "thumb-figure");
  const caption = element("figcaption", "thumb-caption", imageLabel(image.id));
  caption.style.color = image.color;
  figure.append(canvas, caption);
  return figure;
}

function differenceView(panel) {
  const view = element("div", "difference-view");
  const built = differenceCanvases(panel);
  if (!built) return view;
  const grid = element("div", "thumb-grid");
  for (const { image, canvas } of built.maps) {
    grid.append(captionedThumb(canvas, image, true));
  }
  view.append(grid, colorbarElement(built.scale));
  return view;
}

function differenceFigure(panel) {
  const built = differenceCanvases(panel);
  if (!built?.maps.length) return null;
  const perImage = panel.results?.perImage ?? {};
  return figureGrid(
    built.maps.map(({ image, canvas }) => ({
      canvas,
      caption: imageLabel(image.id),
      note: perImage[image.id]
        ? `MAE ${formatValue(perImage[image.id].mae)} · RMSE ${
          formatValue(perImage[image.id].rmse)
        }`
        : "",
    })),
    {
      columns: viewerColumns(),
      footerHeight: 40,
      footer: (context, width) =>
        drawColorbar(
          context,
          Math.min(width, 320),
          built.scale,
          LIGHT_FIGURE.text,
        ),
    },
  );
}

/* Local quality maps */

function localQualityCanvases(panel) {
  return Object.entries(panel.maps ?? {}).flatMap(([id, map]) => {
    const image = imageById(id);
    const summary = panel.results?.perImage?.[id];
    if (!image || !summary || summary.error) return [];
    return [{
      image,
      map,
      summary,
      canvas: localQualityCanvas(
        image,
        map,
        summary,
        panel.display,
        panel.analysis.parameters.winSize,
      ),
    }];
  });
}

function localQualityView(panel) {
  const view = element("div", "local-quality-view");
  const grid = element("div", "thumb-grid");
  for (const { image, map, summary, canvas } of localQualityCanvases(panel)) {
    canvas.setAttribute(
      "aria-label",
      `Local SSIM map for ${image.name}. Minimum ${
        formatValue(summary.min)
      } at ${summary.worstX}, ${summary.worstY}.`,
    );
    const figure = captionedThumb(canvas, image, true);
    const readout = element(
      "p",
      "local-map-readout",
      `Lowest ${
        formatValue(summary.min)
      } at (${summary.worstX}, ${summary.worstY})`,
    );
    const reset = () => {
      readout.textContent = `Lowest ${
        formatValue(summary.min)
      } at (${summary.worstX}, ${summary.worstY})`;
    };
    canvas.addEventListener("pointermove", (event) => {
      const rect = canvas.getBoundingClientRect();
      const x = Math.min(
        image.width - 1,
        Math.max(
          0,
          Math.floor((event.clientX - rect.left) * image.width / rect.width),
        ),
      );
      const y = Math.min(
        image.height - 1,
        Math.max(
          0,
          Math.floor((event.clientY - rect.top) * image.height / rect.height),
        ),
      );
      const score = localMapValue(map, x, y);
      readout.textContent = `(${x + 0.5}, ${y + 0.5}) · ${
        Number.isFinite(score)
          ? `SSIM ${formatValue(score)}`
          : "Excluded window"
      }`;
    });
    canvas.addEventListener("pointerleave", reset);
    figure.append(readout);
    grid.append(figure);
  }
  view.append(
    grid,
    colorbarElement(LOCAL_SSIM_SCALE),
    element(
      "p",
      "empty-note",
      `Each score measures a complete window centered on that pixel. Uncolored pixels are excluded. ${
        panel.display.markWorst
          ? "The outline marks the lowest-scoring window. "
          : ""
      }Hover to inspect values; coordinates are native pixel centers.`,
    ),
  );
  return view;
}

function localQualityFigure(panel) {
  const tiles = localQualityCanvases(panel);
  if (!tiles.length) return null;
  return figureGrid(
    tiles.map(({ image, summary, canvas }) => ({
      canvas,
      caption: `${imageLabel(image.id)} vs ${
        imageLabel(panel.analysis.reference)
      }`,
      note: `Mean ${formatValue(summary.mean)} · P05 ${
        formatValue(summary.p05)
      } · min ${formatValue(summary.min)}`,
    })),
    {
      columns: viewerColumns(),
      footerHeight: 58,
      footer: (context, width) => {
        drawColorbar(
          context,
          Math.min(width, 400),
          LOCAL_SSIM_SCALE,
          LIGHT_FIGURE.text,
        );
        context.textAlign = "left";
        context.fillText(
          `${panel.analysis.parameters.winSize}×${panel.analysis.parameters.winSize} window · uncolored: excluded${
            panel.display.markWorst ? " · outline: lowest window" : ""
          }`,
          0,
          32,
          width,
        );
      },
    },
  );
}

function localMapCsvButton(panel) {
  const button = element("button", "tool", "Download map CSV");
  button.type = "button";
  button.addEventListener("click", () => {
    const lines = [
      `# viz-toolbox ${sourceVersion()} · local SSIM vs ${
        imageName(panel.analysis.reference)
      }\n`,
      `# Parameters: ${JSON.stringify(panel.analysis.parameters)}\n`,
      "# Native pixel centers; only finite, complete windows are included.\nImage,x,y,SSIM\n",
    ];
    for (const [id, map] of Object.entries(panel.maps ?? {})) {
      const name = `"${imageName(id).replace(/"/g, '""')}"`;
      for (let y = 0; y < map.height; y++) {
        const row = [];
        for (let x = 0; x < map.width; x++) {
          const value = map.values[y * map.width + x];
          if (Number.isFinite(value)) {
            row.push(
              `${name},${map.x0 + x + 0.5},${map.y0 + y + 0.5},${value}\n`,
            );
          }
        }
        lines.push(row.join(""));
      }
    }
    saveFile(
      new Blob(lines, { type: "text/csv" }),
      "text/csv",
      `local-ssim-map-${dateStamp()}.csv`,
    );
  });
  return button;
}

/* ROI robustness */

const ROBUSTNESS_STATUS = {
  reversed: "reversed",
  none_within_search: "stable within radius",
  baseline_tie: "tie at origin",
  numerically_ambiguous: "numerically ambiguous",
  invalid: "invalid",
};

const ROBUSTNESS_METRIC_LABELS = {
  ssim: "mean SSIM",
  psnr: "PSNR (dB)",
  "ssim-lower-tail": "worst 5% local SSIM",
};

function robustnessAnchor(panel) {
  const anchors = panel.results?.anchors ?? [];
  if (!anchors.length) return { anchor: null, index: -1 };
  const index = Math.min(
    Math.max(0, panel.display.anchor ?? 0),
    anchors.length - 1,
  );
  return { anchor: anchors[index], index };
}

function shiftText(anchor) {
  const sign = (value) => (value > 0 ? `+${value}` : `${value}`);
  return anchor.status === "reversed"
    ? `(${sign(anchor.dx)}, ${sign(anchor.dy)})`
    : "-";
}

/** Signed margin over the translation grid, in image orientation (+dy down). */
function robustnessMarginCanvas(results, anchor, cell = 14) {
  const radius = results.searchRadius;
  const n = 2 * radius + 1;
  const margins = anchor.margins.map(decodeNumber);
  const tolerance = results.tolerance;
  const finite = margins.filter(Number.isFinite).map(Math.abs);
  const top = Math.max(tolerance * 10, ...finite, 1e-12);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = n * cell;
  const context = canvas.getContext("2d");
  const lut = COLORMAPS.diverging;
  margins.forEach((margin, index) => {
    const x = (index % n) * cell;
    const y = Math.floor(index / n) * cell;
    if (Number.isNaN(margin)) {
      context.fillStyle = "#0f172a";
    } else if (Math.abs(margin) <= tolerance) {
      context.fillStyle = "#94a3b8";
    } else {
      const position = Number.isFinite(margin)
        ? margin / top
        : Math.sign(margin);
      const i = Math.max(
        0,
        Math.min(255, Math.round(127.5 + position * 127.5)),
      );
      context.fillStyle = `rgb(${lut[i * 3]},${lut[i * 3 + 1]},${
        lut[i * 3 + 2]
      })`;
    }
    context.fillRect(x, y, cell, cell);
  });
  const mark = (dx, dy, color, width) => {
    context.lineWidth = width;
    context.strokeStyle = color;
    context.strokeRect(
      (dx + radius) * cell + width / 2,
      (dy + radius) * cell + width / 2,
      cell - width,
      cell - width,
    );
  };
  mark(0, 0, "#0f172a", 3);
  if (anchor.status === "reversed") {
    mark(anchor.dx, anchor.dy, "#ffffff", 3);
    mark(anchor.dx, anchor.dy, "#f97316", 1.5);
  }
  return { canvas, top };
}

/** The reference around the ROI with the original (solid) and reversing (dashed) placements. */
function robustnessOverlay(panel, anchor, scale = 4) {
  const image = imageById(panel.analysis.reference);
  if (!image?.display) return null;
  const pad = panel.results.searchRadius + 8;
  const x0 = Math.max(0, anchor.x - pad);
  const y0 = Math.max(0, anchor.y - pad);
  const x1 = Math.min(image.width, anchor.x + anchor.w + pad);
  const y1 = Math.min(image.height, anchor.y + anchor.h + pad);
  const canvas = document.createElement("canvas");
  canvas.width = (x1 - x0) * scale;
  canvas.height = (y1 - y0) * scale;
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = false;
  context.drawImage(
    image.display,
    x0,
    y0,
    x1 - x0,
    y1 - y0,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const rect = (x, y, color, dash) => {
    context.setLineDash(dash);
    context.lineWidth = 2;
    context.strokeStyle = color;
    context.strokeRect(
      (x - x0) * scale + 1,
      (y - y0) * scale + 1,
      anchor.w * scale - 2,
      anchor.h * scale - 2,
    );
  };
  const origin = selectionById(panel.analysis.selections.roi)?.color ??
    "#22d3ee";
  rect(anchor.x, anchor.y, origin, []);
  if (anchor.status === "reversed") {
    rect(anchor.x + anchor.dx, anchor.y + anchor.dy, "#f97316", [6, 4]);
  }
  return canvas;
}

function robustnessSentence(panel) {
  const { results, analysis } = panel;
  const a = imageLabel(analysis.images[0]);
  const b = imageLabel(analysis.images[1]);
  const metric = ROBUSTNESS_METRIC_LABELS[results.metric];
  const summary = results.summary;
  if (results.mode === "grid") {
    const eligible = summary.reversed + summary.stable;
    return `${a} vs ${b}, ${metric}: ${summary.reversed} of ${eligible} non-tied ROIs reverse within ${results.searchRadius} px (${
      formatValue(summary.reversalPercent, 3)
    }%). Scanned ${summary.anchors} of ${results.eligibleAnchors} eligible ROIs; ${summary.ties} ties, ${summary.ambiguous} ambiguous.`;
  }
  const { anchor } = robustnessAnchor(panel);
  if (!anchor) return "";
  const margin = (value) => formatValue(decodeNumber(value), 4);
  if (anchor.status === "reversed") {
    return `${a} vs ${b}, ${metric}: a shared shift of ${
      shiftText(anchor)
    } px (radius ${anchor.reversalRadius}) reverses the order. Margin ${
      margin(anchor.baselineMargin)
    } → ${margin(anchor.witnessMargin)}.`;
  }
  return `${a} vs ${b}, ${metric}: ${ROBUSTNESS_STATUS[anchor.status]}${
    anchor.status === "none_within_search"
      ? ` (${results.searchRadius} px)`
      : ""
  }. Margin at origin ${margin(anchor.baselineMargin)}; range over shifts ${
    margin(anchor.minMargin)
  } to ${margin(anchor.maxMargin)}.`;
}

function robustnessFigure(panel) {
  const { anchor } = robustnessAnchor(panel);
  if (!anchor) return null;
  const overlay = robustnessOverlay(panel, anchor);
  const { canvas, top } = robustnessMarginCanvas(panel.results, anchor, 24);
  const tiles = [
    ...(overlay
      ? [{
        canvas: overlay,
        caption: `${
          imageLabel(panel.analysis.reference)
        } · ROI ${anchor.w}×${anchor.h}`,
        note: `solid: origin · dashed: shift ${shiftText(anchor)}`,
      }]
      : []),
    {
      canvas,
      caption: `${imageLabel(panel.analysis.images[0])} − ${
        imageLabel(panel.analysis.images[1])
      } margin`,
      note: `±${
        formatValue(top, 3)
      } · gray: |margin| ≤ ${panel.results.tolerance}`,
    },
  ];
  return figureGrid(tiles, {
    columns: viewerColumns(),
    footerHeight: 46,
    footer: (context, width) => {
      context.fillStyle = LIGHT_FIGURE.muted;
      context.font = "11px ui-sans-serif, system-ui";
      context.textBaseline = "top";
      context.fillText(robustnessSentence(panel), 0, 4, width);
    },
  });
}

function robustnessGridCsvButton(panel) {
  const button = element("button", "tool", "Margin grid CSV");
  button.type = "button";
  button.addEventListener("click", () => {
    const { anchor, index } = robustnessAnchor(panel);
    if (!anchor) return;
    const radius = panel.results.searchRadius;
    const n = 2 * radius + 1;
    const lines = anchor.margins.map((margin, i) =>
      `${(i % n) - radius},${Math.floor(i / n) - radius},${
        decodeNumber(margin)
      }`
    );
    saveFile(
      `# viz-toolbox ${sourceVersion()} · ROI ${
        index + 1
      } at (${anchor.x}, ${anchor.y}) ${anchor.w}×${anchor.h}\n` +
        `# margin = ${imageName(panel.analysis.images[0])} minus ${
          imageName(panel.analysis.images[1])
        }, ${panel.results.metric}, higher is better\ndx,dy,margin\n${
          lines.join("\n")
        }\n`,
      "text/csv",
      `roi-robustness-grid-${dateStamp()}.csv`,
    );
  });
  return button;
}

function witnessSelectionButton(panel) {
  const button = element("button", "tool", "Add reversing ROI as selection");
  button.type = "button";
  const { anchor } = robustnessAnchor(panel);
  button.disabled = anchor?.status !== "reversed";
  button.addEventListener("click", () => {
    const { anchor: current } = robustnessAnchor(panel);
    if (current?.status !== "reversed") return;
    const selection = addSelection("rect", {
      x: current.x + current.dx,
      y: current.y + current.dy,
      w: current.w,
      h: current.h,
    });
    selection.name = `Reversing ROI ${shiftText(current)}`;
    renderSelections();
    renderPanelBindings();
    setStatus(
      `Added ${selection.name}. Open any panel on it to compare both placements.`,
    );
  });
  return button;
}

function renderRobustness(panel) {
  const results = panel.results;
  const { anchor, index } = robustnessAnchor(panel);
  const parts = [element("p", "analysis-note", robustnessSentence(panel))];
  if (results.anchors.length > 1) {
    parts.push(
      labelled(
        "Show ROI",
        selectControl(
          results.anchors.map((item, i) => [
            String(i),
            `${i + 1}: (${item.x}, ${item.y}) ${
              ROBUSTNESS_STATUS[item.status]
            }`,
          ]),
          String(index),
          (value) => {
            panel.display.anchor = Number(value);
            renderResults(panel);
          },
        ),
      ),
    );
  }
  if (anchor) {
    const view = element("div", "thumb-grid");
    const overlay = robustnessOverlay(panel, anchor);
    if (overlay) {
      const figure = element("figure", "thumb-figure");
      overlay.className = "thumb thumb-pixelated";
      figure.append(
        overlay,
        element(
          "figcaption",
          "thumb-caption",
          "solid: origin · dashed: reversing shift",
        ),
      );
      view.append(figure);
    }
    const { canvas, top } = robustnessMarginCanvas(results, anchor);
    canvas.className = "thumb thumb-pixelated";
    canvas.setAttribute(
      "aria-label",
      `Margin of ${imageName(panel.analysis.images[0])} over ${
        imageName(panel.analysis.images[1])
      } for every shift up to ${results.searchRadius} pixels.`,
    );
    const figure = element("figure", "thumb-figure");
    figure.append(
      canvas,
      element(
        "figcaption",
        "thumb-caption",
        `A − B margin per shift (dx right, dy down) · red favors A, blue B, gray within ±${results.tolerance} · ±${
          formatValue(top, 3)
        }`,
      ),
    );
    view.append(figure);
    parts.push(view);
  }
  const columns = [
    "ROI",
    "x",
    "y",
    "Size",
    "Status",
    "A at origin",
    "B at origin",
    "Margin at origin",
    "Reversal radius",
    "Shift",
    "Margin at shift",
    "Min margin",
    "Max margin",
  ];
  const rows = results.anchors.map((item, i) => [
    String(i + 1),
    item.x,
    item.y,
    `${item.w}×${item.h}`,
    ROBUSTNESS_STATUS[item.status],
    item.scoreA,
    item.scoreB,
    item.baselineMargin,
    item.reversalRadius,
    shiftText(item),
    item.witnessMargin,
    item.minMargin,
    item.maxMargin,
  ]);
  const tableView = table(columns, rows);
  parts.push(
    tableView.wrap,
    element(
      "p",
      "empty-note",
      "Only the shared ROI moves; the images and metric stay fixed. Reversal radius is the smallest Chebyshev shift whose order is the opposite of the origin's beyond the tie tolerance; ties at the origin and shifts within the guard band of a threshold are reported, not counted. No reversal within the radius says nothing about larger shifts.",
    ),
    exportRow(
      csvButton(panel, columns, rows),
      robustnessGridCsvButton(panel),
      pngButton(panel, () => robustnessFigure(panel)),
      witnessSelectionButton(panel),
    ),
  );
  panel.parts.results.replaceChildren(...parts);
}

/* Zoom */

function zoomCrops(panel) {
  const selection = selectionById(panel.analysis.selections.region);
  if (!selection || selection.shape === "line") return [];
  return panel.analysis.images.map(imageById).filter(Boolean).map((image) => {
    const region = insetRegion(selection, image);
    const canvas = document.createElement("canvas");
    canvas.width = region.w;
    canvas.height = region.h;
    canvas.getContext("2d").drawImage(
      image.display,
      region.x,
      region.y,
      region.w,
      region.h,
      0,
      0,
      region.w,
      region.h,
    );
    return { image, canvas, region };
  });
}

function renderZoom(panel) {
  const container = panel.parts.results;
  const crops = zoomCrops(panel);
  if (!crops.length) {
    container.replaceChildren();
    return;
  }
  const factor = panel.analysis.parameters.factor ?? 4;
  const grid = element("div", "thumb-grid");
  for (const { image, canvas, region } of crops) {
    const scaled = document.createElement("canvas");
    scaled.width = Math.min(1024, region.w * factor);
    scaled.height = Math.round(scaled.width * (region.h / region.w));
    const context = scaled.getContext("2d");
    context.imageSmoothingEnabled = false;
    context.drawImage(canvas, 0, 0, scaled.width, scaled.height);
    grid.append(captionedThumb(scaled, image, false));
  }
  container.replaceChildren(
    grid,
    exportRow(pngButton(panel, () => zoomFigure(panel))),
  );
}

function zoomFigure(panel) {
  const crops = zoomCrops(panel);
  if (!crops.length) return null;
  return figureGrid(
    crops.map(({ image, canvas }) => ({
      canvas,
      caption: imageLabel(image.id),
    })),
    { columns: viewerColumns() },
  );
}

function refreshDisplayPanels() {
  for (const panel of state.panels) {
    if (panel.analysis.type === "zoom") renderZoom(panel);
  }
}

/* ---------- workspace import and export ---------- */

function buildWorkspace() {
  const workspace = createWorkspace(sourceVersion());
  workspace.software.userAgent = navigator.userAgent;
  workspace.images = state.images.map(imageRecord);
  workspace.selections = state.selections.map((selection) =>
    structuredClone(selection)
  );
  workspace.analyses = state.panels.map((panel) => ({
    ...structuredClone(panel.analysis),
    results: panel.status === "ok" || panel.status === "invalid"
      ? panel.results
      : null,
  }));
  workspace.layout = {
    panels: state.panels.map((panel) => ({
      analysis: panel.analysis.id,
      pinned: panel.pinned,
      collapsed: panel.collapsed,
      logScale: panel.logScale,
      display: structuredClone(panel.display),
    })),
    activeImage: state.activeImageId ?? undefined,
    viewer: { ...state.viewer },
    referenceImage: state.referenceId ?? undefined,
    window: {
      preset: state.window.preset,
      level: state.window.level,
      width: state.window.width,
    },
  };
  return validateWorkspace(workspace);
}

function clearWorkspace() {
  edits.reset();
  drag = draft = polygonDraft = null;
  for (const panel of [...state.panels]) closePanel(panel);
  for (const image of state.images) runner.dropImage(image.id);
  state.images = [];
  state.selections = [];
  state.activeImageId = null;
  state.referenceId = null;
  state.activeSelectionId = null;
  renderImages();
  renderSelections();
  renderMemory();
  draw();
}

async function importWorkspaceFile(file) {
  await importWorkspace(JSON.parse(await file.text()));
}

async function importWorkspace(parsed) {
  const workspace = parsed?.format === WORKSPACE_FORMAT
    ? validateWorkspace(parsed)
    : migrateSession(parsed);
  if (
    (state.images.length || state.panels.length) &&
    !confirm("Replace the current workspace with the imported one?")
  ) return;
  clearWorkspace();
  state.pendingImport = { workspace, loaded: new Set() };
  for (const record of workspace.images) {
    if (!record.example || record.sources) continue;
    const file = await fetchExample(record.name);
    if ((await sha256(file)) !== record.sha256) {
      throw new Error(
        `The bundled ${record.name} differs from the one in this workspace.`,
      );
    }
    await loadRecordImage(record, [file]);
  }
  await continueImport();
}

function missingRecords() {
  const pending = state.pendingImport;
  return pending.workspace.images.filter((record) =>
    !pending.loaded.has(record.id)
  );
}

async function continueImport() {
  const missing = missingRecords();
  if (missing.length) {
    $("#reopenImages").hidden = false;
    setStatus(
      `Workspace loaded. Reopen ${missing.length} image${
        missing.length === 1 ? "" : "s"
      }: ${
        missing.map((record) =>
          record.sources
            ? `${record.name} (${record.sources.length} files)`
            : record.name
        ).join(", ")
      }.`,
    );
    return;
  }
  $("#reopenImages").hidden = true;
  await finishImport();
}

async function loadRecordImage(record, files) {
  const identity = {
    id: record.id,
    name: record.name,
    example: record.example,
    pixelSpacing: record.pixelSpacing ?? null,
    valueOffset: record.valueOffset ?? 0,
    frame: record.frame ?? 0,
  };
  let image;
  if (record.sources) {
    const entries = [];
    for (const file of files) {
      entries.push({ ...(await readDicomEntry(file.file)), sha256: file.hash });
    }
    image = await addSeries(entries, identity);
    if (image.sha256 !== record.sha256) {
      removeImage(image.id);
      throw new Error(
        `${record.name} sorts into a different slice order than recorded.`,
      );
    }
  } else {
    image = await loadFile(files[0], identity);
  }
  if (image.width !== record.width || image.height !== record.height) {
    removeImage(image.id);
    throw new Error(
      `${record.name} decoded to ${image.width}×${image.height}, not ${record.width}×${record.height}.`,
    );
  }
  image.name = record.name;
  if (!image.pixelSpacing && record.pixelSpacing) {
    image.pixelSpacing = record.pixelSpacing;
    runner.putImage(image);
  }
  state.pendingImport.loaded.add(record.id);
  return image;
}

async function reopenFiles(files) {
  const pending = state.pendingImport;
  if (!pending) return;
  const hashed = await Promise.all(
    Array.from(files).map(async (file) => ({ file, hash: await sha256(file) })),
  );
  const unmatched = [];
  for (const record of missingRecords()) {
    if (record.sources) {
      const matches = record.sources.map((source) =>
        hashed.find((entry) => entry.hash === source.sha256)
      );
      if (matches.every(Boolean)) await loadRecordImage(record, matches);
      else unmatched.push(record);
      continue;
    }
    const match = hashed.find((entry) => entry.hash === record.sha256);
    if (match) await loadRecordImage(record, [match.file]);
    else unmatched.push(record);
  }
  const wrongBytes = unmatched.filter((record) =>
    (record.sources ?? [record]).some((source) =>
      hashed.some((entry) =>
        entry.file.name === source.name && entry.hash !== source.sha256
      )
    )
  );
  if (wrongBytes.length) {
    setStatus(
      `${
        wrongBytes.map((r) => r.name).join(", ")
      } changed since the workspace was saved. Select the exact original files.`,
    );
    return;
  }
  await continueImport();
}

async function finishImport() {
  const { workspace } = state.pendingImport;
  state.pendingImport = null;
  state.selections = workspace.selections.map((selection, index) => ({
    ...structuredClone(selection),
    color: selection.color ?? SELECTION_COLORS[index % SELECTION_COLORS.length],
  }));
  const layout = new Map(
    (workspace.layout?.panels ?? []).map((panel) => [panel.analysis, panel]),
  );
  const ordered = [
    ...(workspace.layout?.panels ?? [])
      .map((entry) =>
        workspace.analyses.find((analysis) => analysis.id === entry.analysis)
      )
      .filter(Boolean),
    ...workspace.analyses.filter((analysis) => !layout.has(analysis.id)),
  ];
  for (const analysis of ordered) {
    const { results: _results, ...record } = structuredClone(analysis);
    record.label ??= ANALYSIS_TYPES[record.type].label;
    record.reference ??= null;
    addPanel(record.type, record, layout.get(record.id) ?? {});
  }
  if (workspace.layout?.window) {
    Object.assign(state.window, workspace.layout.window);
    for (const image of state.images) renderDisplay(image);
  }
  state.referenceId = workspace.layout?.referenceImage ?? state.referenceId;
  if (workspace.layout?.activeImage) {
    setActiveImage(workspace.layout.activeImage);
  }
  if (workspace.layout?.viewer) {
    setViewerMode(
      workspace.layout.viewer.mode === "grid" ? "grid" : "single",
      Number(workspace.layout.viewer.columns) || 0,
    );
  }
  renderSelections();
  renderImages();
  renderPanelBindings();
  fitView();
  await Promise.all(state.panels.map((panel) => panel.done));
  const stored =
    workspace.analyses.filter((analysis) => analysis.results).length;
  if (!stored) {
    setStatus(
      workspace.migratedFrom
        ? `Converted the ${workspace.migratedFrom.tool} session into a workspace and recomputed it.`
        : "Workspace restored and recomputed.",
    );
    return;
  }
  const differences = compareWorkspaces(workspace, buildWorkspace());
  const origin = workspace.software.runtime === "python" ? "Python" : "saved";
  setStatus(
    differences.length
      ? `Workspace restored. ${differences.length} values differ from the ${origin} results, first at ${
        differences[0][0]
      }.`
      : `Workspace restored. All ${stored} stored analyses match the ${origin} results.`,
  );
  if (differences.length) console.table(differences.slice(0, 50));
}

async function copyShareLink() {
  const workspace = buildWorkspace();
  const options = $("#shareOptions");
  const local = workspace.images.filter((image) => !image.example).length;
  if (local) {
    options.returnValue = "cancel";
    options.showModal();
    await new Promise((resolve) =>
      options.addEventListener("close", resolve, { once: true })
    );
    if (options.returnValue === "cancel") return;
  }
  if (local && options.returnValue === "replace") {
    workspace.images.forEach((image, i) => {
      if (!image.example) image.name = "Image " + (i + 1);
      image.sources = image.sources?.map(({ sha256 }, j) => ({
        name: "Slice " + (j + 1),
        sha256,
      }));
    });
    workspace.selections.forEach((s, i) => s.name = "Selection " + (i + 1));
    for (const analysis of workspace.analyses) delete analysis.label;
  }
  const packed = await encodeWorkspaceLink(workspace);
  const link = `${location.origin}${location.pathname}${
    privateSession ? "?private" : ""
  }#w=${packed}`;
  await navigator.clipboard.writeText(link);
  setStatus(
    `Link copied (${link.length.toLocaleString()} characters). ${
      local
        ? `It holds settings and image hashes, not pixels, so recipients reopen the ${local} local image${
          local === 1 ? "" : "s"
        }.`
        : "Example images reload automatically."
    }`,
  );
}

function methodsText(workspace) {
  const images = workspace.images.map((image) =>
    `${image.name} (${image.width}×${image.height}${
      image.unit ? `, ${image.unit}` : ""
    }${
      image.pixelSpacing
        ? `, ${image.pixelSpacing.row}×${image.pixelSpacing.column} mm`
        : ""
    }${
      image.valueOffset ? `, ${image.valueOffset} added to stored values` : ""
    })`
  ).join("; ");
  const analyses = workspace.analyses.map((analysis) => {
    const selections = Object.entries(analysis.selections)
      .map(([role, value]) =>
        `${role}: ${
          [value].flat().filter(Boolean).map((id) =>
            selectionById(id)?.name ?? id
          ).join(", ") || "whole image"
        }`
      ).join("; ");
    return `${
      analysis.label ?? analysis.type
    } (${analysis.type}; ${selections}; parameters ${
      JSON.stringify(analysis.parameters)
    })`;
  }).join(". ");
  const citation = workspace.software.version === "unversioned"
    ? "https://github.com/itu-biai/viz-toolbox"
    : `https://github.com/itu-biai/viz-toolbox/tree/${workspace.software.version}`;
  return `Images ${images} were analyzed on native pixels with the viz-toolbox workspace, source revision ${workspace.software.version}, analysis version ${workspace.software.analysisVersion}. Analyses: ${analyses}. Selections are in native pixel coordinates with pixel centres at half-integer positions; images are identified by SHA-256 in the accompanying workspace JSON. Analysis date: ${workspace.created}. Software citation: ${citation}.\n`;
}

/* ---------- local cache ---------- */

const persistence = {
  restoring: false,
  snapshot: null,
  warned: false,
  decoding: new Set(),
};

function cachedHashes(workspace) {
  return new Set(
    workspace.images
      .filter((record) => !record.example)
      .flatMap((record) =>
        (record.sources ?? [record]).map((source) => source.sha256)
      ),
  );
}

async function persistWorkspace() {
  if (privateSession || persistence.restoring || state.pendingImport) return;
  let workspace;
  try {
    workspace = buildWorkspace();
  } catch {
    return;
  }
  const { created: _created, ...comparable } = workspace;
  const snapshot = JSON.stringify(comparable);
  if (snapshot === persistence.snapshot) return;
  persistence.snapshot = snapshot;
  const kept = cachedHashes(workspace);
  for (const hash of kept) persistence.decoding.delete(hash);
  try {
    await saveLastWorkspace(
      workspace,
      new Set([...kept, ...persistence.decoding]),
    );
  } catch (error) {
    persistence.snapshot = null;
    console.warn("Could not save the workspace locally:", error);
    if (!persistence.warned) {
      persistence.warned = true;
      setStatus(`The workspace is not saved on this device: ${error.message}`);
    }
  }
}

async function restoreCachedImages() {
  const files = [];
  for (const record of missingRecords()) {
    for (const source of record.sources ?? [record]) {
      const file = await cachedFile(source.sha256);
      if (file) files.push(file);
    }
  }
  if (files.length) await reopenFiles(files);
}

async function restoreLastWorkspace() {
  const workspace = await lastWorkspace();
  if (!workspace?.images?.length && !workspace?.analyses?.length) return;
  if (!beginRestore()) {
    endRestore();
    await clearCache();
    setStatus(
      "The previous restore did not finish, so the workspace starts empty.",
    );
    return;
  }
  persistence.restoring = true;
  try {
    await importWorkspace(workspace);
    if (state.pendingImport) await restoreCachedImages();
  } catch (error) {
    clearWorkspace();
    state.pendingImport = null;
    $("#reopenImages").hidden = true;
    await clearCache();
    throw new Error(`Could not restore the last workspace: ${error.message}`);
  } finally {
    persistence.restoring = false;
    endRestore();
  }
}

async function newWorkspace() {
  if (
    (state.images.length || state.panels.length || state.pendingImport) &&
    !confirm("Remove all images, selections and analyses?")
  ) return;
  clearWorkspace();
  state.pendingImport = null;
  $("#reopenImages").hidden = true;
  persistence.snapshot = null;
  if (!privateSession) await clearCache();
  setStatus("Started a new workspace.");
}

/* ---------- wiring ---------- */

for (const [type, spec] of Object.entries(ANALYSIS_TYPES)) {
  const button = element("button", "btn", `+ ${spec.label}`);
  button.type = "button";
  button.addEventListener("click", () => {
    const panel = addPanel(type);
    panel.element.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  $("#palette").append(button);
}

for (const button of document.querySelectorAll("[data-tool]")) {
  button.addEventListener("click", () => setTool(button.dataset.tool));
}

$("#addImages").addEventListener("click", () => $("#imageInput").click());
$("#dropZone").addEventListener("click", () => $("#imageInput").click());
$("#dropZone").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    $("#imageInput").click();
  }
});
$("#imageInput").addEventListener("change", (event) =>
  guarded(async () => {
    await loadFiles(event.target.files);
    event.target.value = "";
  }));
$("#loadExamples").addEventListener("click", () => guarded(loadExamples));
$("#newWorkspace").addEventListener("click", () => guarded(newWorkspace));
$("#importWorkspace").addEventListener(
  "click",
  () => $("#workspaceInput").click(),
);
$("#workspaceInput").addEventListener("change", (event) =>
  guarded(async () => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) await importWorkspaceFile(file);
  }));
$("#reopenImages").addEventListener("click", () => $("#reopenInput").click());
$("#reopenInput").addEventListener("change", (event) =>
  guarded(async () => {
    await reopenFiles(event.target.files);
    event.target.value = "";
  }));
$("#exportWorkspace").addEventListener("click", () =>
  guarded(() => {
    const workspace = buildWorkspace();
    saveFile(
      JSON.stringify(workspace, null, 2) + "\n",
      "application/json",
      `workspace-${dateStamp()}.json`,
    );
    setStatus(
      "Workspace exported. Replay it with: viz-toolbox replay <file> --images <folder>",
    );
  }));
$("#exportProtocol").addEventListener("click", () =>
  guarded(() => {
    const protocol = workspaceToProtocol(
      buildWorkspace(),
      `Protocol ${dateStamp()}`,
    );
    saveFile(
      JSON.stringify(protocol, null, 2) + "\n",
      "application/json",
      `protocol-${dateStamp()}.json`,
    );
    setStatus(
      "Protocol exported. Edit the role patterns, then run it with viz-toolbox run.",
    );
  }));
$("#exportMethods").addEventListener("click", () =>
  guarded(() => {
    saveFile(
      methodsText(buildWorkspace()),
      "text/plain",
      `methods-${dateStamp()}.txt`,
    );
    setStatus("Methods paragraph exported.");
  }));
$("#activeImage").addEventListener(
  "change",
  (event) => setActiveImage(event.target.value),
);
$("#prevImage").addEventListener("click", () => stepImage(-1));
$("#nextImage").addEventListener("click", () => stepImage(1));
$("#zoomIn").addEventListener("click", () => zoomAt(1.25));
$("#zoomOut").addEventListener("click", () => zoomAt(0.8));
$("#zoomFit").addEventListener("click", fitView);
$("#gridToggle").addEventListener(
  "click",
  () => setViewerMode(state.viewer.mode === "grid" ? "single" : "grid"),
);
$("#gridColumns").addEventListener(
  "change",
  (event) => setViewerMode("grid", Number(event.target.value)),
);
$("#lensToggle").addEventListener("click", () => setLens(!state.lens.enabled));
$("#lensFactor").addEventListener(
  "change",
  (event) => setLens(true, Number(event.target.value)),
);
$("#exportViewer").addEventListener("click", () => guarded(exportViewer));
$("#copyLink").addEventListener("click", () => guarded(copyShareLink));
$("#compose").onclick = () =>
  guarded(() =>
    openComposer(state, annotatedImage, differenceCanvases, drawColorbar)
  );
$("#linkSlices").onchange = () =>
  guarded(() => {
    if ($("#linkSlices").checked) {
      const image = activeImage()?.loadFrame
        ? activeImage()
        : state.images.find((i) => i.loadFrame);
      setFrame(image, image.frame);
      setStatus(
        "Linked by slice index. Check that the volumes are registered.",
      );
    }
  });
$("#frameSlider").addEventListener(
  "input",
  (event) => guarded(() => setFrame(activeImage(), Number(event.target.value))),
);

const dropZone = $("#dropZone");
for (const target of [dropZone, $("#viewerWrap")]) {
  target.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropZone.classList.add("is-dragover");
  });
  target.addEventListener(
    "dragleave",
    () => dropZone.classList.remove("is-dragover"),
  );
  target.addEventListener("drop", (event) => {
    event.preventDefault();
    dropZone.classList.remove("is-dragover");
    guarded(() =>
      state.pendingImport &&
        !Array.from(event.dataTransfer.files).some((file) =>
          /\.json$/i.test(file.name)
        )
        ? reopenFiles(event.dataTransfer.files)
        : loadFiles(event.dataTransfer.files)
    );
  });
}

new ResizeObserver(() => {
  const empty = !viewerSize.width;
  resizeViewer();
  if (empty) fitView();
  for (const panel of state.panels) {
    panel.parts.results.querySelectorAll("canvas").forEach((canvas) =>
      canvas.redraw?.()
    );
  }
}).observe($("#viewerWrap"));

setTool("select");
renderSelections();
renderImages();

const LINK_PREFIX = "#w=";
if (location.hash.startsWith(LINK_PREFIX)) {
  const packed = location.hash.slice(LINK_PREFIX.length);
  history.replaceState(null, "", location.pathname + location.search);
  guarded(async () => importWorkspace(await decodeWorkspaceLink(packed)));
} else if (!privateSession) {
  guarded(restoreLastWorkspace);
}

setInterval(persistWorkspace, 2000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") persistWorkspace();
});

globalThis.vizWorkspace = {
  state,
  buildWorkspace,
  computeAll,
  methodsText: () => methodsText(buildWorkspace()),
};
