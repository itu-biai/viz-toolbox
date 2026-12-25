import { decodePng16, decodeTiff } from "../assets/js/decoder.js";
import {
  decodeDicomFrame,
  parseDicom,
  seriesInfo,
  sortSeries,
} from "../assets/js/dicom.js";
import { sha256 } from "../assets/js/provenance.js";
import { seriesHash } from "../assets/js/workspace-model.js";

export const PARITY_DIR = new URL("./fixtures/parity/", import.meta.url);
const SEARCH = [
  PARITY_DIR,
  new URL("./fixtures/dicom/", import.meta.url),
  new URL("./fixtures/dicom/series/", import.meta.url),
];

async function readVerified(name, hash) {
  for (const directory of SEARCH) {
    let bytes;
    try {
      bytes = await Deno.readFile(new URL(name, directory));
    } catch {
      continue;
    }
    if ((await sha256(new Blob([bytes]))) === hash) return bytes;
  }
  throw new Error(`${name} with the recorded hash was not found.`);
}

async function decodeRecord(record) {
  if (record.sources) {
    const entries = [];
    for (const source of record.sources) {
      const parsed = await parseDicom(
        await readVerified(source.name, source.sha256),
      );
      entries.push({ name: source.name, parsed, info: seriesInfo(parsed) });
    }
    const ordered = sortSeries(entries).map((entry) => entry.name);
    if (ordered.join() !== record.sources.map((source) => source.name).join()) {
      throw new Error(`${record.name} sorts as ${ordered}.`);
    }
    if (
      (await seriesHash(record.sources.map((source) => source.sha256))) !==
        record.sha256
    ) {
      throw new Error(`${record.name} series hash differs.`);
    }
    return decodeDicomFrame(entries[record.frame ?? 0].parsed, 0);
  }
  const bytes = await readVerified(record.name, record.sha256);
  if (record.name.endsWith(".png")) return await decodePng16(bytes);
  if (record.name.endsWith(".dcm")) {
    return decodeDicomFrame(await parseDicom(bytes), record.frame ?? 0);
  }
  return decodeTiff(bytes);
}

/** Decode the workspace's images with the browser decoders and verify their hashes. */
export async function loadParityImages(workspace) {
  const images = new Map();
  for (const record of workspace.images) {
    const decoded = await decodeRecord(record);
    const spacing = decoded.meta.pixelSpacing;
    images.set(record.id, {
      id: record.id,
      name: record.name,
      width: decoded.width,
      height: decoded.height,
      data: decoded.data,
      unit: decoded.meta.unit ?? null,
      pixelSpacing: spacing
        ? { row: spacing.dy, column: spacing.dx }
        : record.pixelSpacing ?? null,
    });
  }
  return images;
}
