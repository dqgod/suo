import { expect, test } from "playwright/test";
import { fixtureConfig, installMockBridge } from "./bridge.mjs";

// Read the composited frame, including shadows and transparent pixels. Keep
// the arc's antialiased boundary out of the fully transparent sample.
async function corners(page) {
  const png = await page.screenshot({ omitBackground: true });
  return page.evaluate(async data => {
    const frame = await createImageBitmap(await (await fetch(data)).blob());
    const { width, height } = frame;
    const ctx = new OffscreenCanvas(width, height).getContext("2d");
    ctx.drawImage(frame, 0, 0);
    frame.close();
    const outside = [], inside = [];
    for (const x of [0, width - 18]) for (const y of [0, height - 18]) {
      const { data } = ctx.getImageData(x, y, 18, 18);
      for (let i = 0; i < 18; i++) for (let j = 0; j < 18; j++) {
        const k = 4 * ((y ? 17 - j : j) * 18 + (x ? 17 - i : i));
        if (Math.hypot(17 - i, 17 - j) > 18) outside.push(data[k + 3]);
        if (i === 6 && j === 6) inside.push([...data.slice(k, k + 4)]);
      }
    }
    return { maxAlpha: Math.max(...outside), inside };
  }, "data:image/png;base64," + png.toString("base64"));
}

test("settings shadow stays inside the 18px frame", async ({ page }) => {
  const config = fixtureConfig();
  config.settingsTheme.theme = "paper";
  await installMockBridge(page, { config });
  await page.goto("/");
  await expect(page.locator(".settings-stage")).toHaveCSS("border-radius", "18px");
  await expect(page.locator(".settings-stage")).toHaveCSS("--settings-shadow-opacity", "0.3");
  expect((await corners(page)).maxAlpha).toBe(0);
});

test("compact black launcher keeps clear corners and a black inner edge", async ({ page }) => {
  const config = fixtureConfig();
  config.launcher.compactWhenEmpty = true;
  config.launcherTheme.theme = "custom:launcher-test";
  Object.assign(config.launcherTheme.customThemes[0], {
    windowBackground: "#000000", windowBorder: "#000000", searchBackground: "#000000",
    searchBorderStyle: "none", blurPx: 18, shadowPercent: 45,
  });
  await page.setViewportSize({ width: 720, height: 74 });
  await installMockBridge(page, { config, windowLabel: "main" });
  await page.goto("/");
  await expect(page.locator(".launcher.compact-empty")).toHaveCSS("--launcher-window-shadow-opacity", "0.45");
  const { maxAlpha, inside } = await corners(page);
  expect(maxAlpha).toBe(0);
  for (const rgba of inside) expect(rgba).toEqual([0, 0, 0, 255]);
});

test("hotkey recovery updates the footer without rerunning the query", async ({ page }) => {
  await installMockBridge(page, { windowLabel: "main" });
  await page.goto("/");
  const status = page.locator(".hotkey");
  await expect(status).toContainText("已就绪");
  const searches = () => page.evaluate(() => window.__suoMock.calls.filter(c => c.command === "search_launcher").length);
  const before = await searches();
  await page.evaluate(() => window.__suoMock.emit("hotkey-status-changed", "Alt + Space 注册失败，正在自动重试"));
  await expect(status).toHaveClass(/failed/);
  await page.evaluate(() => window.__suoMock.emit("hotkey-status-changed", "Alt + Space 已就绪"));
  await expect(status).toHaveText("Alt + Space 已就绪");
  await expect(status).not.toHaveClass(/failed/);
  expect(await searches()).toBe(before);
});
