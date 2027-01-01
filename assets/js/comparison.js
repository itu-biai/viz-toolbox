import { checkCompatible } from "./analysis.js";

export function comparisonControls(state, active, draw, status) {
  const mode = document.querySelector("#compareMode");
  const partner = document.querySelector("#compareImage");
  const split = document.querySelector("#split");
  const badge = document.querySelector("#blinkLabel");
  let timer, alternate = false;
  const other = () => state.images.find((image) => image.id === partner.value);

  function update() {
    clearInterval(timer);
    alternate = false;
    if (!other() || state.viewer.mode === "grid") mode.value = "off";
    if (mode.value !== "off") {
      try {
        checkCompatible([active(), other()]);
      } catch (error) {
        status(error.message);
        mode.value = "off";
      }
    }
    partner.hidden = mode.value === "off";
    split.hidden = mode.value !== "split";
    badge.hidden = mode.value !== "blink";
    if (mode.value === "blink") {
      badge.textContent = active().name;
      timer = setInterval(() => {
        if (document.hidden) return;
        alternate = !alternate;
        badge.textContent = (alternate ? other() : active()).name;
        draw();
      }, 800);
    }
    draw();
  }
  function sync() {
    const previous = partner.value;
    const choices = state.images.filter((image) => image !== active());
    partner.replaceChildren(
      ...choices.map((image) => new Option(image.name, image.id)),
    );
    if (choices.some((image) => image.id === previous)) {
      partner.value = previous;
    } else if (choices.some((image) => image.id === state.referenceId)) {
      partner.value = state.referenceId;
    }
    mode.disabled = !choices.length || state.viewer.mode === "grid";
    update();
  }
  mode.onchange = partner.onchange = update;
  split.oninput = draw;
  function paint(ctx, tile) {
    if (mode.value === "off" || !other()) return;
    const x = tile.w * Number(split.value) / 100;
    if (mode.value === "blink" && !alternate) return;
    const { display, width, height } = other();
    ctx.save();
    if (mode.value === "split") {
      ctx.beginPath();
      ctx.rect(x, 0, tile.w - x, tile.h);
      ctx.clip();
    }
    ctx.drawImage(
      display,
      state.view.x,
      state.view.y,
      width * state.view.scale,
      height * state.view.scale,
    );
    ctx.restore();
    if (mode.value === "split") {
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - 1, 0, 2, tile.h);
    }
  }
  function visibleImage(image, x) {
    if (
      mode.value === "blink" && alternate ||
      mode.value === "split" && x >= Number(split.value) / 100
    ) return other() ?? image;
    return image;
  }
  return { sync, paint, visibleImage };
}

export function linkedStacks(images) {
  const stacks = images.filter((image) => image.loadFrame);
  if (
    stacks.length < 2 ||
    stacks.some((image) => image.frameCount !== stacks[0].frameCount)
  ) {
    throw new Error(
      "Linking requires at least two stacks with equal slice counts.",
    );
  }
  checkCompatible(stacks);
  return stacks;
}
