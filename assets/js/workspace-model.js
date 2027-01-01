import {
  ANALYSIS_TYPES,
  ANALYSIS_VERSION,
  decodeNumber,
  encodeNumbers,
  runAnalysis,
  withDefaults,
} from "./analysis.js";

export const WORKSPACE_FORMAT = "viz-toolbox-workspace";
export const PROTOCOL_FORMAT = "viz-toolbox-protocol";
export const WORKSPACE_SCHEMA = 1;
export const DECODER_VERSION = 2;

const ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const SHAPES = ["rect", "ellipse", "polygon", "line"];

export function createWorkspace(version = "unversioned") {
  return {
    format: WORKSPACE_FORMAT,
    schemaVersion: WORKSPACE_SCHEMA,
    created: new Date().toISOString(),
    software: {
      name: "viz-toolbox",
      runtime: "browser",
      version,
      analysisVersion: ANALYSIS_VERSION,
      decoderVersion: DECODER_VERSION,
    },
    images: [],
    selections: [],
    analyses: [],
    layout: { panels: [] },
  };
}

function fail(message) {
  throw new Error(`Invalid workspace: ${message}`);
}

function requireId(value, what) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    fail(`${what} has an invalid id.`);
  }
}

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

export function validateSelection(selection) {
  requireId(selection.id, "A selection");
  if (typeof selection.name !== "string" || !selection.name) {
    fail(`selection ${selection.id} has no name.`);
  }
  if (!SHAPES.includes(selection.shape)) {
    fail(`selection ${selection.id} has an unknown shape.`);
  }
  const numbers = selection.shape === "line"
    ? ["x0", "y0", "x1", "y1"]
    : selection.shape === "polygon"
    ? []
    : ["x", "y", "w", "h"];
  for (const key of numbers) {
    if (!isNumber(selection[key])) {
      fail(`selection ${selection.id} needs a numeric ${key}.`);
    }
  }
  if (
    selection.shape === "polygon" &&
    (!Array.isArray(selection.points) || selection.points.length < 3 ||
      !selection.points.every((point) =>
        Array.isArray(point) && point.length === 2 && point.every(isNumber)
      ))
  ) {
    fail(`polygon ${selection.id} needs at least three [x, y] points.`);
  }
  if (
    selection.thickness !== undefined &&
    !(Number.isInteger(selection.thickness) && selection.thickness >= 1)
  ) {
    fail(`selection ${selection.id} has an invalid thickness.`);
  }
}

export function validateWorkspace(workspace) {
  if (!workspace || workspace.format !== WORKSPACE_FORMAT) {
    fail("this is not a viz-toolbox workspace.");
  }
  if (workspace.schemaVersion !== WORKSPACE_SCHEMA) {
    fail(`schema version ${workspace.schemaVersion} is not supported.`);
  }
  if (!workspace.software || workspace.software.name !== "viz-toolbox") {
    fail("software record is missing.");
  }
  for (const key of ["images", "selections", "analyses"]) {
    if (!Array.isArray(workspace[key])) fail(`${key} must be a list.`);
  }
  const imageIds = new Set();
  for (const image of workspace.images) {
    requireId(image.id, "An image");
    if (imageIds.has(image.id)) fail(`image id ${image.id} is repeated.`);
    imageIds.add(image.id);
    if (typeof image.name !== "string" || !HASH_PATTERN.test(image.sha256)) {
      fail(`image ${image.id} needs a name and SHA-256 hash.`);
    }
    if (!Number.isInteger(image.width) || !Number.isInteger(image.height)) {
      fail(`image ${image.id} needs integer dimensions.`);
    }
    if (
      image.sources !== undefined &&
      (!Array.isArray(image.sources) ||
        !image.sources.every((source) => HASH_PATTERN.test(source.sha256)))
    ) {
      fail(`image ${image.id} has invalid series sources.`);
    }
  }
  const selectionIds = new Set();
  for (const selection of workspace.selections) {
    validateSelection(selection);
    if (selectionIds.has(selection.id)) {
      fail(`selection id ${selection.id} is repeated.`);
    }
    selectionIds.add(selection.id);
  }
  const analysisIds = new Set();
  for (const analysis of workspace.analyses) {
    requireId(analysis.id, "An analysis");
    if (analysisIds.has(analysis.id)) {
      fail(`analysis id ${analysis.id} is repeated.`);
    }
    analysisIds.add(analysis.id);
    if (!ANALYSIS_TYPES[analysis.type]) {
      fail(`analysis ${analysis.id} has unknown type ${analysis.type}.`);
    }
    if (!Array.isArray(analysis.images)) {
      fail(`analysis ${analysis.id} needs an image list.`);
    }
    for (const id of analysis.images) {
      if (!imageIds.has(id)) fail(`analysis ${analysis.id} names image ${id}.`);
    }
    if (
      analysis.reference !== null && analysis.reference !== undefined &&
      !imageIds.has(analysis.reference)
    ) {
      fail(`analysis ${analysis.id} names reference ${analysis.reference}.`);
    }
    if (!analysis.selections || typeof analysis.selections !== "object") {
      fail(`analysis ${analysis.id} needs selection bindings.`);
    }
    for (const value of Object.values(analysis.selections)) {
      for (const id of [value].flat()) {
        if (id !== null && !selectionIds.has(id)) {
          fail(`analysis ${analysis.id} names selection ${id}.`);
        }
      }
    }
    if (!analysis.parameters || typeof analysis.parameters !== "object") {
      fail(`analysis ${analysis.id} needs parameters.`);
    }
  }
  return workspace;
}

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
}

function fromBase64Url(text) {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function transform(bytes, stream) {
  return new Uint8Array(
    await new Response(new Blob([bytes]).stream().pipeThrough(stream))
      .arrayBuffer(),
  );
}

/**
 * Packs a workspace into URL-safe text for a share link. Results are left
 * out, because the recipient recomputes them from the same images.
 */
export async function encodeWorkspaceLink(workspace) {
  const shared = {
    ...workspace,
    analyses: workspace.analyses.map(({ results: _results, ...analysis }) =>
      analysis
    ),
  };
  const json = new TextEncoder().encode(JSON.stringify(shared));
  return toBase64Url(
    await transform(json, new CompressionStream("deflate-raw")),
  );
}

export async function decodeWorkspaceLink(text) {
  let json;
  try {
    json = await transform(
      fromBase64Url(text),
      new DecompressionStream("deflate-raw"),
    );
  } catch {
    fail("the share link is damaged or incomplete.");
  }
  return validateWorkspace(JSON.parse(new TextDecoder().decode(json)));
}

/** Hash that identifies a multi-file series: SHA-256 of the newline-joined source hashes. */
export async function seriesHash(sourceHashes) {
  const bytes = new TextEncoder().encode(sourceHashes.join("\n"));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * The ROI, contrast and histogram tools measured floor(x) to floor(x) +
 * floor(w); the NPS tool tiled rectangles from ceil(x) to floor(x + w).
 * Integer rectangles reproduce those pixel sets under the pixel-centre rule.
 */
function legacyArea(roi, shape, id, name, rule = "floor") {
  if (!roi) return null;
  if (shape === "lasso" && roi.pts?.length >= 3) {
    return {
      id,
      name,
      shape: "polygon",
      points: roi.pts.map((point) => [point.x, point.y]),
    };
  }
  if (rule === "nps") {
    if (shape === "ellipse") {
      return {
        id,
        name,
        shape: "ellipse",
        x: roi.x,
        y: roi.y,
        w: roi.w,
        h: roi.h,
      };
    }
    const x = Math.ceil(roi.x);
    const y = Math.ceil(roi.y);
    return {
      id,
      name,
      shape: "rect",
      x,
      y,
      w: Math.max(0, Math.floor(roi.x + roi.w) - x),
      h: Math.max(0, Math.floor(roi.y + roi.h) - y),
    };
  }
  return {
    id,
    name,
    shape: shape === "ellipse" ? "ellipse" : "rect",
    x: Math.max(0, Math.floor(roi.x)),
    y: Math.max(0, Math.floor(roi.y)),
    w: Math.max(1, Math.floor(roi.w)),
    h: Math.max(1, Math.floor(roi.h)),
  };
}

function legacyDataRange(settings) {
  if (settings.dataRangeMode === "fixed") {
    return { mode: "fixed", value: settings.fixedDataRange };
  }
  return {
    mode: settings.dataRangeMode === "auto" ? "pair" : "reference",
    value: null,
  };
}

/**
 * Converts a schema 1 single-tool session into a workspace with one analysis.
 * Image records keep their ids, so hashes still verify on reopen.
 */
export function migrateSession(session) {
  if (
    !session || session.schemaVersion !== 1 || typeof session.tool !== "string"
  ) {
    throw new Error("This is not a single-tool session.");
  }
  const workspace = createWorkspace(session.version ?? "unversioned");
  workspace.migratedFrom = {
    tool: session.tool,
    schemaVersion: session.schemaVersion,
    version: session.version,
  };
  workspace.images = session.images.map((image) => ({
    id: image.id,
    name: image.name,
    sha256: image.sha256,
    width: image.width,
    height: image.height,
    example: Boolean(image.example),
  }));
  const settings = session.settings ?? {};
  const included = session.images
    .filter((image) => image.include !== false)
    .map((image) => image.id);
  const reference = settings.gtId ?? null;
  const selections = [];
  const add = (selection) => {
    if (selection) selections.push(selection);
    return selection?.id ?? null;
  };
  let analysis;
  switch (session.tool) {
    case "roi":
      analysis = {
        type: "quality",
        reference,
        selections: {
          roi: add(legacyArea(settings.roi, "rect", "roi", "ROI")),
        },
        parameters: { dataRange: legacyDataRange(settings) },
      };
      break;
    case "cnr":
      analysis = {
        type: "contrast",
        reference: null,
        selections: {
          signal: add(
            legacyArea(settings.sigRoi, settings.roiShape, "signal", "Signal"),
          ),
          background: add(
            legacyArea(
              settings.bgRoi,
              settings.roiShape,
              "background",
              "Background",
            ),
          ),
        },
        parameters: {},
      };
      break;
    case "histogram":
      analysis = {
        type: "statistics",
        reference: null,
        selections: {
          roi: add(legacyArea(settings.roi, settings.roiShape, "roi", "ROI")),
        },
        parameters: { bins: settings.bins ?? 256 },
      };
      break;
    case "profile":
      analysis = {
        type: "profile",
        reference: null,
        selections: {
          line: settings.line
            ? add({
              id: "line",
              name: "Line",
              shape: "line",
              x0: settings.line.x0 + 0.5,
              y0: settings.line.y0 + 0.5,
              x1: settings.line.x1 + 0.5,
              y1: settings.line.y1 + 0.5,
            })
            : null,
        },
        parameters: { thickness: 1 },
      };
      break;
    case "nps": {
      const rois = (settings.savedRois ?? []).map((saved, index) =>
        add(
          legacyArea(
            saved.roi,
            saved.shape,
            `roi${index + 1}`,
            `NPS ROI ${index + 1}`,
            "nps",
          ),
        )
      );
      if (settings.roi) {
        rois.push(
          add(
            legacyArea(
              settings.roi,
              settings.roiShape,
              "roi",
              "NPS ROI",
              "nps",
            ),
          ),
        );
      }
      analysis = {
        type: "nps",
        reference: null,
        selections: { rois },
        parameters: {
          size: settings.fftSize ?? 32,
          detrend: settings.detrend ?? "mean",
          hann: Boolean(settings.windowing),
          pool: Boolean(settings.poolImages),
          pixelSpacing: settings.pixelDx > 0 && settings.pixelDy > 0
            ? { row: settings.pixelDy, column: settings.pixelDx }
            : null,
        },
      };
      break;
    }
    case "diff":
      analysis = {
        type: "difference",
        reference,
        selections: { roi: null },
        parameters: {
          mode: settings.mode ?? "absolute",
          gain: settings.gain ?? 1,
        },
      };
      break;
    case "zoom": {
      const size = Math.max(1, (settings.lens ?? 192) / (settings.zoom ?? 4));
      analysis = {
        type: "zoom",
        reference: null,
        selections: {
          region: add({
            id: "region",
            name: "Zoom region",
            shape: "rect",
            x: (settings.cx ?? 0) - size / 2,
            y: (settings.cy ?? 0) - size / 2,
            w: size,
            h: size,
          }),
        },
        parameters: { factor: settings.zoom ?? 4 },
      };
      break;
    }
    default:
      throw new Error(`Unknown single-tool session type ${session.tool}.`);
  }
  workspace.selections = selections;
  workspace.analyses = [{
    id: "a1",
    images: included,
    results: null,
    ...analysis,
    parameters: withDefaults(analysis.type, analysis.parameters),
  }];
  workspace.layout = { panels: [{ analysis: "a1" }] };
  return validateWorkspace(workspace);
}

export function roleIdFor(name, taken) {
  const stem = name.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 48) || "image";
  let id = stem;
  for (let suffix = 2; taken.has(id); suffix++) id = `${stem}_${suffix}`;
  taken.add(id);
  return id;
}

/**
 * Turns an exact-case workspace into a reusable protocol. Each image becomes
 * a role whose default pattern is its file name; selections keep pixel units.
 */
export function workspaceToProtocol(workspace, name = "Protocol") {
  const taken = new Set();
  const roles = new Map(workspace.images.map((image) => [
    image.id,
    {
      id: roleIdFor(image.name, taken),
      pattern: image.sources ? `${image.name}/*` : image.name,
      ...(image.pixelSpacing &&
          (image.manualSpacing || image.format !== "DICOM")
        ? { pixelSpacing: { ...image.pixelSpacing } }
        : {}),
      ...(image.frame ? { frame: image.frame } : {}),
      ...(image.valueOffset ? { valueOffset: image.valueOffset } : {}),
    },
  ]));
  return {
    format: PROTOCOL_FORMAT,
    schemaVersion: WORKSPACE_SCHEMA,
    name,
    roles: [...roles.values()],
    selections: workspace.selections.map((selection) => ({
      ...selection,
      units: "pixel",
    })),
    analyses: workspace.analyses.map(({ results: _results, ...analysis }) => ({
      ...analysis,
      images: analysis.images.map((id) => roles.get(id).id),
      reference: analysis.reference ? roles.get(analysis.reference).id : null,
    })),
  };
}

/**
 * Recomputes every analysis. images maps id to decoded images with
 * {id, name, width, height, data, pixelSpacing, unit}.
 */
export function computeWorkspace(workspace, images) {
  const selections = new Map(
    workspace.selections.map((selection) => [selection.id, selection]),
  );
  return {
    ...workspace,
    analyses: workspace.analyses.map((analysis) => ({
      ...analysis,
      results: encodeNumbers(runAnalysis(analysis, images, selections)),
    })),
  };
}

function isNumeric(value) {
  return value === null || value === "inf" || value === "-inf" ||
    typeof value === "number";
}

function numbersClose(expected, actual, rtol, atol) {
  const a = decodeNumber(expected);
  const b = decodeNumber(actual);
  if (Number.isNaN(a)) return Number.isNaN(b);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b;
  return Math.abs(b - a) <= Math.max(atol, rtol * Math.abs(a));
}

/** Lists [path, expected, actual] for values that differ beyond tolerance. */
export function compareResults(
  expected,
  actual,
  rtol = 1e-5,
  atol = 1e-5,
  path = "results",
) {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) {
      return [[`${path}.length`, expected.length, actual.length]];
    }
    return expected.flatMap((item, index) =>
      compareResults(item, actual[index], rtol, atol, `${path}[${index}]`)
    );
  }
  if (
    expected && actual && typeof expected === "object" &&
    typeof actual === "object"
  ) {
    const keys = [
      ...new Set([...Object.keys(expected), ...Object.keys(actual)]),
    ]
      .sort();
    return keys.flatMap((key) =>
      !(key in expected) || !(key in actual)
        ? [[`${path}.${key}`, expected[key], actual[key]]]
        : compareResults(
          expected[key],
          actual[key],
          rtol,
          atol,
          `${path}.${key}`,
        )
    );
  }
  if (isNumeric(expected) && isNumeric(actual)) {
    return numbersClose(expected, actual, rtol, atol)
      ? []
      : [[path, expected, actual]];
  }
  return expected === actual ? [] : [[path, expected, actual]];
}

export function compareWorkspaces(expected, actual, rtol = 1e-5, atol = 1e-5) {
  const byId = new Map(
    actual.analyses.map((analysis) => [analysis.id, analysis]),
  );
  return expected.analyses.flatMap((analysis) =>
    analysis.results
      ? compareResults(
        analysis.results,
        byId.get(analysis.id)?.results ?? null,
        rtol,
        atol,
        `analyses[${analysis.id}].results`,
      )
      : []
  );
}
