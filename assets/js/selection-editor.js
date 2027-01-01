export function selectionHistory(state, refresh) {
  const past = [], future = [];
  const undo = document.querySelector("#undo");
  const redo = document.querySelector("#redo");

  function snapshot() {
    return structuredClone({
      selections: state.selections,
      active: state.activeSelectionId,
      bindings: new Map(
        state.panels.map(({ analysis }) => [analysis.id, analysis.selections]),
      ),
    });
  }

  function sync() {
    undo.disabled = !past.length;
    redo.disabled = !future.length;
  }

  function restore(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    const previous = from.pop();
    state.selections = previous.selections;
    state.activeSelectionId = previous.active;
    const ids = new Set(state.selections.map((item) => item.id));
    for (const { analysis } of state.panels) {
      if (previous.bindings.has(analysis.id)) {
        analysis.selections = previous.bindings.get(analysis.id);
      } else {
        for (const [role, value] of Object.entries(analysis.selections)) {
          analysis.selections[role] = Array.isArray(value)
            ? value.filter((id) => ids.has(id))
            : ids.has(value)
            ? value
            : null;
        }
      }
    }
    sync();
    refresh();
  }
  undo.onclick = () => restore(past, future);
  redo.onclick = () => restore(future, past);
  sync();
  return {
    record() {
      past.push(snapshot());
      if (past.length > 50) past.shift();
      future.length = 0;
      sync();
    },
    reset() {
      past.length = future.length = 0;
      sync();
    },
  };
}

export function geometryEditor(selection, apply) {
  const form = document.createElement("form");
  form.className = "geometry-editor";
  const fields = selection.shape === "line"
    ? ["x0", "y0", "x1", "y1"]
    : selection.shape === "polygon"
    ? selection.points.flatMap((_, i) => ["x" + i, "y" + i])
    : ["x", "y", "w", "h"];
  for (const [i, key] of fields.entries()) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.className = "input";
    input.type = "number";
    input.step = "any";
    input.required = true;
    if (key === "w" || key === "h") input.min = "1";
    input.name = key;
    input.value = selection.points?.[Math.floor(i / 2)]?.[i % 2] ??
      selection[key];
    label.append(key, input);
    form.append(label);
  }
  const button = document.createElement("button");
  button.className = "btn";
  button.textContent = "Apply pixels";
  form.append(button);
  form.onsubmit = (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const values = Object.fromEntries(
      fields.map((key) => [key, Number(data.get(key))]),
    );
    apply(
      selection.shape === "polygon"
        ? {
          points: selection.points.map((
            _,
            i,
          ) => [values["x" + i], values["y" + i]]),
        }
        : values,
    );
  };
  return form;
}
