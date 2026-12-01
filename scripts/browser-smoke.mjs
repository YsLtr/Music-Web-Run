import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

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

const sum = (values) => values.reduce((total, value) => total + value, 0);

const barLevels = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".cava-bar")].map((bar) => {
      const match = /scaleY\(([-\d.]+)\)/.exec(bar.style.transform);
      return match ? Number(match[1]) : 0;
    }),
  );

const barSignature = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".cava-bar")]
      .map((bar) => bar.style.transform)
      .join("|"),
  );

const headerSnapshot = (selector) =>
  page.evaluate((headerSelector) => {
    const header = document.querySelector(headerSelector);
    const title = header?.querySelector("h1");
    if (!header || !title) {
      return null;
    }
    const headerRect = header.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    return {
      title: title.innerText,
      fontFamily: getComputedStyle(title).fontFamily,
      fontSize: getComputedStyle(title).fontSize,
      fontWeight: getComputedStyle(title).fontWeight,
      letterSpacing: getComputedStyle(title).letterSpacing,
      headerHeight: headerRect.height,
      titleTop: titleRect.top,
      titleLeft: titleRect.left,
    };
  }, selector);

const switchViewByVinyl = async (selector) => {
  const button = page.locator(".vinyl-button");
  await button.waitFor();
  const box = await button.boundingBox();
  assert.ok(box, "唱片应可见并可点击");
  await page.mouse.click(box.x + box.width * 0.78, box.y + box.height / 2);
  await page.locator(selector).waitFor();
  await page.waitForTimeout(450);
};

const report = {};

try {
  const loadingPage = await browser.newPage({
    viewport: { width: 1847, height: 917 },
    deviceScaleFactor: 1,
  });
  await loadingPage.route("**/api/library", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await loadingPage.goto(baseURL, { waitUntil: "domcontentloaded" });
  await loadingPage.locator(".track-skeleton").waitFor();
  report.loadingLayout = await loadingPage.evaluate(() => {
    const container = document.querySelector(".track-skeleton")?.getBoundingClientRect();
    const row = document.querySelector(".skeleton-row");
    const rowRect = row?.getBoundingClientRect();
    return {
      container: container?.toJSON(),
      row: rowRect?.toJSON(),
      cells: [...(row?.children || [])].map((cell) => cell.getBoundingClientRect().toJSON()),
    };
  });
  await loadingPage.locator(".track-row").first().waitFor();
  report.loadedLayout = await loadingPage.evaluate(() => {
    const container = document.querySelector(".track-list")?.getBoundingClientRect();
    const row = document.querySelector(".track-row");
    const rowRect = row?.getBoundingClientRect();
    return {
      container: container?.toJSON(),
      row: rowRect?.toJSON(),
      cells: [...(row?.children || [])].map((cell) => cell.getBoundingClientRect().toJSON()),
    };
  });
  await loadingPage.close();

  assert.ok(report.loadingLayout.container, "加载时应显示列表占位符");
  assert.ok(report.loadedLayout.container, "加载完成后应显示实际列表");
  assert.ok(
    Math.abs(report.loadingLayout.container.x - report.loadedLayout.container.x) < 1 &&
      Math.abs(report.loadingLayout.container.width - report.loadedLayout.container.width) < 1,
    "占位符应与实际列表使用相同的居中宽度",
  );
  assert.ok(
    Math.abs(report.loadingLayout.row.y - report.loadedLayout.row.y) < 1 &&
      Math.abs(report.loadingLayout.row.height - report.loadedLayout.row.height) < 1,
    "占位符首行应与实际列表首行处于相同位置和高度",
  );
  assert.equal(report.loadingLayout.cells.length, report.loadedLayout.cells.length);
  for (const [index, loadingCell] of report.loadingLayout.cells.entries()) {
    const loadedCell = report.loadedLayout.cells[index];
    assert.ok(
      Math.abs(loadingCell.x - loadedCell.x) < 1.5 &&
        Math.abs(loadingCell.width - loadedCell.width) < 1.5,
      `占位符第 ${index + 1} 列应与实际列表列对齐`,
    );
  }

  await page.goto(baseURL, { waitUntil: "networkidle" });
  await page.locator(".track-row").first().waitFor();
  await page.screenshot({ path: `${outputDir}/01-library.png` });

  report.library = await page.evaluate(() => {
    const atmosphere = document.querySelector(".app-atmosphere");
    const cava = document.querySelector(".cava-surface");
    const rows = document.querySelectorAll(".track-row");
    const firstBar = document.querySelector(".cava-bar");
    return {
      rowCount: rows.length,
      summary: document.querySelector(".library-heading p")?.innerText.replace(/\s+/g, " ").trim(),
      hasGlobalHeader: Boolean(document.querySelector("main > header")),
      listHeaderCount: document.querySelectorAll(".track-list-head").length,
      subtitlesRepeatAlbum: [...rows].some((row) => {
        const subtitle = row.querySelector(".track-main > span")?.textContent?.trim() || "";
        const album = row.querySelector(".track-album")?.textContent?.trim() || "";
        return album.length > 0 && album !== "—" && subtitle.includes(album);
      }),
      accent: getComputedStyle(document.querySelector(".app-shell")).getPropertyValue("--accent"),
      cavaCount: document.querySelectorAll(".cava-bar").length,
      cavaParent: cava?.parentElement?.className,
      cavaPointerEvents: cava ? getComputedStyle(cava).pointerEvents : null,
      cavaHints: document.querySelectorAll(".cava-hint, .cava-return-hint, .cava-mark").length,
      cavaMasks: document.querySelectorAll(".cava-blur, .cava-glow, .cava-reflection").length,
      cavaRender: cava?.dataset.cavaRender,
      cavaTransform: cava ? getComputedStyle(cava).transform : null,
      cavaMixBlendMode: cava ? getComputedStyle(cava).mixBlendMode : null,
      cavaBarFilter: firstBar ? getComputedStyle(firstBar).filter : null,
      cavaBarBackgroundColor: firstBar ? getComputedStyle(firstBar).backgroundColor : null,
      cavaBarBackground: firstBar ? getComputedStyle(firstBar).backgroundImage : null,
      cavaBarHasInlineBackground: [...document.querySelectorAll(".cava-bar")].some(
        (bar) => Boolean(bar.style.backgroundImage),
      ),
      atmosphereOpacity: atmosphere ? getComputedStyle(atmosphere).opacity : null,
      atmosphereBackground: atmosphere ? getComputedStyle(atmosphere).backgroundImage : null,
      globalLayers: {
        atmosphere: Boolean(document.querySelector(".app-atmosphere")),
        veil: Boolean(document.querySelector(".app-veil")),
      },
      decorativeOverlays: document.querySelectorAll(
        ".app-grid, .screen-vignette, .view-scroll-fade",
      ).length,
      blurredLayers: [...document.querySelectorAll("*")].filter((element) =>
        getComputedStyle(element).filter.includes("blur("),
      ).length,
      canvasCount: document.querySelectorAll("canvas").length,
    };
  });
  report.libraryHeader = await headerSnapshot(".library-heading");

  assert.ok(report.library.rowCount > 0, "曲库列表应有歌曲");
  assert.match(report.library.summary, /^共 \d+ 首 · .+$/u, "列表摘要应只保留歌曲数与曲库大小");
  assert.doesNotMatch(report.library.summary, /本地曲库|内嵌封面|LRC/u, "列表摘要不应包含冗余说明");
  assert.equal(report.library.hasGlobalHeader, false, "全局头组件应已删除");
  assert.equal(report.library.listHeaderCount, 0, "音乐列表列头应已删除");
  assert.equal(report.library.subtitlesRepeatAlbum, false, "曲目副标题不应重复显示专辑名");
  assert.equal(report.library.cavaCount, 24, "CAVA 应保持 24 个轻量柱条");
  assert.match(report.library.cavaParent, /app-shell/, "CAVA 应挂载在全局应用层");
  assert.equal(report.library.cavaPointerEvents, "none", "CAVA 不应拦截任何指针操作");
  assert.equal(report.library.cavaHints, 0, "不应保留 CAVA 标记或说明");
  assert.equal(report.library.cavaMasks, 0, "不应保留 CAVA 模糊遮罩");
  assert.equal(
    report.library.cavaRender,
    "flat-backdrop-brightness",
    "CAVA 应使用平面背景提亮渲染",
  );
  assert.match(report.library.cavaTransform, /^matrix\(/, "CAVA 应为平面 2D 变换");
  assert.equal(
    report.library.cavaMixBlendMode,
    "screen",
    "CAVA 应通过 screen 混合提高背景亮度",
  );
  assert.equal(report.library.cavaBarFilter, "none", "CAVA 柱条不应额外使用滤镜");
  assert.doesNotMatch(
    report.library.cavaBarBackground,
    /rgba\((?:255, 82, 116|72, 203, 255)/,
    "CAVA 柱条不应再包含红青色散",
  );
  assert.equal(
    report.library.cavaBarBackgroundColor,
    "rgba(204, 238, 248, 0.48)",
    "CAVA 柱条应使用统一半透明背景色",
  );
  assert.equal(report.library.cavaBarBackground, "none", "CAVA 柱条不应再使用上下渐变");
  assert.equal(report.library.decorativeOverlays, 0, "应移除多余的网格、暗角和滚动遮罩层");
  assert.equal(report.library.blurredLayers, 1, "只应保留背景封面所需的一层模糊");
  assert.equal(
    report.library.cavaBarHasInlineBackground,
    false,
    "CAVA 柱条不应再按封面主题色写入背景",
  );
  assert.equal(report.library.canvasCount, 0, "CAVA 不应创建 Canvas");
  assert.equal(report.library.atmosphereOpacity, "0", "未播放时背景应保持默认灰色");
  assert.equal(report.library.atmosphereBackground, "none", "未播放时不应请求封面背景");
  assert.ok(report.libraryHeader, "音乐列表应复用页面头部布局");

  const targets = await page.evaluate(async () => {
    const response = await fetch("/api/library");
    const data = await response.json();
    let syncedLyrics = -1;
    let withoutLyrics = -1;
    for (const [index, track] of data.tracks.entries()) {
      if (!track.hasLyrics && withoutLyrics < 0) {
        withoutLyrics = index;
      }
      if (!track.hasLyrics || syncedLyrics >= 0) {
        continue;
      }
      const lyricsResponse = await fetch(`/api/tracks/${track.id}/lyrics`);
      if (!lyricsResponse.ok) {
        continue;
      }
      const lyrics = await lyricsResponse.json();
      const timestamps =
        typeof lyrics.content === "string"
          ? lyrics.content.match(/\[\d{1,3}:\d{1,2}(?:\.\d+)?\]/g)
          : null;
      if (timestamps && timestamps.length >= 20) {
        syncedLyrics = index;
      }
    }
    return { syncedLyrics, withoutLyrics, count: data.tracks.length };
  });
  assert.ok(targets.syncedLyrics >= 0, "测试曲库需要一首带同步歌词的歌曲");
  assert.ok(targets.withoutLyrics >= 0, "测试曲库需要一首无歌词歌曲");

  await page.locator(".track-row").nth(targets.syncedLyrics).click();
  await page.waitForFunction(
    () => {
      const audio = document.querySelector("audio");
      return Boolean(audio && !audio.paused && audio.currentTime > 0.35);
    },
    null,
    { timeout: 15000 },
  );
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".cava-bar")].some((bar) => {
        const match = /scaleY\(([-\d.]+)\)/.exec(bar.style.transform);
        return match && Number(match[1]) > 0.08;
      }),
    null,
    { timeout: 12000 },
  );
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${outputDir}/02-library-playing.png` });

  const signatureBefore = await barSignature();
  await page.waitForTimeout(280);
  const signatureAfter = await barSignature();

  report.libraryPlaying = await page.evaluate(() => {
    const atmosphere = document.querySelector(".app-atmosphere");
    const bars = [...document.querySelectorAll(".cava-bar")];
    const rects = bars.map((bar) => bar.getBoundingClientRect());
    const atmosphereRect = atmosphere?.getBoundingClientRect();
    const cava = document.querySelector(".cava-surface");
    const list = document.querySelector(".track-list")?.getBoundingClientRect();
    const scroll = document.querySelector(".library-scroll")?.getBoundingClientRect();
    const main = document.querySelector(".main-stage")?.getBoundingClientRect();
    const vinyl = document.querySelector(".vinyl-button")?.getBoundingClientRect();
    const vinylVisibleWidth =
      vinyl && main
        ? Math.max(0, Math.min(vinyl.right, innerWidth) - Math.max(vinyl.left, main.left))
        : 0;
    return {
      audio: (() => {
        const audio = document.querySelector("audio");
        return audio ? { paused: audio.paused, time: audio.currentTime } : null;
      })(),
      atmosphereOpacity: atmosphere ? getComputedStyle(atmosphere).opacity : null,
      atmosphereBackground: atmosphere ? getComputedStyle(atmosphere).backgroundImage : null,
      atmosphereCoversViewport: Boolean(
        atmosphereRect &&
          atmosphereRect.left <= 0 &&
          atmosphereRect.top <= 0 &&
          atmosphereRect.right >= innerWidth &&
          atmosphereRect.bottom >= innerHeight,
      ),
      barRootMin: Math.min(...rects.map((rect) => rect.bottom)),
      barRootMax: Math.max(...rects.map((rect) => rect.bottom)),
      viewportHeight: innerHeight,
      cavaStageOpacity: getComputedStyle(document.querySelector(".cava-stage")).opacity,
      cavaBarOpacity: bars[0] ? getComputedStyle(bars[0]).opacity : null,
      cavaPlaying: cava?.dataset.cavaPlaying,
      list: list?.toJSON(),
      scroll: scroll?.toJSON(),
      vinyl: vinyl?.toJSON(),
      vinylVisibleRatio:
        vinyl && vinyl.width > 0 ? vinylVisibleWidth / vinyl.width : null,
      vinylShadowFilter: document.querySelector(".vinyl-shadow")
        ? getComputedStyle(document.querySelector(".vinyl-shadow")).filter
        : null,
    };
  });

  assert.equal(report.libraryPlaying.audio?.paused, false, "选中歌曲后应开始播放");
  assert.ok(Number(report.libraryPlaying.atmosphereOpacity) > 0.5, "全局封面背景应淡入");
  assert.match(report.libraryPlaying.atmosphereBackground, /cover/, "全局背景应使用当前封面");
  assert.ok(report.libraryPlaying.atmosphereCoversViewport, "模糊背景应覆盖整个应用视口");
  assert.ok(report.libraryPlaying.barRootMin > report.libraryPlaying.viewportHeight, "CAVA 根部应位于视口外");
  assert.equal(report.libraryPlaying.cavaPlaying, "true", "播放时 CAVA 应处于活动状态");
  assert.ok(
    Number(report.libraryPlaying.cavaStageOpacity) * Number(report.libraryPlaying.cavaBarOpacity) < 0.4,
    "CAVA 应提高透明度",
  );
  assert.ok(
    Math.abs(report.libraryPlaying.vinylVisibleRatio - 0.4) < 0.02,
    "音乐列表唱片应与歌词页一致，露出 2/5",
  );
  assert.equal(report.libraryPlaying.vinylShadowFilter, "none", "唱片阴影不应再叠加模糊层");
  assert.notEqual(signatureBefore, signatureAfter, "播放时 CAVA 应随实际声音变化");

  await switchViewByVinyl(".lyrics-view");
  await page.waitForTimeout(850);
  await page.screenshot({ path: `${outputDir}/03-lyrics.png` });

  report.lyricsHeader = await headerSnapshot(".lyrics-meta");
  report.lyrics = await page.evaluate(() => {
    const atmosphere = document.querySelector(".app-atmosphere");
    const surface = document.querySelector(".cava-surface");
    const stage = document.querySelector(".cava-stage");
    const bars = [...document.querySelectorAll(".cava-bar")];
    const rects = bars.map((bar) => bar.getBoundingClientRect());
    const scrollShell = document.querySelector(".lyrics-scroll-shell");
    const main = document.querySelector(".main-stage")?.getBoundingClientRect();
    const vinyl = document.querySelector(".vinyl-button")?.getBoundingClientRect();
    const hitLine = [...document.querySelectorAll(".lyric-line")].find((element) => {
      const lineRect = element.getBoundingClientRect();
      const textRect = element.querySelector(".lyric-text")?.getBoundingClientRect();
      return Boolean(
        textRect &&
          lineRect.top > 130 &&
          lineRect.bottom < innerHeight - 30 &&
          lineRect.right - textRect.right > 80,
      );
    });
    const hitLineRect = hitLine?.getBoundingClientRect();
    const hitTextRect = hitLine?.querySelector(".lyric-text")?.getBoundingClientRect();
    const vinylVisibleWidth =
      vinyl && main
        ? Math.max(0, Math.min(vinyl.right, innerWidth) - Math.max(vinyl.left, main.left))
        : 0;
    return {
      title: document.querySelector(".lyrics-meta h1")?.innerText,
      lyricCount: document.querySelectorAll(".lyric-line").length,
      cavaCount: bars.length,
      cavaParent: surface?.parentElement?.className,
      cavaStageVisibility: stage ? getComputedStyle(stage).visibility : null,
      cavaBarRootMin: Math.min(...rects.map((rect) => rect.bottom)),
      cavaBarRootMax: Math.max(...rects.map((rect) => rect.bottom)),
      atmosphereOpacity: atmosphere ? getComputedStyle(atmosphere).opacity : null,
      atmosphereBackground: atmosphere ? getComputedStyle(atmosphere).backgroundImage : null,
      cavaHints: document.querySelectorAll(".cava-hint, .cava-return-hint, .cava-mark").length,
      cavaMasks: document.querySelectorAll(".cava-blur, .cava-glow, .cava-reflection").length,
      topFadeLayers: document.querySelectorAll(".lyrics-scroll-fade.is-top").length,
      scrollOverlays: document.querySelectorAll(".view-scroll-fade").length,
      lyricsZ: scrollShell ? getComputedStyle(scrollShell).zIndex : null,
      cavaZ: surface ? getComputedStyle(surface).zIndex : null,
      surfacePointerEvents: surface ? getComputedStyle(surface).pointerEvents : null,
      canvasCount: document.querySelectorAll("canvas").length,
      vinylLabels: document.querySelector(".vinyl-button")?.innerText || "",
      vinyl: vinyl?.toJSON(),
      vinylVisibleRatio:
        vinyl && vinyl.width > 0 ? vinylVisibleWidth / vinyl.width : null,
      lyricUserSelect: document.querySelector(".lyric-line")
        ? getComputedStyle(document.querySelector(".lyric-line")).userSelect
        : null,
      lyricHitArea:
        hitLine && hitLineRect && hitTextRect
          ? {
              linePointerEvents: getComputedStyle(hitLine).pointerEvents,
              textPointerEvents: getComputedStyle(
                hitLine.querySelector(".lyric-text"),
              ).pointerEvents,
              lineWidth: hitLineRect.width,
              textWidth: hitTextRect.width,
              textRightGap: hitLineRect.right - hitTextRect.right,
              centerHitsText: Boolean(
                document
                  .elementFromPoint(
                    hitTextRect.left + hitTextRect.width / 2,
                    hitTextRect.top + hitTextRect.height / 2,
                  )
                  ?.closest(".lyric-text"),
              ),
              rightEdgeHitsText: Boolean(
                document
                  .elementFromPoint(
                    hitLineRect.right - 20,
                    hitLineRect.top + hitLineRect.height / 2,
                  )
                  ?.closest(".lyric-text"),
              ),
            }
          : null,
    };
  });

  assert.ok(report.lyricsHeader, "歌词页应使用共享页面头部");
  assert.equal(report.libraryHeader.fontSize, report.lyricsHeader.fontSize, "列表与歌词标题字号应一致");
  assert.equal(report.libraryHeader.fontWeight, report.lyricsHeader.fontWeight, "列表与歌词标题字重应一致");
  assert.equal(report.libraryHeader.letterSpacing, report.lyricsHeader.letterSpacing, "列表与歌词标题字距应一致");
  assert.ok(
    Math.abs(report.libraryHeader.headerHeight - report.lyricsHeader.headerHeight) < 12,
    "切换列表与歌词时头部高度不应明显跳变",
  );
  assert.ok(
    Math.abs(report.libraryHeader.titleTop - report.lyricsHeader.titleTop) < 3,
    "切换列表与歌词时标题位置不应明显跳变",
  );
  assert.ok(report.lyrics.lyricCount > 0, "同步歌词应逐行显示");
  assert.equal(report.lyrics.cavaCount, 24, "歌词页应继续使用同一组 CAVA 柱条");
  assert.match(report.lyrics.cavaParent, /app-shell/, "歌词页的 CAVA 仍应位于全局层");
  assert.equal(report.lyrics.cavaStageVisibility, "visible", "CAVA 不应通过开关隐藏");
  assert.ok(report.lyrics.cavaBarRootMin > 917, "歌词页 CAVA 根部应在屏幕外");
  assert.ok(Number(report.lyrics.atmosphereOpacity) > 0.5, "歌词页应保留全局模糊背景");
  assert.match(report.lyrics.atmosphereBackground, /cover/, "歌词页背景应继续跟随封面");
  assert.equal(report.lyrics.cavaHints, 0, "歌词页不应显示 CAVA 标记和说明");
  assert.equal(report.lyrics.cavaMasks, 0, "歌词页不应显示 CAVA 模糊遮罩");
  assert.equal(report.lyrics.canvasCount, 0, "歌词页不应出现 Canvas");
  assert.equal(report.lyrics.vinylLabels, "", "唱片上不应保留额外文字");
  assert.ok(
    Math.abs(report.libraryPlaying.vinylVisibleRatio - report.lyrics.vinylVisibleRatio) < 0.01,
    "列表与歌词页的唱片露出比例应一致",
  );
  assert.ok(
    Math.abs(report.libraryPlaying.vinyl.x - report.lyrics.vinyl.x) < 1 &&
      Math.abs(report.libraryPlaying.vinyl.y - report.lyrics.vinyl.y) < 1 &&
      Math.abs(report.libraryPlaying.vinyl.width - report.lyrics.vinyl.width) < 1,
    "切换列表与歌词时唱片位置和尺寸不应变化",
  );
  assert.equal(report.lyrics.lyricUserSelect, "none", "歌词文字不可选中");
  assert.equal(report.lyrics.topFadeLayers, 0, "歌词头部与滚动区之间不应保留阴影层");
  assert.equal(report.lyrics.scrollOverlays, 0, "歌词页不应保留额外滚动遮罩层");
  assert.ok(Number(report.lyrics.lyricsZ) > Number(report.lyrics.cavaZ), "CAVA 应位于歌词后方");
  assert.ok(report.lyrics.lyricHitArea, "应能测量歌词文字与整行的命中范围");
  assert.ok(
    report.lyrics.lyricHitArea.lineWidth - report.lyrics.lyricHitArea.textWidth > 80,
    "短歌词文字不应撑满整行，悬浮范围必须贴合文字",
  );
  assert.ok(
    report.lyrics.lyricHitArea.centerHitsText,
    "歌词文字中心应命中文字自身",
  );
  assert.equal(
    report.lyrics.lyricHitArea.rightEdgeHitsText,
    false,
    "歌词行右侧空白不应命中文字悬浮效果",
  );

  const lyricCount = await page.locator(".lyric-line").count();
  await page.locator(".lyric-line").nth(Math.min(24, lyricCount - 1)).click();
  await page.waitForTimeout(1100);
  report.alignment = await page.evaluate(() => {
    const line = document.querySelector(".lyric-line.is-active")?.getBoundingClientRect();
    const vinyl = document.querySelector(".vinyl-float")?.getBoundingClientRect();
    if (!line || !vinyl) {
      return null;
    }
    const lineCenter = line.top + line.height / 2;
    const vinylCenter = vinyl.top + vinyl.height / 2;
    return { lineCenter, vinylCenter, delta: lineCenter - vinylCenter };
  });
  assert.ok(report.alignment, "应存在当前歌词行和唱片");
  assert.ok(Math.abs(report.alignment.delta) < 3, "当前歌词行应与唱片中心对齐");

  const activeLyric = await page.locator(".lyric-line.is-active").boundingBox();
  if (activeLyric) {
    await page.mouse.move(activeLyric.x + 80, activeLyric.y + activeLyric.height / 2);
    await page.mouse.down();
    await page.mouse.move(activeLyric.x + 420, activeLyric.y + activeLyric.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
  }
  report.selection = await page.evaluate(() => window.getSelection()?.toString() || "");
  assert.equal(report.selection, "", "在 CAVA/歌词区域拖动不应选中歌词");

  const surfaceBeforeGesture = await page.evaluate(() => {
    const surface = document.querySelector(".cava-surface");
    return {
      className: surface?.className,
      wipe: surface?.dataset.cavaWipe || null,
      enabled: surface?.dataset.cavaEnabled || null,
    };
  });
  await page.mouse.move(1500, 180);
  await page.mouse.down();
  await page.mouse.move(280, 790, { steps: 20 });
  await page.mouse.up();
  await page.waitForTimeout(180);
  report.afterRemovedGesture = await page.evaluate((before) => {
    const surface = document.querySelector(".cava-surface");
    return {
      sameClassName: surface?.className === before.className,
      wipe: surface?.dataset.cavaWipe || null,
      enabled: surface?.dataset.cavaEnabled || null,
      hints: document.querySelectorAll(".cava-hint, .cava-return-hint").length,
      selection: window.getSelection()?.toString() || "",
    };
  }, surfaceBeforeGesture);
  assert.equal(report.afterRemovedGesture.sameClassName, true, "划动不应改变 CAVA 显示状态");
  assert.equal(report.afterRemovedGesture.wipe, null, "划动不应再产生 CAVA 擦除进度");
  assert.equal(report.afterRemovedGesture.enabled, null, "CAVA 不应保留可关闭状态");
  assert.equal(report.afterRemovedGesture.hints, 0, "划动后不应出现 CAVA 提示");
  assert.equal(report.afterRemovedGesture.selection, "", "全局划动不应选中歌词");

  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ".lyrics-spacer.is-tail{height:1200px!important}";
    document.head.appendChild(style);
  });
  const scrollCenter = await page.locator(".lyrics-scroll").boundingBox();
  const scrollSignatureBefore = await barSignature();
  if (scrollCenter) {
    await page.mouse.move(scrollCenter.x + scrollCenter.width / 2, scrollCenter.y + 260);
    await page.mouse.wheel(0, 340);
  }
  await page.waitForTimeout(40);
  report.scrollHoverDuring = await page.evaluate(() => ({
    viewClass: document.querySelector(".lyrics-view")?.className,
    lyricPointerEvents: getComputedStyle(document.querySelector(".lyric-lines")).pointerEvents,
    cavaSuspended: document.querySelector(".cava-surface")?.hasAttribute("data-cava-suspended"),
  }));
  await page.waitForFunction(
    () => !document.querySelector(".lyrics-view")?.classList.contains("is-scrolling"),
    null,
    { timeout: 2500 },
  );
  const scrollSignatureAfter = await barSignature();
  report.scrollHoverAfter = await page.evaluate(() => ({
    viewClass: document.querySelector(".lyrics-view")?.className,
    lyricPointerEvents: getComputedStyle(document.querySelector(".lyric-lines")).pointerEvents,
  }));
  assert.match(report.scrollHoverDuring.viewClass, /is-scrolling/, "滚动时应进入滚动状态");
  assert.equal(report.scrollHoverDuring.lyricPointerEvents, "none", "滚动期间应暂停歌词悬浮命中");
  assert.equal(report.scrollHoverDuring.cavaSuspended, false, "滚动不应暂停 CAVA");
  assert.notEqual(scrollSignatureBefore, scrollSignatureAfter, "滚动期间 CAVA 应继续跳动");
  assert.doesNotMatch(report.scrollHoverAfter.viewClass, /is-scrolling/, "停止滚动后应退出滚动状态");
  assert.equal(report.scrollHoverAfter.lyricPointerEvents, "auto", "停止滚动后应恢复歌词悬浮");

  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".cava-bar")].some((bar) => {
        const match = /scaleY\(([-\d.]+)\)/.exec(bar.style.transform);
        return match && Number(match[1]) > 0.08;
      }),
    null,
    { timeout: 12000 },
  );
  await page.locator(".transport-play").click();
  await page.waitForFunction(
    () => document.querySelector(".cava-surface")?.dataset.cavaPlaying === "false",
    null,
    { timeout: 2000 },
  );
  const levelsAtPause = await barLevels();
  const pausedState = await page.evaluate(() => ({
    playing: document.querySelector(".cava-surface")?.dataset.cavaPlaying,
    stageVisibility: getComputedStyle(document.querySelector(".cava-stage")).visibility,
  }));
  await page.waitForTimeout(80);
  const levelsAfter80 = await barLevels();
  await page.waitForTimeout(260);
  const levelsAfter260 = await barLevels();
  await page.waitForTimeout(1900);
  const levelsAfter2160 = await barLevels();
  const zeroStartedAt = Date.now();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".cava-bar")].every((bar) => {
        const match = /scaleY\(([-\d.]+)\)/.exec(bar.style.transform);
        return !match || Number(match[1]) < 0.004;
      }),
    null,
    { timeout: 5000 },
  );
  report.pauseDecay = {
    pausedState,
    atPause: sum(levelsAtPause),
    after80: sum(levelsAfter80),
    after260: sum(levelsAfter260),
    after2160: sum(levelsAfter2160),
    zeroAfterMs: 2160 + Date.now() - zeroStartedAt,
  };
  assert.equal(report.pauseDecay.pausedState.playing, "false", "暂停后 CAVA 应标记为非播放");
  assert.equal(report.pauseDecay.pausedState.stageVisibility, "visible", "暂停不应直接隐藏 CAVA");
  assert.ok(report.pauseDecay.atPause > 0.05, "暂停瞬间应保留现有柱高");
  assert.ok(
    report.pauseDecay.after260 < report.pauseDecay.after80,
    `暂停后柱高应自然下降: ${JSON.stringify(report.pauseDecay)}`,
  );
  assert.ok(report.pauseDecay.after2160 < report.pauseDecay.atPause * 0.1, "暂停后柱高应持续衰减");

  await page.locator(".transport-play").click();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".cava-bar")].some((bar) => {
        const match = /scaleY\(([-\d.]+)\)/.exec(bar.style.transform);
        return match && Number(match[1]) > 0.05;
      }),
    null,
    { timeout: 12000 },
  );

  await switchViewByVinyl(".library-view");
  await page.locator(".track-row").nth(targets.withoutLyrics).click();
  await page.waitForFunction(
    () => {
      const audio = document.querySelector("audio");
      return Boolean(audio && !audio.paused && audio.currentTime > 0.2);
    },
    null,
    { timeout: 15000 },
  );
  await switchViewByVinyl(".lyrics-view");
  await page.waitForFunction(
    () => !document.querySelector(".lyrics-loading"),
    null,
    { timeout: 5000 },
  );
  report.noLyrics = await page.evaluate(() => ({
    title: document.querySelector(".lyrics-meta h1")?.innerText,
    lyricCount: document.querySelectorAll(".lyric-line").length,
    empty: document.querySelector(".lyrics-empty")?.innerText,
    atmosphereBackground: getComputedStyle(document.querySelector(".app-atmosphere")).backgroundImage,
    cavaCount: document.querySelectorAll(".cava-bar").length,
  }));
  await page.screenshot({ path: `${outputDir}/04-no-lyrics.png` });
  assert.equal(report.noLyrics.lyricCount, 0, "切换到无歌词歌曲后不应保留上一首歌词");
  assert.match(report.noLyrics.empty || "", /没有内嵌 LRC 歌词/, "无歌词状态应显示明确空状态");
  assert.equal(report.noLyrics.cavaCount, 24, "无歌词页仍应保留全局 CAVA");

  await switchViewByVinyl(".library-view");
  const nextIndex = (targets.syncedLyrics + 1) % targets.count;
  await page.locator(".track-row").nth(nextIndex).click();
  await page.waitForTimeout(900);
  report.theme = await page.evaluate(() => ({
    accent: getComputedStyle(document.querySelector(".app-shell")).getPropertyValue("--accent"),
    secondary: getComputedStyle(document.querySelector(".app-shell")).getPropertyValue("--secondary"),
    atmosphereBackground: getComputedStyle(document.querySelector(".app-atmosphere")).backgroundImage,
  }));
  await page.screenshot({ path: `${outputDir}/05-theme.png` });
  assert.match(report.theme.atmosphereBackground, /cover/, "切歌后全局封面背景应更新");

  report.consoleErrors = consoleErrors;
  assert.deepEqual(consoleErrors, [], "浏览器控制台不应出现错误");

  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
