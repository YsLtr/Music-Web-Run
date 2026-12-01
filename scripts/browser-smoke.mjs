import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";

const baseURL = process.env.ROXY_URL || "http://127.0.0.1:8090";
const outputDir = process.env.ROXY_SHOTS || "/tmp/roxy-shots";
const executablePath = process.env.ROXY_BROWSER || "/usr/bin/brave-origin";

await mkdir(outputDir, { recursive: true });

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
  ],
});

const page = await browser.newPage({
  viewport: { width: 1847, height: 917 },
  deviceScaleFactor: 1,
});

const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") {
    consoleErrors.push(message.text());
  }
});
page.on("pageerror", (error) => consoleErrors.push(error.message));

const report = {};

await page.goto(baseURL, { waitUntil: "networkidle" });
await page.locator(".track-row").first().waitFor();
await page.screenshot({ path: `${outputDir}/01-library.png` });
report.library = await page.evaluate(() => ({
  rows: document.querySelectorAll(".track-row").length,
  accent: getComputedStyle(document.querySelector(".app-shell")).getPropertyValue("--accent"),
}));

await page.locator(".track-row").nth(1).click();
await page.waitForFunction(() => {
  const audio = document.querySelector("audio");
  return Boolean(audio && !audio.paused && audio.currentTime > 0.25);
});
await page.waitForTimeout(450);
await page.screenshot({ path: `${outputDir}/02-library-playing.png` });
report.playing = await page.evaluate(() => {
  const record = document.querySelector(".vinyl-float")?.getBoundingClientRect();
  const button = document.querySelector(".vinyl-button")?.getBoundingClientRect();
  const progress = document.querySelector(".vertical-progress")?.getBoundingClientRect();
  const list = document.querySelector(".track-list")?.getBoundingClientRect();
  const audio = document.querySelector("audio");
  return {
    rail: document.querySelector(".rail-now")?.innerText,
    audio: audio ? { paused: audio.paused, time: audio.currentTime, duration: audio.duration } : null,
    record: record?.toJSON(),
    button: button?.toJSON(),
    progress: progress?.toJSON(),
    list: list?.toJSON(),
    listPadding: document.querySelector(".track-list")
      ? getComputedStyle(document.querySelector(".track-list")).paddingLeft
      : null,
    accent: getComputedStyle(document.querySelector(".app-shell")).getPropertyValue("--accent"),
  };
});

const recordButton = page.locator(".vinyl-button");
const buttonBox = await recordButton.boundingBox();
const railEdge = await page.evaluate(() =>
  document.querySelector(".transport-rail")?.getBoundingClientRect().right || 0,
);
if (buttonBox) {
  await page.mouse.move(railEdge + 20, buttonBox.y + buttonBox.height / 2);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${outputDir}/03-library-hover.png` });
  report.hover = await page.evaluate(() => ({
    appClass: document.querySelector(".app-shell")?.className,
    button: document.querySelector(".vinyl-button")?.getBoundingClientRect().toJSON(),
    listPadding: getComputedStyle(document.querySelector(".track-list")).paddingLeft,
  }));
  await page.mouse.click(railEdge + 20, buttonBox.y + buttonBox.height / 2);
}

await page.locator(".lyrics-view").waitFor();
await page.waitForTimeout(900);
await page.screenshot({ path: `${outputDir}/04-lyrics.png` });
report.lyrics = await page.evaluate(() => {
  const canvas = document.querySelector(".cava-stage canvas");
  let painted = 0;
  if (canvas) {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 4) painted += 1;
    }
  }
  const surface = document.querySelector(".cava-surface");
  const blur = document.querySelector(".cava-blur");
  return {
    title: document.querySelector(".lyrics-meta h1")?.innerText,
    lyricCount: document.querySelectorAll(".lyric-line").length,
    cavaPaintedPixels: painted,
    cavaBackdrop: blur ? getComputedStyle(blur).backdropFilter : null,
    cavaAngle: surface ? getComputedStyle(surface).transform : null,
    surfaceClass: surface?.className,
    surfaceRect: surface?.getBoundingClientRect().toJSON(),
    vinylText: document.querySelector(".vinyl-button")?.innerText || "",
    vinylEdgeLabels: document.querySelectorAll(".vinyl-edge-label").length,
    lyricUserSelect: document.querySelector(".lyric-line")
      ? getComputedStyle(document.querySelector(".lyric-line")).userSelect
      : null,
  };
});

const firstLyric = await page.locator(".lyric-line").first().boundingBox();
if (firstLyric) {
  await page.mouse.move(firstLyric.x + 80, firstLyric.y + firstLyric.height / 2);
  await page.mouse.down();
  await page.mouse.move(firstLyric.x + 250, firstLyric.y + firstLyric.height / 2, { steps: 6 });
  await page.mouse.up();
  report.selection = await page.evaluate(() => window.getSelection()?.toString() || "");
}

const cavaPoints = await page.evaluate(() => {
  const surface = document.querySelector(".cava-surface");
  const lyrics = document.querySelector(".lyrics-view");
  if (!surface || !lyrics) {
    return null;
  }
  const bounds = surface.getBoundingClientRect();
  const clip = lyrics.getBoundingClientRect();
  const left = Math.max(bounds.left, clip.left, 0);
  const right = Math.min(bounds.right, clip.right, window.innerWidth);
  const points = [];
  for (let y = Math.max(0, bounds.top) + 4; y < Math.min(window.innerHeight, bounds.bottom); y += 8) {
    for (let x = Math.max(0, bounds.left) + 4; x < Math.min(window.innerWidth, bounds.right); x += 8) {
      const element = document.elementFromPoint(x, y);
      if (element?.closest(".cava-surface") === surface) {
        points.push({ x, y, position: (x - left) / Math.max(right - left, 1) });
      }
    }
  }
  const rightPoint = points.filter((point) => point.position > 0.9).sort((a, b) => b.position - a.position)[0];
  const leftPoint = points.filter((point) => point.position < 0.1).sort((a, b) => a.position - b.position)[0];
  return rightPoint && leftPoint ? { left: leftPoint, right: rightPoint } : null;
});

const canvasAlpha = () =>
  page.evaluate(() => {
    const canvas = document.querySelector(".cava-stage canvas");
    if (!canvas) {
      return { left: 0, right: 0 };
    }
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let left = 0;
    let right = 0;
    for (let y = 0; y < canvas.height; y += 2) {
      for (let x = 0; x < canvas.width; x += 2) {
        const alpha = pixels[(y * canvas.width + x) * 4 + 3];
        if (x < canvas.width * 0.3) {
          left += alpha;
        } else if (x > canvas.width * 0.7) {
          right += alpha;
        }
      }
    }
    return { left, right };
  });

if (cavaPoints) {
  const { left, right } = cavaPoints;
  const middle = {
    x: (left.x + right.x) / 2,
    y: (left.y + right.y) / 2,
  };
  const beforeAlpha = await canvasAlpha();
  const beforeBounds = await page.evaluate(() =>
    document.querySelector(".cava-surface")?.getBoundingClientRect().toJSON(),
  );
  await page.mouse.move(right.x, right.y);
  await page.mouse.down();
  for (let step = 1; step <= 18; step += 1) {
    await page.mouse.move(
      right.x + ((middle.x - right.x) * step) / 18,
      right.y + ((middle.y - right.y) * step) / 18,
    );
    await page.waitForTimeout(12);
  }
  const duringAlpha = await canvasAlpha();
  report.cavaDrag = await page.evaluate(() => {
    const surface = document.querySelector(".cava-surface");
    return {
      wipe: surface?.dataset.cavaWipe || null,
      direction: surface?.dataset.cavaDirection || null,
      surfaceTransform: surface ? getComputedStyle(surface).transform : null,
      surfaceBounds: surface?.getBoundingClientRect().toJSON(),
      selection: window.getSelection()?.toString() || "",
    };
  });
  report.cavaDrag.beforeBounds = beforeBounds;
  report.cavaDrag.leftPaintedBefore = beforeAlpha.left;
  report.cavaDrag.rightPaintedBefore = beforeAlpha.right;
  report.cavaDrag.leftPaintedDuring = duringAlpha.left;
  report.cavaDrag.rightPaintedDuring = duringAlpha.right;
  await page.screenshot({ path: `${outputDir}/05-cava-drag.png` });
  await page.mouse.up();
  await page.waitForTimeout(200);
  report.afterPartialSwipe = await page.evaluate(() => ({
    cava: localStorage.getItem("roxy:cava-enabled"),
    wipe: document.querySelector(".cava-surface")?.dataset.cavaWipe || null,
  }));

  await page.mouse.move(right.x, right.y);
  await page.mouse.down();
  for (let step = 1; step <= 24; step += 1) {
    await page.mouse.move(
      right.x + ((left.x - right.x) * step) / 24,
      right.y + ((left.y - right.y) * step) / 24,
    );
    await page.waitForTimeout(10);
  }
  await page.mouse.up();
  await page.waitForTimeout(500);
}

report.afterSwipeClose = await page.evaluate(() => ({
  cava: localStorage.getItem("roxy:cava-enabled"),
  surfaceClass: document.querySelector(".cava-surface")?.className,
  hint: document.querySelector(".cava-return-hint")?.innerText,
}));
await page.screenshot({ path: `${outputDir}/06-cava-off.png` });

if (cavaPoints) {
  const { left, right } = cavaPoints;
  await page.mouse.move(left.x, left.y);
  await page.mouse.down();
  for (let step = 1; step <= 24; step += 1) {
    await page.mouse.move(
      left.x + ((right.x - left.x) * step) / 24,
      left.y + ((right.y - left.y) * step) / 24,
    );
    await page.waitForTimeout(10);
  }
  await page.mouse.up();
  await page.waitForTimeout(500);
}

report.afterSwipeOpen = await page.evaluate(() => ({
  cava: localStorage.getItem("roxy:cava-enabled"),
  surfaceClass: document.querySelector(".cava-surface")?.className,
}));

await page.mouse.move(1500, 150);
await page.mouse.down();
await page.mouse.move(300, 780, { steps: 16 });
report.cavaOutsideGesture = await page.evaluate(() => ({
  wipe: document.querySelector(".cava-surface")?.dataset.cavaWipe || null,
  cava: localStorage.getItem("roxy:cava-enabled"),
  selection: window.getSelection()?.toString() || "",
}));
await page.mouse.up();

const scrollBox = await page.locator(".lyrics-scroll").boundingBox();
if (scrollBox) {
  await page.mouse.move(
    scrollBox.x + scrollBox.width * 0.5,
    scrollBox.y + scrollBox.height * 0.5,
  );
  await page.mouse.wheel(0, 320);
  await page.waitForTimeout(60);
  report.manualScroll = await page.evaluate(() => ({
    viewClass: document.querySelector(".lyrics-view")?.className,
    cavaSuspended: document.querySelector(".cava-surface")?.dataset.cavaSuspended,
    backdrop: getComputedStyle(document.querySelector(".cava-blur")).backdropFilter,
  }));
  await page.waitForTimeout(260);
  report.manualScrollRestored = await page.evaluate(() => ({
    viewClass: document.querySelector(".lyrics-view")?.className,
    cavaSuspended: document.querySelector(".cava-surface")?.dataset.cavaSuspended,
    backdrop: getComputedStyle(document.querySelector(".cava-blur")).backdropFilter,
  }));
}

await page.locator(".transport-skip").nth(1).click();
await page.waitForTimeout(250);
report.nextWithLyrics = await page.evaluate(() => ({
  title: document.querySelector(".lyrics-meta h1")?.innerText,
  lyricCount: document.querySelectorAll(".lyric-line").length,
}));

await page.locator(".transport-skip").nth(1).click();
await page.waitForTimeout(650);
report.nextWithoutLyrics = await page.evaluate(() => ({
  title: document.querySelector(".lyrics-meta h1")?.innerText,
  lyricCount: document.querySelectorAll(".lyric-line").length,
  empty: document.querySelector(".lyrics-empty")?.innerText,
}));
await page.screenshot({ path: `${outputDir}/07-no-lyrics.png` });

await page.locator(".view-switch").click();
await page.locator(".track-row").nth(4).click();
await page.waitForTimeout(700);
report.sunriseTheme = await page.evaluate(() => ({
  accent: getComputedStyle(document.querySelector(".app-shell")).getPropertyValue("--accent"),
  secondary: getComputedStyle(document.querySelector(".app-shell")).getPropertyValue("--secondary"),
  title: document.querySelector(".rail-now")?.innerText,
}));
await page.screenshot({ path: `${outputDir}/08-sunrise-theme.png` });

report.consoleErrors = consoleErrors;
console.log(JSON.stringify(report, null, 2));

await browser.close();
