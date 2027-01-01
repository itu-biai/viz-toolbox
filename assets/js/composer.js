import { EXPORT_SCALE, figureGrid, savePng } from "./figure.js";

function addScale(canvas, image, mm) {
  const pixels = mm / image.pixelSpacing?.column;
  if (!(pixels > 0 && pixels <= canvas.width * .8)) {
    throw new Error(
      "Check image spacing and choose a scale shorter than 80% of each image width.",
    );
  }
  const ctx = canvas.getContext("2d");
  const unit = canvas.width / 320;
  ctx.save();
  ctx.scale(unit, unit);
  const y = canvas.height / unit - 12;
  ctx.font = "bold 11px system-ui";
  ctx.fillStyle = "rgba(0,0,0,.7)";
  ctx.fillRect(
    6,
    y - 20,
    Math.max(pixels / unit, ctx.measureText(mm + " mm").width) + 12,
    28,
  );
  ctx.fillStyle = "white";
  ctx.fillText(mm + " mm", 12, y - 5);
  ctx.fillRect(12, y, pixels / unit, 2);
  ctx.restore();
}

export function openComposer(
  state,
  annotate,
  differenceCanvases,
  drawColorbar,
) {
  if (!state.images.length) {
    throw new Error("Load images before composing a figure.");
  }
  const dialog = document.querySelector("#composer");
  const form = dialog.querySelector("form");
  const preview = dialog.querySelector(".proof");
  const list = dialog.querySelector(".captions");
  const download = dialog.querySelector("#saveFigure");
  const { columns, scale, inset, source } = form.elements;
  const differences = state.panels.filter((p) =>
    p.analysis.type === "difference" && p.status === "ok"
  );
  source.replaceChildren(
    new Option("Viewer images", ""),
    ...differences.map((p, i) =>
      new Option("Difference · " + p.analysis.label, i)
    ),
  );
  const focus =
    state.selections.find((s) => s.id === state.activeSelectionId) ??
      state.selections[0];
  inset.disabled = !focus;
  let items;
  function populate() {
    const panel = differences[source.value];
    const images = panel
      ? state.images.filter((image) => panel.analysis.images.includes(image.id))
      : state.images;
    items = images.map((image) => {
      const label = document.createElement("label");
      const enabled = document.createElement("input");
      enabled.type = "checkbox";
      enabled.checked = true;
      const caption = document.createElement("input");
      caption.className = "input";
      caption.value = image.name;
      caption.setAttribute("aria-label", "Caption for " + image.name);
      enabled.setAttribute("aria-label", "Include " + image.name);
      label.append(enabled, caption);
      return { image, label, enabled, caption };
    });
    list.replaceChildren(...items.map((item) => item.label));
  }
  function render() {
    download.disabled = true;
    try {
      const selected = items.filter((item) => item.enabled.checked);
      if (!selected.length) throw new Error("Include at least one image.");
      const { width, height } = selected[0].image;
      if (
        selected.some(({ image }) =>
          image.width * height !== image.height * width
        )
      ) throw new Error("Choose images with matching aspect ratios.");
      const n = Math.min(selected.length, Number(columns.value));
      const rows = Math.ceil(selected.length / n);
      const w = EXPORT_SCALE * (332 * n + 12),
        h = EXPORT_SCALE * (rows * (320 * height / width + 30) + 52);
      if (w * h > 64000000 || Math.max(w, h) > 16000) {
        throw new Error(
          "Choose fewer images or adjust columns for a smaller canvas.",
        );
      }
      const panel = differences[source.value];
      const diff = panel && differenceCanvases(panel);
      const tiles = selected.map(({ image, caption }) => {
        const display = diff?.maps.find((map) => map.image === image).canvas ??
          image.display;
        const canvas = annotate(
          { ...image, display },
          form.elements.outlines.checked ? state.selections : [],
          focus,
          Number(inset.value),
        );
        if (scale.valueAsNumber > 0) {
          addScale(canvas, image, scale.valueAsNumber);
        }
        return { canvas, caption: caption.value };
      });
      const canvas = figureGrid(tiles, {
        columns: n,
        footerHeight: diff ? 40 : 0,
        footer: diff
          ? (ctx, width) =>
            drawColorbar(ctx, Math.min(320, width), diff.scale, "#1e293b")
          : null,
      });
      preview.replaceChildren(canvas);
      download.disabled = false;
      download.onclick = async () => {
        try {
          await savePng(canvas, "figure.png");
          dialog.close();
        } catch (error) {
          preview.textContent = error.message;
        }
      };
    } catch (error) {
      preview.textContent = error.message;
    }
  }
  form.onchange = (event) => {
    if (event.target === source) populate();
    render();
  };
  form.onsubmit = (event) => event.preventDefault();
  populate();
  dialog.showModal();
  render();
}
