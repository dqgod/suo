import { test, expect } from "playwright/test";
import { fixtureConfig, installMockBridge, launcherSkin } from "./bridge.mjs";

const searchResults = [
  { id: "folder", kind: "directory", title: "WeiXin", subtitle: "D:/Pictures/WeiXin", badge: "文件夹" },
  { id: "app", kind: "app", title: "微信", subtitle: "C:/ProgramData/Microsoft/Windows/Start Menu/Programs/微信/微信.lnk", badge: "应用" },
].map(result => ({ ...result, iconDataUrl: "", resultImageDataUrl: "", score: 1, action: { type: "copyText", text: result.title } }));

for (const theme of ["custom:midnight-copy", "black"]) {
  test(`launcher result alignment stays horizontal in narrow windows: ${theme}`, async ({ page }, testInfo) => {
    const config = fixtureConfig();
    config.launcherTheme.theme = theme;
    config.launcherTheme.customThemes = [launcherSkin("midnight-copy", "午夜 副本")];
    await page.setViewportSize({ width: 600, height: 520 });
    await installMockBridge(page, { config, windowLabel: "main", searchResults });
    await page.goto("/");
    await page.locator(".search-box input").fill("weixin");
    await expect(page.getByRole("option")).toHaveCount(2);
    for (const width of [600, 620, 621, 480, 256, 720]) {
      await page.setViewportSize({ width, height: 520 });
      for (const row of await page.getByRole("option").all()) {
        const icon = await row.locator(".result-icon").boundingBox();
        const copy = await row.locator(".result-copy").boundingBox();
        expect(copy.x, `text stays beside icon at ${width}px`).toBeGreaterThanOrEqual(icon.x + icon.width);
        expect(Math.abs(copy.y + copy.height / 2 - icon.y - icon.height / 2), `vertical alignment at ${width}px`).toBeLessThan(1);
        expect(copy.width).toBeGreaterThan(32);
        expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await page.locator(".search-box input").press("ArrowDown");
      const selected = page.getByRole("option", { selected: true });
      const hint = await selected.locator("kbd").boundingBox();
      const copy = await selected.locator(".result-copy").boundingBox();
      expect(hint.x).toBeGreaterThanOrEqual(copy.x + copy.width);
      if (width === 600) await page.screenshot({ path: testInfo.outputPath("launcher-600px.png") });
    }
  });
}

test("oversized launcher icons leave readable text in the narrowest window", async ({ page }) => {
  const config = fixtureConfig();
  config.launcherTheme.theme = "custom:large-icons";
  config.launcherTheme.customThemes = [{ ...launcherSkin("large-icons", "Large icons"), iconSizePx: 255 }];
  await page.setViewportSize({ width: 256, height: 520 });
  await installMockBridge(page, { config, windowLabel: "main", searchResults });
  await page.goto("/");
  await page.locator(".search-box input").fill("weixin");
  await expect(page.getByRole("option")).toHaveCount(2);
  for (const row of await page.getByRole("option").all()) {
    const icon = await row.locator(".result-icon").boundingBox();
    const copy = await row.locator(".result-copy").boundingBox();
    expect(Math.abs(icon.width - icon.height)).toBeLessThan(1);
    expect(copy.x).toBeGreaterThanOrEqual(icon.x + icon.width);
    expect(copy.width).toBeGreaterThan(32);
    expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

for (const [theme, width] of [["black", 560], ["midnight", 720]]) {
  test(`compact empty launcher fits its native height without a scrollbar: ${theme}`, async ({ page }, testInfo) => {
    const config = fixtureConfig();
    config.launcher.compactWhenEmpty = true;
    config.launcherTheme.theme = theme;
    await page.setViewportSize({ width, height: 74 });
    await installMockBridge(page, { config, windowLabel: "main", searchResults });
    await page.goto("/");
    const launcher = page.locator(".launcher");
    await expect(launcher).toHaveClass(/compact-empty/);
    expect(await launcher.evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight }))).toEqual({ scroll: 72, client: 72 });
    await expect(launcher).toHaveCSS("--launcher-width", `${width}px`);
    await expect(launcher).toHaveCSS("--launcher-search-width", `${width}px`);
    await expect(page.locator(".results")).toHaveCount(0);
    const input = page.locator(".search-box input");
    const inputBox = await input.boundingBox();
    expect(inputBox.y).toBeGreaterThanOrEqual(0);
    expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(74);
    if (theme === "black") await page.screenshot({ path: testInfo.outputPath("minimal-black-compact-560px.png") });
    await page.setViewportSize({ width, height: 520 });
    await input.fill("weixin");
    await expect(page.getByRole("option")).toHaveCount(2);
    await expect(launcher).not.toHaveClass(/compact-empty/);
    await input.fill("");
    await expect(launcher).toHaveClass(/compact-empty/);
    await page.setViewportSize({ width, height: 74 });
    expect(await launcher.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    if (theme === "black") {
      await page.evaluate(() => {
        const next = window.__suoMock.config;
        next.launcher.windowWidthPx = 840;
        window.__suoMock.emit("app-config-updated", next);
      });
      await expect(launcher).toHaveCSS("--launcher-width", "840px");
      await expect(launcher).toHaveCSS("--launcher-search-width", "840px");
    }
  });
}

for (const [borderStyle, height] of [["solid", 338], ["none", 330]]) {
  test(`compact launcher fits large text and visible inner/outer borders: ${borderStyle}`, async ({ page }) => {
    const config = fixtureConfig();
    config.launcher.compactWhenEmpty = true;
    config.launcherTheme.theme = "custom:large-search";
    config.launcherTheme.customThemes = [{
      ...launcherSkin("large-search", "Large search text"), searchFontSizePx: 255,
      windowBorderWidthPx: 4, searchBorderWidthPx: 4, searchBorderStyle: borderStyle,
    }];
    // These are the corresponding native compact heights, including borders.
    await page.setViewportSize({ width: 720, height });
    await installMockBridge(page, { config, windowLabel: "main" });
    await page.goto("/");
    const launcher = page.locator(".launcher");
    await expect(launcher).toHaveClass(/compact-empty/);
    expect(await launcher.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    const input = await page.locator(".search-box input").boundingBox();
    expect(input.height).toBeGreaterThanOrEqual(255 * 1.15 + 8);
    expect(input.y).toBeGreaterThanOrEqual(4);
    expect(input.y + input.height).toBeLessThanOrEqual(height - 4);
  });
}

test("first result remains clickable at the minimum expanded height", async ({page}) => {
  const config = fixtureConfig();
  config.launcher.windowHeightPx = 160;
  await page.setViewportSize({ width: 720, height: 160 });
  await installMockBridge(page, {config, windowLabel: "main", searchResults});
  await page.goto("/");
  await page.locator(".search-box input").fill("weixin");
  const first = page.getByRole("option").first();
  await first.click({trial: true});
  const rect = await first.boundingBox();
  expect(rect.y + rect.height).toBeLessThanOrEqual(160);
  await expect(page.locator(".launcher > footer")).toBeHidden();
  await page.setViewportSize({width: 720, height: 520});
  await expect(page.locator(".launcher > footer")).toBeVisible();
});

test("catalog updates never rerun an immediate script, clearing restores focus", async ({page}) => {
  await installMockBridge(page, {windowLabel:"main"});
  await page.goto("/");
  const input = page.locator(".search-box input");
  await input.fill("sample hello");
  await expect.poll(() => page.evaluate(() => window.__suoMock.calls.filter(c =>
    c.command === "search_launcher" && c.args.query === "sample hello").length)).toBe(1);
  await page.evaluate(() => window.__suoMock.emit("application-catalog-updated"));
  await page.getByRole("button", {name:"清空搜索"}).click();
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => window.__suoMock.calls.filter(c =>
    c.command === "search_launcher" && c.args.query === "sample hello").length)).toBe(1);
});

test("a delayed activation cannot replace results from newer input", async ({page}) => {
  const item = {id:"sample", kind:"script", title:"Sample", subtitle:"", badge:"", action:{type:"runScript", commandId:"sample-script", args:[]}};
  await installMockBridge(page, {windowLabel:"main",searchResults:[item]});
  await page.goto("/");
  await page.evaluate(() => {
    window.__suoMock.activation = new Promise(resolve => { window.finishActivation = resolve; });
  });
  const input = page.locator(".search-box input");
  await input.fill("sample");
  await page.getByRole("option").click();
  await input.fill("changed");
  await page.evaluate(() => window.finishActivation({title:"stale", id:"stale", kind:"script", action:{type:"none"}}));
  await expect(page.getByText("stale")).toHaveCount(0);
  await expect(input).toHaveValue("changed");
});

test("simple black is a 720 by 74 compact search field that expands on input", async ({page}, info) => {
  const config = fixtureConfig();
  config.launcher.compactWhenEmpty = true;
  config.launcherTheme = {theme:"simple", accentColor:"#707070", customThemes:[]};
  await page.setViewportSize({width:720, height:74});
  await installMockBridge(page, {config, windowLabel:"main", searchResults});
  await page.goto("/");
  const box = page.locator(".search-box");
  await expect(page.locator(".launcher")).toHaveClass(/compact-empty/);
  await expect(box).toHaveCSS("border-top-width", "3px");
  await expect(box).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(box.locator("input")).toHaveCSS("font-size", "24px");
  await expect(box.locator(".brand-button")).toBeHidden();
  await expect(box.locator(".search-icon")).toBeHidden();
  expect(await box.boundingBox()).toEqual({x:10,y:9,width:700,height:56});
  await expect(page.locator(".launcher")).toHaveCSS("border-top-width", "0px");
  const png = await page.screenshot({path:info.outputPath("simple.png"), omitBackground:true});
  const alpha = await page.evaluate(async data => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return [[0,0], [0,73], [719,0], [719,73], [360,0]].map(([x,y]) => ctx.getImageData(x,y,1,1).data[3]);
  }, png.toString("base64"));
  expect(alpha).toEqual([0, 0, 0, 0, 255]);
  await page.setViewportSize({width:720, height:520});
  await box.locator("input").fill("weixin");
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(page.locator(".launcher > footer")).toBeHidden();
  await expect(page.locator(".provider-row")).toBeHidden();
});
