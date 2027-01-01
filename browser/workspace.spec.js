const { test, expect } = require("@playwright/test");
const path = require("node:path");
const origin = "https://viz.test";
test.beforeEach(async ({ page }) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    await route.fulfill({
      path: path.join(
        "public",
        url.pathname === "/" ? "index.html" : url.pathname,
      ),
    });
  });
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(origin);
});
const state = (page) =>
  page.evaluate(() => globalThis.vizWorkspace.buildWorkspace());
async function load(page) {
  await page.locator("#loadExamples").click();
  await expect(page.locator("#imageList li")).toHaveCount(6);
}
async function draw(page) {
  await page.locator('[data-tool="rect"]').click();
  const { x, y, width, height } = await page.locator("#viewer").boundingBox();
  await page.mouse.move(x + width * .35, y + height * .4);
  await page.mouse.down();
  await page.mouse.move(x + width * .65, y + height * .6);
  await page.mouse.up();
  await expect(page.locator("#selectionList .geometry-editor")).toBeVisible();
}
test("selection editing and history restore bindings", async ({ page }) => {
  await load(page);
  await draw(page);
  await page.getByText("+ PSNR / SSIM", { exact: true }).click();
  await page.locator(".geometry-editor [name=w]").fill("31");
  await page.getByText("Apply pixels").click();
  await expect(page.locator(".status-pill")).toHaveText("current");
  expect((await state(page)).selections[0].w).toBe(31);
  await page.locator("#undo").click();
  expect((await state(page)).selections[0].w).not.toBe(31);
  await page.locator("#redo").click();
  expect((await state(page)).selections[0].w).toBe(31);
  await page.locator("#selectionList .icon-btn-danger").click();
  await page.locator("#undo").click();
  const w = await state(page);
  expect(w.analyses[0].selections.roi).toBe(w.selections[0].id);
  await page.locator('[title="Remove BM3D.png"]').click();
  await expect(page.locator(".status-pill")).toHaveText("current");
  const a = (await state(page)).analyses[0];
  expect(Object.keys(a.results.perImage).sort()).toEqual(a.images.sort());
});
test("manual spacing survives export and reload, private tab stays empty", async ({ page }) => {
  await page.locator("#imageInput").setInputFiles(
    "tests/fixtures/parity/smooth.tif",
  );
  for (const [axis, value] of [["row", "0.7"], ["column", "0.8"]]) {
    const input = page.locator("#imageList [placeholder=" + axis + "]");
    await input.fill(value);
    await input.blur();
  }
  const download = page.waitForEvent("download");
  await page.locator("#exportProtocol").click();
  const protocol = JSON.parse(
    require("node:fs").readFileSync(await (await download).path()),
  );
  expect(protocol.roles[0].pixelSpacing).toEqual({ row: .7, column: .8 });
  await draw(page);
  await page.getByText("+ Noise power spectrum", { exact: true }).click();
  for (const axis of ["row", "column"]) {
    const input = page.locator("#panels [placeholder=" + axis + "]");
    await input.fill("0.9");
    await input.blur();
  }
  expect((await state(page)).analyses[0].parameters.pixelSpacing).toEqual({
    row: .9,
    column: .9,
  });
  await page.waitForTimeout(2300);
  await page.goto(origin + "/?private");
  await load(page);
  await page.reload();
  await expect(page.locator("#storage")).toContainText("Private");
  expect((await state(page)).images).toHaveLength(0);
  await page.goto(origin);
  await expect(page.locator("#imageList li")).toHaveCount(1);
  expect((await state(page)).images[0].pixelSpacing).toEqual({
    row: .7,
    column: .8,
  });
});

test("split, blink and print figure", async ({ page }) => {
  await load(page);
  const canvas = page.locator("#viewer");
  const original = await canvas.evaluate((c) => c.toDataURL());
  await page.selectOption("#compareMode", "split");
  await expect(page.locator("#split")).toBeVisible();
  expect(await canvas.evaluate((c) => c.toDataURL()) === original).toBe(false);
  await page.selectOption("#compareMode", "blink");
  await expect(page.locator("#blinkLabel")).toHaveText("BM3D.png");
  await page.selectOption("#compareMode", "off");
  await page.locator("#compose").click();
  await page.locator(".captions input.input").first().fill("Reference");
  await page.selectOption("[name=columns]", "3");
  await expect(page.locator(".proof canvas")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.locator("#saveFigure").click();
  expect((await download).suggestedFilename()).toBe("figure.png");
});
test("linked DICOM frames follow the slider", async ({ page }) => {
  const buffer = require("node:fs").readFileSync(
    "tests/fixtures/dicom/enhanced_ct.dcm",
  );
  await page.locator("#imageInput").setInputFiles(
    ["a.dcm", "b.dcm"].map((name) => ({
      name,
      mimeType: "application/dicom",
      buffer,
    })),
  );
  await page.locator("#linkSlices").check();
  await page.locator("#frameSlider").press("End");
  expect((await state(page)).images.map((i) => i.frame)).toEqual([2, 2]);
});

test("volume export preserves the displayed slice", async ({ page }) => {
  await page.locator("#imageInput").setInputFiles(
    "tests/fixtures/dicom/enhanced_ct.dcm",
  );
  await expect(page.locator("#imageList li")).toHaveCount(1);
  await page.getByText("+ Histogram and statistics", { exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByText("All slices CSV").click();
  const csv = require("node:fs").readFileSync(
    await (await download).path(),
    "utf8",
  );
  for (const frame of [0, 1, 2]) expect(csv).toContain(frame + ",img1,mean,");
  expect((await state(page)).images[0].frame).toBe(1);
});

test("masked histogram and edge transfer curve export", async ({ page }) => {
  await page.locator("#imageInput").setInputFiles([
    "tests/fixtures/parity/smooth.tif",
    "tests/fixtures/parity/integer.png",
  ]);
  await expect(page.locator("#imageList li")).toHaveCount(2);
  await page.getByText("+ Mask statistics", { exact: true }).click();
  await expect(page.locator(".status-pill")).toHaveText("current");
  await draw(page);
  await page.getByText("+ Edge MTF / disk TTF", { exact: true }).click();
  await page.locator(".analysis").last().getByLabel("Frequency").selectOption(
    "pixel",
  );
  await expect(page.locator(".status-pill").last()).toHaveText("current");
  const download = page.waitForEvent("download");
  await page.getByText("Curve CSV").click();
  expect(require("node:fs").readFileSync(await (await download).path(), "utf8"))
    .toContain("cycles/pixel,MTF");
});

test("private sharing replaces names and cancellation leaves clipboard alone", async ({ page }) => {
  await page.goto(origin + "/?private");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: (link) => globalThis.copied = link },
    })
  );
  await page.locator("#imageInput").setInputFiles(
    "tests/fixtures/parity/smooth.tif",
  );
  await expect(page.locator("#imageList li")).toHaveCount(1);
  await page.locator("#copyLink").click();
  await page.getByText("Cancel", { exact: true }).click();
  expect(await page.evaluate(() => globalThis.copied)).toBeUndefined();
  await page.locator("#copyLink").click();
  await page.locator('#shareOptions [value="replace"]').click();
  await expect(page.locator("#status")).toContainText("Link copied");
  const link = await page.evaluate(() => globalThis.copied);
  expect(link).toContain("?private#w=");
  await page.goto(origin + "/");
  await page.goto(link);
  await expect(page.locator("#status")).toContainText("Image 1");
  await expect(page.locator("#status")).not.toContainText("smooth.tif");
});
