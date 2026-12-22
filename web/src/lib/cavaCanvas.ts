const DEG_TO_RAD = Math.PI / 180;
const FLOOR_TILT = -17 * DEG_TO_RAD;
const MAX_CANVAS_PIXELS = 4_000_000;
const MAX_CANVAS_DPR = 1.5;
const MIN_BAR_WIDTH = 3;
const FLOOR_BAR_COUNT = 24;
const ORBIT_BAR_COUNT = 32;

// The canvas draws the bars with the same effective colors the CSS bars used:
// floor: rgb(204 238 248 / 0.48) with opacity 0.62; orbit: rgb(210 241 250 / 0.6)
// with opacity 0.72. The stage's 0.56 / 0.76 opacity remains in CSS.
const FLOOR_FILL = "rgba(204, 238, 248, 0.2976)";
const ORBIT_FILL = "rgba(210, 241, 250, 0.432)";

export interface CavaFlatGeometry {
  kind: "flat";
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  barCount: number;
  step: number;
  left: number;
  boxWidth: number;
  boxHeight: number;
  boxBottom: number;
  pivotX: number;
  pivotY: number;
  rotation: number;
}

export interface CavaOrbitGeometry {
  kind: "orbit";
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  barCount: number;
  centerX: number;
  centerY: number;
  innerRadius: number;
  rayLength: number;
  barWidth: number;
}

export type CavaGeometry = CavaFlatGeometry | CavaOrbitGeometry;

export function measureCavaGeometry(
  surface: HTMLElement,
  orbital: boolean,
  portraitMobile: boolean,
): CavaGeometry {
  const cssWidth = Math.max(0, surface.clientWidth);
  const cssHeight = Math.max(0, surface.clientHeight);
  const dpr = canvasPixelRatio(cssWidth, cssHeight);

  if (orbital) {
    const style = getComputedStyle(surface);
    const vinylSize = cssPixels(style.getPropertyValue("--vinyl-size"), 320);
    return {
      kind: "orbit",
      cssWidth,
      cssHeight,
      dpr,
      barCount: ORBIT_BAR_COUNT,
      centerX: cssLength(
        style.getPropertyValue("--vinyl-stage-center-x"),
        cssWidth,
        cssWidth / 2,
      ),
      centerY: cssLength(
        style.getPropertyValue("--vinyl-stage-center-y"),
        cssHeight,
        cssHeight / 2,
      ),
      innerRadius: vinylSize / 2 + clamp(8, cssWidth * 0.01, 12),
      rayLength: clamp(50, Math.min(cssHeight * 0.16, cssWidth * 0.11), 190),
      barWidth: clamp(8, cssWidth * 0.009, 17),
    };
  }

  const barCount = FLOOR_BAR_COUNT;
  const step = 100 / (barCount + 1);

  if (portraitMobile) {
    // Matches the portrait CSS box: left: 100%, bottom: -5.4dvh, width: 109dvh,
    // height: clamp(96px, 32vw, 180px), rotate(-90deg) around 0 100%.
    const boxWidth = cssHeight * 1.09;
    const boxHeight = clamp(96, cssWidth * 0.32, 180);
    const left = cssWidth;
    const boxBottom = cssHeight * 1.054;
    return {
      kind: "flat",
      cssWidth,
      cssHeight,
      dpr,
      barCount,
      step,
      left,
      boxWidth,
      boxHeight,
      boxBottom,
      pivotX: left,
      pivotY: boxBottom,
      rotation: -90 * DEG_TO_RAD,
    };
  }

  // Matches the landscape CSS box: left: -31%, bottom: -55%, width: 162%,
  // height: 150vh, rotate(-17deg) around 50% 100%; the <=600px breakpoint
  // widens the box to 196% and moves it to -48% (the center stays at 50%).
  const narrow = window.matchMedia("(max-width: 600px)").matches;
  const boxWidth = cssWidth * (narrow ? 1.96 : 1.62);
  const left = cssWidth * (narrow ? -0.48 : -0.31);
  const boxHeight = cssHeight * 1.5;
  const boxBottom = cssHeight * 1.55;
  return {
    kind: "flat",
    cssWidth,
    cssHeight,
    dpr,
    barCount,
    step,
    left,
    boxWidth,
    boxHeight,
    boxBottom,
    pivotX: left + boxWidth / 2,
    pivotY: boxBottom,
    rotation: FLOOR_TILT,
  };
}

export function drawCavaCanvas(
  canvas: HTMLCanvasElement,
  geometry: CavaGeometry,
  levels: Float32Array,
  activity: number,
): void {
  const context = canvas.getContext("2d");
  if (!context || geometry.cssWidth <= 0 || geometry.cssHeight <= 0) {
    return;
  }

  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.setTransform(geometry.dpr, 0, 0, geometry.dpr, 0, 0);

  if (geometry.kind === "orbit") {
    context.fillStyle = ORBIT_FILL;
    for (let index = 0; index < geometry.barCount; index += 1) {
      const level = clamp(levels[index] ?? 0, 0, 1) * activity;
      if (level <= 0.0005) {
        continue;
      }
      const height = geometry.rayLength * level;
      context.save();
      context.translate(geometry.centerX, geometry.centerY);
      context.rotate(((index + 0.5) * Math.PI * 2) / geometry.barCount);
      context.fillRect(
        -geometry.barWidth / 2,
        -(geometry.innerRadius + height),
        geometry.barWidth,
        height,
      );
      context.restore();
    }
    return;
  }

  context.fillStyle = FLOOR_FILL;
  context.save();
  context.translate(geometry.pivotX, geometry.pivotY);
  context.rotate(geometry.rotation);
  context.translate(-geometry.pivotX, -geometry.pivotY);
  context.beginPath();
  for (let index = 0; index < geometry.barCount; index += 1) {
    const level = clamp(levels[index] ?? 0, 0, 1) * activity;
    if (level <= 0.0005) {
      continue;
    }
    const x =
      geometry.left +
      (geometry.boxWidth * geometry.step * (index + 0.72)) / 100;
    const width = Math.max(
      (geometry.boxWidth * geometry.step * 0.5) / 100,
      MIN_BAR_WIDTH,
    );
    const height = geometry.boxHeight * level;
    const y = geometry.boxBottom - height;
    if (typeof context.roundRect === "function") {
      context.roundRect(x, y, width, height, [4, 4, 1, 1]);
    } else {
      context.rect(x, y, width, height);
    }
  }
  context.fill();
  context.restore();
}

function canvasPixelRatio(cssWidth: number, cssHeight: number): number {
  const deviceRatio = window.devicePixelRatio || 1;
  const preferred = Math.min(deviceRatio, MAX_CANVAS_DPR);
  const area = Math.max(1, cssWidth * cssHeight);
  return Math.min(preferred, Math.sqrt(MAX_CANVAS_PIXELS / area));
}

function cssPixels(value: string, fallback: number): number {
  const trimmed = value.trim();
  if (!trimmed.endsWith("px")) {
    return fallback;
  }
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function cssLength(value: string, basis: number, fallback: number): number {
  const trimmed = value.trim();
  if (trimmed.endsWith("%")) {
    const parsed = Number.parseFloat(trimmed);
    return Number.isFinite(parsed) ? (parsed / 100) * basis : fallback;
  }
  return cssPixels(trimmed, fallback);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
