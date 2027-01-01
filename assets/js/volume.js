import { AnalysisRunner } from "./workspace-runner.js";

export async function measureSlices(
  workerUrl,
  sources,
  analysis,
  selections,
  progress,
) {
  const count = sources[0].frameCount;
  if (
    !sources.every((image) => image.loadFrame && image.frameCount === count)
  ) {
    throw new Error(
      "All bound images must be stacks with the same number of slices.",
    );
  }
  const runner = new AnalysisRunner(workerUrl);
  const rows = [];
  try {
    for (let frame = 0; frame < count; frame++) {
      if (!progress(frame, count)) return null;
      for (const source of sources) {
        const { data, meta, width, height } = source.loadFrame(frame);
        if (source.valueOffset) {
          for (let i = 0; i < data.length; i++) data[i] += source.valueOffset;
        }
        runner.putImage({
          ...source,
          width,
          height,
          data,
          unit: meta.unit,
          pixelSpacing: meta.pixelSpacing
            ? { row: meta.pixelSpacing.dy, column: meta.pixelSpacing.dx }
            : source.pixelSpacing,
        });
      }
      const results = await runner.run("volume", analysis, selections);
      if (results.status !== "ok") {
        rows.push([frame, "", "status", results.message]);
        continue;
      }
      const groups = Object.entries(results.perImage ?? {});
      if (results.pooled) groups.push(["pooled", results.pooled]);
      if (results.summary) groups.push(["summary", results.summary]);
      for (const [id, values] of groups) {
        for (const [metric, value] of Object.entries(values)) {
          if (value === null || typeof value !== "object") {
            rows.push([frame, id, metric, value]);
          }
        }
      }
    }
    return rows;
  } finally {
    runner.worker?.terminate();
  }
}
