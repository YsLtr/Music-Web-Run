const DEG_TO_RAD = Math.PI / 180;
const FLOOR_TILT = -17 * DEG_TO_RAD;
const MAX_CANVAS_PIXELS = 4_000_000;
const MAX_CANVAS_DPR = 1.5;
const MIN_BAR_WIDTH = 3;
const FLOOR_BAR_COUNT = 24;
const ORBIT_BAR_COUNT = 32;
const DIRTY_PADDING = 2;
const ORBIT_CANVAS_PADDING = 4;

type RGB = [number, number, number];

// Original source colors and effective opacity (bar alpha * old stage opacity).
// The stage opacity was removed from CSS and folded into these values so the
// pre-baked screen colors need no opacity compositing group.
const FLOOR_SOURCE: RGB = [204, 238, 248];
const ORBIT_SOURCE: RGB = [210, 241, 250];
const FLOOR_SOURCE_ALPHA = 0.2976 * 0.56; // 0.48 * 0.62 * 0.56
const ORBIT_SOURCE_ALPHA = 0.432 * 0.76; // 0.6 * 0.72 * 0.76
const FALLBACK_BACKDROP: RGB = [16, 18, 20];

export type CavaBackdropSampler = (
  x: number,
  y: number,
) => readonly [number, number, number];

export interface CavaCropBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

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
  barXs: Float32Array;
  barWidth: number;
  canvasLeft: number;
  canvasTop: number;
  canvasWidth: number;
  canvasHeight: number;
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
  barAngles: Float32Array;
  canvasLeft: number;
  canvasTop: number;
  canvasWidth: number;
  canvasHeight: number;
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
    const barCount = ORBIT_BAR_COUNT;
    const centerX = cssLength(
      style.getPropertyValue("--vinyl-stage-center-x"),
      cssWidth,
      cssWidth / 2,
    );
    const centerY = cssLength(
      style.getPropertyValue("--vinyl-stage-center-y"),
      cssHeight,
      cssHeight / 2,
    );
    const innerRadius = vinylSize / 2 + clamp(8, cssWidth * 0.01, 12);
    const rayLength = clamp(50, Math.min(cssHeight * 0.16, cssWidth * 0.11), 190);
    const barWidth = clamp(8, cssWidth * 0.009, 17);
    const radius = innerRadius + rayLength + barWidth / 2 + ORBIT_CANVAS_PADDING;
    const bounds = alignedBounds(
      centerX - radius,
      centerY - radius,
      centerX + radius,
      centerY + radius,
      cssWidth,
      cssHeight,
      dpr,
    );
    const barAngles = new Float32Array(barCount);
    for (let index = 0; index < barCount; index += 1) {
      barAngles[index] = ((index + 0.5) * Math.PI * 2) / barCount;
    }
    return {
      kind: "orbit",
      cssWidth,
      cssHeight,
      dpr,
      barCount,
      centerX,
      centerY,
      innerRadius,
      rayLength,
      barWidth,
      barAngles,
      canvasLeft: bounds.left,
      canvasTop: bounds.top,
      canvasWidth: bounds.width,
      canvasHeight: bounds.height,
    };
  }

  const barCount = FLOOR_BAR_COUNT;
  const step = 100 / (barCount + 1);
  const barWidthOf = (boxWidth: number) =>
    Math.max((boxWidth * step * 0.5) / 100, MIN_BAR_WIDTH);

  if (portraitMobile) {
    // Matches the portrait CSS box: left: 100%, bottom: -5.4dvh, width: 109dvh,
    // height: clamp(96px, 32vw, 180px), rotate(-90deg) around 0 100%.
    const boxWidth = cssHeight * 1.09;
    const boxHeight = clamp(96, cssWidth * 0.32, 180);
    const left = cssWidth;
    const boxBottom = cssHeight * 1.054;
    return flatGeometry({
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
      barWidth: barWidthOf(boxWidth),
    });
  }

  // Matches the landscape CSS box: left: -31%, bottom: -55%, width: 162%,
  // height: 150vh, rotate(-17deg) around 50% 100%; the <=600px breakpoint
  // widens the box to 196% and moves it to -48% (the center stays at 50%).
  const narrow = window.matchMedia("(max-width: 600px)").matches;
  const boxWidth = cssWidth * (narrow ? 1.96 : 1.62);
  const left = cssWidth * (narrow ? -0.48 : -0.31);
  const boxHeight = cssHeight * 1.5;
  const boxBottom = cssHeight * 1.55;
  return flatGeometry({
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
    barWidth: barWidthOf(boxWidth),
  });
}

function flatGeometry(args: {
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
  barWidth: number;
}): CavaFlatGeometry {
  const barXs = new Float32Array(args.barCount);
  for (let index = 0; index < args.barCount; index += 1) {
    barXs[index] =
      args.left +
      (args.boxWidth * args.step * (index + 0.72)) / 100;
  }
  return {
    kind: "flat",
    cssWidth: args.cssWidth,
    cssHeight: args.cssHeight,
    dpr: args.dpr,
    barCount: args.barCount,
    step: args.step,
    left: args.left,
    boxWidth: args.boxWidth,
    boxHeight: args.boxHeight,
    boxBottom: args.boxBottom,
    pivotX: args.pivotX,
    pivotY: args.pivotY,
    rotation: args.rotation,
    barXs,
    barWidth: args.barWidth,
    canvasLeft: 0,
    canvasTop: 0,
    canvasWidth: args.cssWidth,
    canvasHeight: args.cssHeight,
  };
}

/**
 * Build the per-bar fill style with the backdrop screen result already baked in.
 *
 * screen(S, B) is linear in B, and the final color is
 *   alpha * screen(S, B) + (1 - alpha) * B.
 * The (1 - alpha) * B term is still supplied by the real page behind the
 * canvas. Only the small alpha * screen(S, B) term is approximated here with
 * a representative backdrop color. For the current low effective alpha this
 * removes the full-screen blend without changing the visible result.
 */
export function createCavaBarFills(
  geometry: CavaGeometry,
  sample: CavaBackdropSampler = () => FALLBACK_BACKDROP,
): string[] {
  const source = geometry.kind === "orbit" ? ORBIT_SOURCE : FLOOR_SOURCE;
  const alpha =
    geometry.kind === "orbit" ? ORBIT_SOURCE_ALPHA : FLOOR_SOURCE_ALPHA;
  const fills = new Array<string>(geometry.barCount);

  for (let index = 0; index < geometry.barCount; index += 1) {
    const point = representativeBarPoint(geometry, index);
    const backdrop = sample(point.x, point.y);
    fills[index] = `rgba(${screenChannel(source[0], backdrop[0])}, ${screenChannel(source[1], backdrop[1])}, ${screenChannel(source[2], backdrop[2])}, ${alpha})`;
  }
  return fills;
}

function representativeBarPoint(
  geometry: CavaGeometry,
  index: number,
): { x: number; y: number } {
  if (geometry.kind === "orbit") {
    const angle = geometry.barAngles[index] ?? 0;
    const radius = geometry.innerRadius + geometry.rayLength / 2;
    return {
      x: geometry.centerX + Math.sin(angle) * radius,
      y: geometry.centerY - Math.cos(angle) * radius,
    };
  }

  const x = (geometry.barXs[index] ?? geometry.left) + geometry.barWidth / 2;
  const localY = geometry.boxBottom - geometry.boxHeight / 2;
  const cos = Math.cos(geometry.rotation);
  const sin = Math.sin(geometry.rotation);
  const dx = x - geometry.pivotX;
  const dy = localY - geometry.pivotY;
  return {
    x: geometry.pivotX + dx * cos - dy * sin,
    y: geometry.pivotY + dx * sin + dy * cos,
  };
}

/**
 * Visible screen-space envelope of the floor bars. The returned box is padded,
 * clamped to the viewport and aligned to the DPR pixel grid. It is intentionally
 * conservative (axis-aligned bounds of each bar), which is all a canvas crop
 * can use.
 */
export function measureCavaFloorCrop(
  geometry: CavaFlatGeometry,
  levels: Float32Array,
  padding: number,
  out: CavaCropBox,
): boolean {
  const cos = Math.cos(geometry.rotation);
  const sin = Math.sin(geometry.rotation);
  let minX = geometry.cssWidth;
  let minY = geometry.cssHeight;
  let maxX = 0;
  let maxY = 0;
  let any = false;

  for (let index = 0; index < geometry.barCount; index += 1) {
    const level = clamp(levels[index] ?? 0, 0, 1);
    if (level <= 0.0005) {
      continue;
    }
    const x0 = geometry.barXs[index] ?? geometry.left;
    const x1 = x0 + geometry.barWidth;
    const top = geometry.boxBottom - geometry.boxHeight * level;
    const bottom = geometry.boxBottom;
    let barMinX = Number.POSITIVE_INFINITY;
    let barMinY = Number.POSITIVE_INFINITY;
    let barMaxX = Number.NEGATIVE_INFINITY;
    let barMaxY = Number.NEGATIVE_INFINITY;
    for (let corner = 0; corner < 4; corner += 1) {
      const x = corner === 0 || corner === 2 ? x0 : x1;
      const y = corner < 2 ? top : bottom;
      const dx = x - geometry.pivotX;
      const dy = y - geometry.pivotY;
      const sx = geometry.pivotX + dx * cos - dy * sin;
      const sy = geometry.pivotY + dx * sin + dy * cos;
      if (sx < barMinX) barMinX = sx;
      if (sx > barMaxX) barMaxX = sx;
      if (sy < barMinY) barMinY = sy;
      if (sy > barMaxY) barMaxY = sy;
    }
    const left = Math.max(0, barMinX);
    const topEdge = Math.max(0, barMinY);
    const right = Math.min(geometry.cssWidth, barMaxX);
    const bottomEdge = Math.min(geometry.cssHeight, barMaxY);
    if (left >= right || topEdge >= bottomEdge) {
      continue;
    }
    any = true;
    if (left < minX) minX = left;
    if (topEdge < minY) minY = topEdge;
    if (right > maxX) maxX = right;
    if (bottomEdge > maxY) maxY = bottomEdge;
  }

  if (!any) {
    return false;
  }
  const bounds = alignedBounds(
    minX - padding,
    minY - padding,
    maxX + padding,
    maxY + padding,
    geometry.cssWidth,
    geometry.cssHeight,
    geometry.dpr,
  );
  out.left = bounds.left;
  out.top = bounds.top;
  out.width = bounds.width;
  out.height = bounds.height;
  return true;
}

/** Expand a crop by a stability margin while staying inside the viewport. */
export function expandCavaCrop(
  geometry: CavaFlatGeometry,
  crop: CavaCropBox,
  margin: number,
  out: CavaCropBox,
): void {
  const bounds = alignedBounds(
    crop.left - margin,
    crop.top - margin,
    crop.left + crop.width + margin,
    crop.top + crop.height + margin,
    geometry.cssWidth,
    geometry.cssHeight,
    geometry.dpr,
  );
  out.left = bounds.left;
  out.top = bounds.top;
  out.width = bounds.width;
  out.height = bounds.height;
}

export function drawCavaCanvas(
  canvas: HTMLCanvasElement,
  geometry: CavaGeometry,
  levels: Float32Array,
  previousHeights: Float32Array,
  fills: readonly string[],
  fullClear: boolean,
  originLeft: number = geometry.canvasLeft,
  originTop: number = geometry.canvasTop,
): void {
  const context = canvas.getContext("2d");
  if (!context || geometry.cssWidth <= 0 || geometry.cssHeight <= 0) {
    return;
  }

  if (fullClear) {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    previousHeights.fill(0);
  } else {
    clearDirtyBars(
      context,
      geometry,
      levels,
      previousHeights,
      originLeft,
      originTop,
    );
  }

  context.setTransform(geometry.dpr, 0, 0, geometry.dpr, 0, 0);
  if (originLeft !== 0 || originTop !== 0) {
    context.translate(-originLeft, -originTop);
  }
  drawBars(context, geometry, levels, fills, previousHeights);
}

function clearDirtyBars(
  context: CanvasRenderingContext2D,
  geometry: CavaGeometry,
  levels: Float32Array,
  previousHeights: Float32Array,
  originLeft: number,
  originTop: number,
): void {
  context.setTransform(geometry.dpr, 0, 0, geometry.dpr, 0, 0);
  if (originLeft !== 0 || originTop !== 0) {
    context.translate(-originLeft, -originTop);
  }

  if (geometry.kind === "orbit") {
    for (let index = 0; index < geometry.barCount; index += 1) {
      const height = barHeight(geometry, index, levels);
      const maxHeight = Math.max(previousHeights[index] ?? 0, height);
      if (maxHeight <= 0) {
        continue;
      }
      context.save();
      context.translate(geometry.centerX, geometry.centerY);
      context.rotate(geometry.barAngles[index] ?? 0);
      context.clearRect(
        -geometry.barWidth / 2 - DIRTY_PADDING,
        -(geometry.innerRadius + maxHeight) - DIRTY_PADDING,
        geometry.barWidth + DIRTY_PADDING * 2,
        maxHeight + DIRTY_PADDING * 2,
      );
      context.restore();
    }
    return;
  }

  context.save();
  context.translate(geometry.pivotX, geometry.pivotY);
  context.rotate(geometry.rotation);
  context.translate(-geometry.pivotX, -geometry.pivotY);
  for (let index = 0; index < geometry.barCount; index += 1) {
    const height = barHeight(geometry, index, levels);
    const maxHeight = Math.max(previousHeights[index] ?? 0, height);
    if (maxHeight <= 0) {
      continue;
    }
    context.clearRect(
      (geometry.barXs[index] ?? geometry.left) - DIRTY_PADDING,
      geometry.boxBottom - maxHeight - DIRTY_PADDING,
      geometry.barWidth + DIRTY_PADDING * 2,
      maxHeight + DIRTY_PADDING * 2,
    );
  }
  context.restore();
}

function drawBars(
  context: CanvasRenderingContext2D,
  geometry: CavaGeometry,
  levels: Float32Array,
  fills: readonly string[],
  previousHeights: Float32Array,
): void {
  if (geometry.kind === "orbit") {
    for (let index = 0; index < geometry.barCount; index += 1) {
      const height = barHeight(geometry, index, levels);
      if (height > 0) {
        context.save();
        context.translate(geometry.centerX, geometry.centerY);
        context.rotate(geometry.barAngles[index] ?? 0);
        context.fillStyle = fills[index] ?? "";
        context.fillRect(
          -geometry.barWidth / 2,
          -(geometry.innerRadius + height),
          geometry.barWidth,
          height,
        );
        context.restore();
      }
      previousHeights[index] = height;
    }
    return;
  }

  context.save();
  context.translate(geometry.pivotX, geometry.pivotY);
  context.rotate(geometry.rotation);
  context.translate(-geometry.pivotX, -geometry.pivotY);
  for (let index = 0; index < geometry.barCount; index += 1) {
    const height = barHeight(geometry, index, levels);
    if (height > 0) {
      const x = geometry.barXs[index] ?? geometry.left;
      context.fillStyle = fills[index] ?? "";
      context.beginPath();
      if (typeof context.roundRect === "function") {
        context.roundRect(
          x,
          geometry.boxBottom - height,
          geometry.barWidth,
          height,
          [4, 4, 1, 1],
        );
      } else {
        context.rect(
          x,
          geometry.boxBottom - height,
          geometry.barWidth,
          height,
        );
      }
      context.fill();
    }
    previousHeights[index] = height;
  }
  context.restore();
}

function barHeight(
  geometry: CavaGeometry,
  index: number,
  levels: Float32Array,
): number {
  const level = clamp(levels[index] ?? 0, 0, 1);
  if (level <= 0.0005) {
    return 0;
  }
  return geometry.kind === "orbit"
    ? geometry.rayLength * level
    : geometry.boxHeight * level;
}

function screenChannel(source: number, backdrop: number): number {
  return Math.round(Math.max(0, Math.min(255, 255 - ((255 - source) * (255 - backdrop)) / 255)));
}

function alignedBounds(
  left: number,
  top: number,
  right: number,
  bottom: number,
  width: number,
  height: number,
  dpr: number,
): { left: number; top: number; width: number; height: number } {
  const unit = 1 / Math.max(0.0001, dpr);
  const alignedLeft = clamp(Math.floor(left * dpr) * unit, 0, width);
  const alignedTop = clamp(Math.floor(top * dpr) * unit, 0, height);
  const alignedRight = clamp(Math.ceil(right * dpr) * unit, 0, width);
  const alignedBottom = clamp(Math.ceil(bottom * dpr) * unit, 0, height);
  return {
    left: alignedLeft,
    top: alignedTop,
    width: Math.max(unit, alignedRight - alignedLeft),
    height: Math.max(unit, alignedBottom - alignedTop),
  };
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
