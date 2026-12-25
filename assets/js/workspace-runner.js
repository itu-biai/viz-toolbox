import { encodeNumbers, runAnalysis } from "./analysis.js";

/**
 * Runs analyses in a worker that keeps one copy of each decoded image.
 * A newer run for the same key supersedes a queued one, and results for
 * superseded runs resolve to null so callers can discard them.
 */
export class AnalysisRunner {
  constructor(workerUrl) {
    this.pending = new Map();
    this.latest = new Map();
    this.nextToken = 1;
    this.images = new Map();
    this.worker = null;
    if (workerUrl && typeof Worker !== "undefined") {
      try {
        this.worker = new Worker(workerUrl);
        this.worker.onmessage = ({ data }) => this.receive(data);
        this.worker.onerror = (event) => {
          event.preventDefault?.();
          this.fallBack(event.message || "Analysis worker failed.");
        };
      } catch {
        this.worker = null;
      }
    }
  }

  fallBack(reason) {
    console.warn(`${reason} Running analyses on the main thread.`);
    this.worker = null;
    for (const [token, entry] of this.pending) {
      this.pending.delete(token);
      this.runLocally(entry.key, token, entry.job, entry.resolve);
    }
  }

  putImage(image) {
    const record = {
      id: image.id,
      name: image.name,
      width: image.width,
      height: image.height,
      data: image.data,
      channels: image.channels ?? null,
      pixelSpacing: image.pixelSpacing,
      unit: image.unit,
    };
    this.images.set(image.id, record);
    this.worker?.postMessage({
      type: "image",
      image: record,
    });
  }

  dropImage(id) {
    this.images.delete(id);
    this.worker?.postMessage({ type: "drop", id });
  }

  run(key, analysis, selections) {
    const token = this.nextToken++;
    this.latest.set(key, token);
    const job = {
      analysis: structuredClone(analysis),
      selections: structuredClone(selections),
    };
    return new Promise((resolve) => {
      if (this.worker) {
        this.pending.set(token, { key, job, resolve });
        this.worker.postMessage({ type: "run", key, token, ...job });
      } else {
        this.runLocally(key, token, job, resolve);
      }
    });
  }

  runLocally(key, token, job, resolve) {
    setTimeout(() => {
      if (this.latest.get(key) !== token) return resolve(null);
      const selections = new Map(job.selections.map((item) => [item.id, item]));
      const { maps, ...results } = runAnalysis(
        job.analysis,
        this.images,
        selections,
        { includeMaps: true },
      );
      resolve({ ...encodeNumbers(results), ...(maps ? { maps } : {}) });
    }, 0);
  }

  cancel(key) {
    this.latest.delete(key);
    this.worker?.postMessage({ type: "cancel", key });
  }

  isCurrent(key, token) {
    return this.latest.get(key) === token;
  }

  receive(message) {
    const entry = this.pending.get(message.token);
    if (!entry) return;
    this.pending.delete(message.token);
    const current = this.latest.get(message.key) === message.token;
    if (message.type === "result" && current) {
      entry.resolve({
        ...message.results,
        ...(message.maps ? { maps: message.maps } : {}),
      });
    } else if (message.type === "error" && current) {
      entry.resolve({ status: "invalid", message: message.message });
    } else entry.resolve(null);
  }
}
