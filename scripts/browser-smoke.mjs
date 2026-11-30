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
  const stage = document.querySelector(".cava-stage");
  const blur = document.querySelector(".cava-blur-deep");
  return {
    title: document.querySelector(".lyrics-meta h1")?.innerText,
    lyricCount: document.querySelectorAll(".lyric-line").length,
    cavaPaintedPixels: painted,
    cavaBackdrop: blur ? getComputedStyle(blur).backdropFilter : null,
    cavaAngle: stage ? getComputedStyle(stage).transform : null,
    stage: stage?.getBoundingClientRect().toJSON(),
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

const lyricsBox = await page.locator(".lyrics-view").boundingBox();
if (lyricsBox) {
  const start = { x: lyricsBox.x + lyricsBox.width * 0.82, y: lyricsBox.y + lyricsBox.height * 0.24 };
  const end = { x: lyricsBox.x + lyricsBox.width * 0.18, y: lyricsBox.y + lyricsBox.height * 0.9 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(
      start.x + ((end.x - start.x) * step) / 12,
      start.y + ((end.y - start.y) * step) / 12,
    );
    await page.waitForTimeout(20);
  }
  report.cavaDrag = await page.evaluate(() => {
    const stage = document.querySelector(".cava-stage");
    const root = document.querySelector(".lyrics-view");
    return {
      followX: root ? getComputedStyle(root).getPropertyValue("--cava-follow-x") : null,
      followY: root ? getComputedStyle(root).getPropertyValue("--cava-follow-y") : null,
      wipe: root ? getComputedStyle(root).getPropertyValue("--cava-wipe") : null,
      stageTransform: stage ? getComputedStyle(stage).transform : null,
      selection: window.getSelection()?.toString() || "",
    };
  });
  await page.screenshot({ path: `${outputDir}/05-cava-drag.png` });
  await page.mouse.up();
  await page.waitForTimeout(500);
}

report.afterSwipeClose = await page.evaluate(() => ({
  cava: localStorage.getItem("roxy:cava-enabled"),
  stage: Boolean(document.querySelector(".cava-stage")),
  hint: document.querySelector(".cava-return-hint")?.innerText,
}));
await page.screenshot({ path: `${outputDir}/06-cava-off.png` });

if (lyricsBox) {
  const start = { x: lyricsBox.x + lyricsBox.width * 0.18, y: lyricsBox.y + lyricsBox.height * 0.9 };
  const end = { x: lyricsBox.x + lyricsBox.width * 0.82, y: lyricsBox.y + lyricsBox.height * 0.24 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(
      start.x + ((end.x - start.x) * step) / 12,
      start.y + ((end.y - start.y) * step) / 12,
    );
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  await page.waitForTimeout(500);
}

report.afterSwipeOpen = await page.evaluate(() => ({
  cava: localStorage.getItem("roxy:cava-enabled"),
  stage: Boolean(document.querySelector(".cava-stage")),
}));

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
