import { encodeNumbers, runAnalysis } from "./analysis.js";

const images = new Map();
const queue = new Map();
let busy = false;

function next() {
  if (busy || !queue.size) return;
  const [key, job] = queue.entries().next().value;
  queue.delete(key);
  busy = true;
  let message;
  try {
    const selections = new Map(job.selections.map((item) => [item.id, item]));
    const { maps, ...results } = runAnalysis(job.analysis, images, selections, {
      includeMaps: true,
    });
    message = {
      type: "result",
      key,
      token: job.token,
      results: encodeNumbers(results),
      maps,
    };
  } catch (error) {
    message = { type: "error", key, token: job.token, message: error.message };
  }
  self.postMessage(
    message,
    Object.values(message.maps ?? {}).map((map) => map.values.buffer),
  );
  busy = false;
  setTimeout(next, 0);
}

self.onmessage = ({ data }) => {
  if (data.type === "image") {
    images.set(data.image.id, data.image);
  } else if (data.type === "drop") {
    images.delete(data.id);
  } else if (data.type === "run") {
    const superseded = queue.get(data.key);
    if (superseded) {
      self.postMessage({
        type: "superseded",
        key: data.key,
        token: superseded.token,
      });
    }
    queue.set(data.key, data);
    setTimeout(next, 0);
  } else if (data.type === "cancel") {
    const cancelled = queue.get(data.key);
    if (cancelled) {
      queue.delete(data.key);
      self.postMessage({
        type: "superseded",
        key: data.key,
        token: cancelled.token,
      });
    }
  }
};
