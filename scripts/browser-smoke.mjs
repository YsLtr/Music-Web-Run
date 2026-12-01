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
  const bars = [...document.querySelectorAll(".cava-bar")];
  const surface = document.querySelector(".cava-surface");
  const blur = document.querySelector(".cava-blur");
  const scrollShell = document.querySelector(".lyrics-scroll-shell");
  return {
    title: document.querySelector(".lyrics-meta h1")?.innerText,
    lyricCount: document.querySelectorAll(".lyric-line").length,
    cavaBarCount: bars.length,
    cavaBarTransforms: bars.slice(0, 3).map((bar) => bar.style.transform),
    cavaBackdrop: blur ? getComputedStyle(blur).backdropFilter : null,
    cavaAngle: surface ? getComputedStyle(surface).transform : null,
    surfaceClass: surface?.className,
    surfaceRect: surface?.getBoundingClientRect().toJSON(),
    surfaceZ: surface ? getComputedStyle(surface).zIndex : null,
    surfacePointerEvents: surface ? getComputedStyle(surface).pointerEvents : null,
    lyricsZ: scrollShell ? getComputedStyle(scrollShell).zIndex : null,
    scrollMask: document.querySelector(".lyrics-scroll")
      ? getComputedStyle(document.querySelector(".lyrics-scroll")).maskImage
      : null,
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
  const origin = document.querySelector(".cava-origin");
  const lyrics = document.querySelector(".lyrics-view");
  if (!surface || !origin || !lyrics) {
    return null;
  }
  const bounds = surface.getBoundingClientRect();
  const clip = lyrics.getBoundingClientRect();
  const originRect = origin.getBoundingClientRect();
  const matrix = new DOMMatrixReadOnly(getComputedStyle(surface).transform);
  const width = surface.clientWidth;
  const height = surface.clientHeight;
  const left = Math.max(bounds.left, clip.left, 0);
  const right = Math.min(bounds.right, clip.right, window.innerWidth);
  const points = [];
  for (let localY = -height * 0.86; localY <= -height * 0.12; localY += height * 0.02) {
    for (let localX = -width * 0.48; localX <= width * 0.48; localX += width * 0.01) {
      const screen = matrix.transformPoint(new DOMPoint(localX, localY));
      const x = originRect.left + screen.x;
      const y = originRect.top + screen.y;
      if (x > clip.left + 2 && x < clip.right - 2 && y > clip.top + 2 && y < clip.bottom - 2) {
        points.push({ x, y, position: (x - left) / Math.max(right - left, 1) });
      }
    }
  }
  const rightPoint = points
    .filter((point) => point.position > 0.93)
    .sort((a, b) => a.y - b.y)[0];
  const leftPoint = points
    .filter((point) => point.position < 0.07)
    .sort((a, b) => b.y - a.y)[0];
  return rightPoint && leftPoint ? { left: leftPoint, right: rightPoint } : null;
});

const barProfile = () =>
  page.evaluate(() => {
    const levels = [...document.querySelectorAll(".cava-bar")].map((bar) => {
      const match = /scaleY\(([-\d.]+)\)/.exec(bar.style.transform);
      return match ? Number(match[1]) : 0;
    });
    const left = levels.slice(0, Math.floor(levels.length * 0.3));
    const right = levels.slice(Math.ceil(levels.length * 0.7));
    const sum = (values) => values.reduce((total, value) => total + value, 0);
    return {
      left: sum(left),
      right: sum(right),
      leftSignature: left.join(","),
      rightSignature: right.join(","),
    };
  });

if (cavaPoints) {
  const { left, right } = cavaPoints;
  const middle = {
    x: (left.x + right.x) / 2,
    y: (left.y + right.y) / 2,
  };
  const beforeProfile = await barProfile();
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
  await page.waitForTimeout(80);
  const duringProfileA = await barProfile();
  await page.waitForTimeout(300);
  const duringProfileB = await barProfile();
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
  report.cavaDrag.leftScaleBefore = beforeProfile.left;
  report.cavaDrag.rightScaleBefore = beforeProfile.right;
  report.cavaDrag.leftScaleDuring = duringProfileA.left;
  report.cavaDrag.rightScaleDuring = duringProfileA.right;
  report.cavaDrag.rightFrozen =
    duringProfileA.right === duringProfileB.right &&
    duringProfileA.rightSignature === duringProfileB.rightSignature;
  report.cavaDrag.leftStillAnimating =
    duringProfileA.leftSignature !== duringProfileB.leftSignature;
  report.cavaDrag.rightStillVisible =
    duringProfileA.right > beforeProfile.right * 0.7;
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

if (cavaPoints) {
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ".lyrics-spacer.is-tail{height:1200px!important}";
    document.head.appendChild(style);
  });
  await page.waitForTimeout(100);
  const beforeScrollProfile = await barProfile();
  const beforeScrollTop = await page.locator(".lyrics-scroll").evaluate((element) => element.scrollTop);
  await page.mouse.move(cavaPoints.right.x, cavaPoints.right.y);
  await page.mouse.wheel(0, 320);
  await page.waitForTimeout(350);
  const afterScrollProfile = await barProfile();
  report.cavaDuringScroll = await page.evaluate(
    ({ beforeTop, beforeSignature, afterSignature }) => {
      const surface = document.querySelector(".cava-surface");
      const stage = document.querySelector(".cava-stage");
      return {
        scrollMoved: document.querySelector(".lyrics-scroll").scrollTop > beforeTop,
        enabled: surface?.dataset.cavaEnabled,
        stageVisibility: stage ? getComputedStyle(stage).visibility : null,
        surfaceSuspended: surface?.hasAttribute("data-cava-suspended"),
        cavaStillAnimating: beforeSignature !== afterSignature,
        surfacePointerEvents: surface ? getComputedStyle(surface).pointerEvents : null,
        surfaceZ: surface ? getComputedStyle(surface).zIndex : null,
        lyricsZ: getComputedStyle(document.querySelector(".lyrics-scroll-shell")).zIndex,
      };
    },
    {
      beforeTop: beforeScrollTop,
      beforeSignature: beforeScrollProfile.leftSignature,
      afterSignature: afterScrollProfile.leftSignature,
    },
  );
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
