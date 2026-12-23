/**
 * A tiny mirror of the background behind the Cava canvas.
 *
 * Cava used to rely on `mix-blend-mode: screen` against the live page
 * background. The blend forced Chromium to keep a full-screen compositing
 * group alive for every frame. The bars are translucent enough that we can
 * bake the screen result with a low-resolution copy of that background:
 * the remaining dependence on the real background is only
 * alpha * (1 - source / 255), which is roughly 1-2% of the background
 * variation for the current bar colors.
 *
 * The mirror reproduces the fixed background stack from base.css:
 *   .app-shell gradients -> .app-atmosphere -> .app-veil
 * It is refreshed only when the theme/cover/size changes, never per frame.
 */

export type CavaBackdropColor = readonly [number, number, number];

type RGB = [number, number, number];

const MIRROR_WIDTH = 96;
const FALLBACK_COLOR: RGB = [16, 18, 20];
const DEFAULT_ACCENT: RGB = [65, 162, 202];
const DEFAULT_SECONDARY: RGB = [126, 210, 230];

// These match the fixed color stops in base.css. Accent/secondary colors are
// read from the live CSS variables so theme changes are picked up automatically.
const APP_SHELL_LINEAR = ["#0f1113", "#171a1c", "#121516"] as const;
type GradientRGBA = readonly [number, number, number, number];
type LinearStop = readonly [number, GradientRGBA];
type LinearColorStop = readonly [number, string];

const VEIL_VERTICAL: readonly LinearStop[] = [
  [0, [10, 12, 14, 0.48]],
  [0.3, [11, 13, 15, 0.2]],
  [0.72, [10, 12, 14, 0.34]],
  [1, [9, 11, 13, 0.76]],
];
const VEIL_HORIZONTAL: readonly LinearStop[] = [
  [0, [8, 10, 12, 0.4]],
  [0.28, [8, 10, 12, 0]],
  [0.76, [8, 10, 12, 0]],
  [1, [8, 10, 12, 0.18]],
];

// Values from `.app-atmosphere` in base.css. The element's actual transformed
// box is measured from the DOM, so inset/scale changes are followed.
const ATMOSPHERE_FILTER = "saturate(1.22) brightness(0.54)";
const ATMOSPHERE_BLUR_PX = 64;

export class CavaBackdrop {
  private readonly surface: HTMLElement;
  private readonly root: HTMLElement;
  private readonly atmosphere: HTMLElement | null;
  private readonly veil: HTMLElement | null;
  private readonly onChange: () => void;
  private readonly mirror: HTMLCanvasElement;
  private readonly mirrorContext: CanvasRenderingContext2D | null;

  private observer: MutationObserver | null = null;
  private frame = 0;
  private transitionTimer = 0;
  private disposed = false;
  private pixels: Uint8ClampedArray | null = null;
  private mirrorWidth = 0;
  private mirrorHeight = 0;
  private cssWidth = 0;
  private cssHeight = 0;
  private signature = "";

  private coverUrl = "";
  private coverImage: HTMLImageElement | null = null;
  private coverRequest = 0;

  private _version = 0;

  constructor(surface: HTMLElement, onChange: () => void) {
    this.surface = surface;
    this.root = (surface.closest(".app-shell") as HTMLElement | null) ?? surface;
    this.atmosphere = this.root.querySelector<HTMLElement>(".app-atmosphere");
    this.veil = this.root.querySelector<HTMLElement>(".app-veil");
    this.onChange = onChange;
    this.mirror = document.createElement("canvas");
    this.mirrorContext = this.mirror.getContext("2d", { willReadFrequently: true });
  }

  get version(): number {
    return this._version;
  }

  start(): void {
    if (this.disposed) {
      return;
    }
    this.observer = new MutationObserver(() => this.scheduleRefresh());
    this.observer.observe(this.root, {
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    if (this.atmosphere) {
      this.observer.observe(this.atmosphere, {
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    }
    if (this.veil) {
      this.observer.observe(this.veil, {
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    }
    if (this.atmosphere) {
      this.atmosphere.addEventListener("transitionrun", this.handleTransition);
      this.atmosphere.addEventListener("transitionend", this.handleTransition);
    }
    this.refreshNow(true);
  }

  dispose(): void {
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    if (this.frame) {
      window.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    if (this.transitionTimer) {
      window.clearTimeout(this.transitionTimer);
      this.transitionTimer = 0;
    }
    if (this.atmosphere) {
      this.atmosphere.removeEventListener("transitionrun", this.handleTransition);
      this.atmosphere.removeEventListener("transitionend", this.handleTransition);
    }
    this.coverRequest += 1;
    this.pixels = null;
    this.signature = "";
  }

  /** Schedule a background sample for the next animation frame. */
  invalidate(): void {
    this.scheduleRefresh();
  }

  /** Representative background color at a CSS-pixel point in the surface. */
  sample(x: number, y: number): CavaBackdropColor {
    const pixels = this.pixels;
    if (!pixels || this.mirrorWidth <= 0 || this.mirrorHeight <= 0) {
      return FALLBACK_COLOR;
    }
    const scaleX = this.mirrorWidth / Math.max(1, this.cssWidth);
    const scaleY = this.mirrorHeight / Math.max(1, this.cssHeight);
    const clampedX = clamp(x, 0, Math.max(0, this.cssWidth - 0.0001)) * scaleX;
    const clampedY = clamp(y, 0, Math.max(0, this.cssHeight - 0.0001)) * scaleY;
    const x0 = Math.min(this.mirrorWidth - 1, Math.floor(clampedX));
    const y0 = Math.min(this.mirrorHeight - 1, Math.floor(clampedY));
    const x1 = Math.min(this.mirrorWidth - 1, x0 + 1);
    const y1 = Math.min(this.mirrorHeight - 1, y0 + 1);
    const tx = clampedX - x0;
    const ty = clampedY - y0;
    const i00 = (y0 * this.mirrorWidth + x0) * 4;
    const i10 = (y0 * this.mirrorWidth + x1) * 4;
    const i01 = (y1 * this.mirrorWidth + x0) * 4;
    const i11 = (y1 * this.mirrorWidth + x1) * 4;
    return [
      lerp2(pixels[i00], pixels[i10], pixels[i01], pixels[i11], tx, ty),
      lerp2(pixels[i00 + 1], pixels[i10 + 1], pixels[i01 + 1], pixels[i11 + 1], tx, ty),
      lerp2(pixels[i00 + 2], pixels[i10 + 2], pixels[i01 + 2], pixels[i11 + 2], tx, ty),
    ];
  }

  private readonly handleTransition = (): void => {
    this.scheduleRefresh();
  };

  private scheduleRefresh(): void {
    if (this.disposed || this.frame) {
      return;
    }
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0;
      this.refreshNow();
    });
  }

  private refreshNow(force = false): void {
    if (this.disposed) {
      return;
    }
    const context = this.mirrorContext;
    if (!context) {
      return;
    }
    const cssWidth = this.surface.clientWidth;
    const cssHeight = this.surface.clientHeight;
    if (cssWidth <= 0 || cssHeight <= 0) {
      return;
    }

    const rootStyle = window.getComputedStyle(this.root);
    const accent = parseRgbTriplet(
      rootStyle.getPropertyValue("--accent-rgb"),
      DEFAULT_ACCENT,
    );
    const secondary = parseRgbTriplet(
      rootStyle.getPropertyValue("--secondary-rgb"),
      DEFAULT_SECONDARY,
    );

    const atmosphere = this.atmosphere;
    const atmosphereStyle = atmosphere
      ? window.getComputedStyle(atmosphere)
      : null;
    const coverUrl = atmosphereStyle
      ? backgroundURL(atmosphereStyle.backgroundImage)
      : "";
    const atmosphereOpacity = atmosphereStyle
      ? clamp(Number.parseFloat(atmosphereStyle.opacity) || 0, 0, 1)
      : 0;
    this.ensureCover(coverUrl);

    const signature = [
      cssWidth,
      cssHeight,
      accent.join(","),
      secondary.join(","),
      coverUrl,
      atmosphereOpacity.toFixed(3),
      this.coverImage ? "1" : "0",
    ].join("|");
    if (!force && signature === this.signature) {
      this.scheduleTransitionPoll();
      return;
    }

    this.signature = signature;
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;

    const mirrorWidth = MIRROR_WIDTH;
    const mirrorHeight = Math.max(1, Math.round((mirrorWidth * cssHeight) / cssWidth));
    if (
      this.mirror.width !== mirrorWidth ||
      this.mirror.height !== mirrorHeight
    ) {
      this.mirror.width = mirrorWidth;
      this.mirror.height = mirrorHeight;
    }
    this.mirrorWidth = mirrorWidth;
    this.mirrorHeight = mirrorHeight;

    const sx = mirrorWidth / cssWidth;
    const sy = mirrorHeight / cssHeight;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, mirrorWidth, mirrorHeight);

    this.paintAppShell(context, mirrorWidth, mirrorHeight, accent, secondary);
    if (atmosphere && atmosphereOpacity > 0) {
      this.paintAtmosphere(context, atmosphere, atmosphereOpacity, sx, sy);
    }
    if (this.veil) {
      this.paintVeil(context, mirrorWidth, mirrorHeight, accent, secondary);
    }

    try {
      this.pixels = context.getImageData(0, 0, mirrorWidth, mirrorHeight).data;
    } catch {
      // A tainted canvas (unexpected cross-origin cover) must not break Cava.
      this.pixels = null;
    }
    this._version += 1;
    this.onChange();
    this.scheduleTransitionPoll();
  }

  private ensureCover(url: string): void {
    if (url === this.coverUrl) {
      return;
    }
    this.coverUrl = url;
    this.coverImage = null;
    this.coverRequest += 1;
    if (!url || !safeImageURL(url)) {
      return;
    }
    const request = this.coverRequest;
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      if (this.disposed || request !== this.coverRequest) {
        return;
      }
      this.coverImage = image;
      this.refreshNow(true);
    };
    image.onerror = () => {
      if (this.disposed || request !== this.coverRequest) {
        return;
      }
      this.coverImage = null;
      this.refreshNow(true);
    };
    image.src = url;
  }

  private scheduleTransitionPoll(): void {
    if (this.disposed || this.transitionTimer) {
      return;
    }
    if (!this.atmosphere || typeof this.atmosphere.getAnimations !== "function") {
      return;
    }
    const running = this.atmosphere
      .getAnimations()
      .some((animation) => animation.playState === "running");
    if (!running) {
      return;
    }
    this.transitionTimer = window.setTimeout(() => {
      this.transitionTimer = 0;
      if (!this.disposed) {
        this.refreshNow();
      }
    }, 120);
  }

  private paintAppShell(
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    accent: RGB,
    secondary: RGB,
  ): void {
    // linear-gradient(124deg, #0f1113 0%, #171a1c 48%, #121516 100%)
    const linear = linearGradient(
      context,
      width,
      height,
      124,
      [
        [0, APP_SHELL_LINEAR[0]],
        [0.48, APP_SHELL_LINEAR[1]],
        [1, APP_SHELL_LINEAR[2]],
      ],
    );
    context.fillStyle = linear;
    context.fillRect(0, 0, width, height);

    // radial-gradient(circle at 4% 106%, rgb(var(--secondary-rgb) / 0.045), transparent 36%)
    paintCircleGradient(
      context,
      width,
      height,
      0.04,
      1.06,
      secondary,
      0.045,
      0.36,
    );
    // radial-gradient(circle at 78% -18%, rgb(var(--accent-rgb) / 0.08), transparent 42%)
    paintCircleGradient(
      context,
      width,
      height,
      0.78,
      -0.18,
      accent,
      0.08,
      0.42,
    );
  }

  private paintAtmosphere(
    context: CanvasRenderingContext2D,
    atmosphere: HTMLElement,
    opacity: number,
    scaleX: number,
    scaleY: number,
  ): void {
    const image = this.coverImage;
    if (!image) {
      return;
    }
    const rootRect = this.root.getBoundingClientRect();
    const atmosphereRect = atmosphere.getBoundingClientRect();
    const width = atmosphereRect.width;
    const height = atmosphereRect.height;
    if (width <= 0 || height <= 0) {
      return;
    }
    const temp = document.createElement("canvas");
    temp.width = this.mirrorWidth;
    temp.height = this.mirrorHeight;
    const tempContext = temp.getContext("2d");
    if (!tempContext) {
      return;
    }
    const x = (atmosphereRect.left - rootRect.left) * scaleX;
    const y = (atmosphereRect.top - rootRect.top) * scaleY;
    const w = width * scaleX;
    const h = height * scaleY;
    const scale = atmosphereRect.width / Math.max(1, atmosphere.offsetWidth);
    const filter =
      typeof tempContext.filter === "string"
        ? `blur(${ATMOSPHERE_BLUR_PX * scale * scaleX}px) ${ATMOSPHERE_FILTER}`
        : "";
    if (filter) {
      tempContext.filter = filter;
    }
    drawCover(tempContext, image, x, y, w, h);
    tempContext.filter = "none";
    context.save();
    context.globalAlpha = opacity;
    context.drawImage(temp, 0, 0);
    context.restore();
  }

  private paintVeil(
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    accent: RGB,
    secondary: RGB,
  ): void {
    // The first background in the CSS list is painted on top; draw bottom-up.
    // linear-gradient(90deg, ...)
    paintLinearStops(
      context,
      width,
      height,
      90,
      VEIL_HORIZONTAL,
    );
    // linear-gradient(180deg, ...)
    paintLinearStops(
      context,
      width,
      height,
      180,
      VEIL_VERTICAL,
    );
    // radial-gradient(50% 44% at 12% 88%, rgb(var(--secondary-rgb) / 0.09), transparent 74%)
    paintEllipseGradient(
      context,
      width,
      height,
      0.5,
      0.44,
      0.12,
      0.88,
      secondary,
      0.09,
      0.74,
    );
    // radial-gradient(74% 62% at 76% 9%, rgb(var(--accent-rgb) / 0.18), transparent 63%)
    paintEllipseGradient(
      context,
      width,
      height,
      0.74,
      0.62,
      0.76,
      0.09,
      accent,
      0.18,
      0.63,
    );
  }
}

function linearGradient(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  angleDegrees: number,
  stops: readonly LinearColorStop[],
): CanvasGradient {
  const angle = (angleDegrees * Math.PI) / 180;
  const directionX = Math.sin(angle);
  const directionY = -Math.cos(angle);
  const length =
    Math.abs(width * directionX) + Math.abs(height * directionY);
  const centerX = width / 2;
  const centerY = height / 2;
  const gradient = context.createLinearGradient(
    centerX - (directionX * length) / 2,
    centerY - (directionY * length) / 2,
    centerX + (directionX * length) / 2,
    centerY + (directionY * length) / 2,
  );
  for (const [position, color] of stops) {
    gradient.addColorStop(position, color);
  }
  return gradient;
}

function paintLinearStops(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  angleDegrees: number,
  stops: readonly LinearStop[],
): void {
  const angle = (angleDegrees * Math.PI) / 180;
  const directionX = Math.sin(angle);
  const directionY = -Math.cos(angle);
  const length =
    Math.abs(width * directionX) + Math.abs(height * directionY);
  const centerX = width / 2;
  const centerY = height / 2;
  const gradient = context.createLinearGradient(
    centerX - (directionX * length) / 2,
    centerY - (directionY * length) / 2,
    centerX + (directionX * length) / 2,
    centerY + (directionY * length) / 2,
  );
  for (const [position, color] of stops) {
    gradient.addColorStop(
      position,
      `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${color[3]})`,
    );
  }
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
}

function paintCircleGradient(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  centerRatioX: number,
  centerRatioY: number,
  color: RGB,
  alpha: number,
  stop: number,
): void {
  const centerX = width * centerRatioX;
  const centerY = height * centerRatioY;
  const radius = Math.max(
    distance(centerX, centerY, 0, 0),
    distance(centerX, centerY, width, 0),
    distance(centerX, centerY, 0, height),
    distance(centerX, centerY, width, height),
  );
  const gradient = context.createRadialGradient(
    centerX,
    centerY,
    0,
    centerX,
    centerY,
    radius,
  );
  gradient.addColorStop(0, rgba(color, alpha));
  gradient.addColorStop(stop, rgba(color, 0));
  gradient.addColorStop(1, rgba(color, 0));
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
}

function paintEllipseGradient(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  radiusRatioX: number,
  radiusRatioY: number,
  centerRatioX: number,
  centerRatioY: number,
  color: RGB,
  alpha: number,
  stop: number,
): void {
  const centerX = width * centerRatioX;
  const centerY = height * centerRatioY;
  const radiusX = Math.max(1, width * radiusRatioX);
  const radiusY = Math.max(1, height * radiusRatioY);
  context.save();
  context.translate(centerX, centerY);
  context.scale(radiusX, radiusY);
  const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
  gradient.addColorStop(0, rgba(color, alpha));
  gradient.addColorStop(stop, rgba(color, 0));
  gradient.addColorStop(1, rgba(color, 0));
  context.fillStyle = gradient;
  context.fillRect(
    -centerX / radiusX,
    -centerY / radiusY,
    width / radiusX,
    height / radiusY,
  );
  context.restore();
}

function drawCover(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  if (sourceWidth <= 0 || sourceHeight <= 0 || width <= 0 || height <= 0) {
    return;
  }
  const sourceAspect = sourceWidth / sourceHeight;
  const targetAspect = width / height;
  let sx = 0;
  let sy = 0;
  let sw = sourceWidth;
  let sh = sourceHeight;
  if (sourceAspect > targetAspect) {
    sw = sourceHeight * targetAspect;
    sx = (sourceWidth - sw) / 2;
  } else if (sourceAspect < targetAspect) {
    sh = sourceWidth / targetAspect;
    sy = (sourceHeight - sh) / 2;
  }
  context.drawImage(image, sx, sy, sw, sh, x, y, width, height);
}

function backgroundURL(value: string): string {
  if (!value || value === "none") {
    return "";
  }
  const match = /url\((['"]?)(.*?)\1\)/.exec(value);
  return match?.[2] ?? "";
}

function safeImageURL(value: string): boolean {
  try {
    const url = new URL(value, window.location.href);
    return url.protocol === "blob:" || url.origin === window.location.origin;
  } catch {
    return false;
  }
}

function parseRgbTriplet(value: string, fallback: RGB): RGB {
  const parts = value.trim().split(/[\s,]+/).filter(Boolean).slice(0, 3);
  if (parts.length !== 3) {
    return fallback;
  }
  const red = Number(parts[0]);
  const green = Number(parts[1]);
  const blue = Number(parts[2]);
  if (![red, green, blue].every(Number.isFinite)) {
    return fallback;
  }
  return [
    clamp(Math.round(red), 0, 255),
    clamp(Math.round(green), 0, 255),
    clamp(Math.round(blue), 0, 255),
  ];
}

function rgba(color: RGB, alpha: number): string {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}

function distance(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x1 - x2, y1 - y2);
}

function lerp2(
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
): number {
  const top = a + (b - a) * tx;
  const bottom = c + (d - c) * tx;
  return Math.round(top + (bottom - top) * ty);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
