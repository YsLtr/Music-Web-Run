import { useEffect, useRef, useState } from "preact/hooks";
import type { RGB } from "../lib/colors";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
  trackId: string;
  accent: RGB;
  secondary: RGB;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
}

interface Gesture {
  pointerId: number;
  startX: number;
  startY: number;
  left: number;
  right: number;
  width: number;
  closing: boolean;
  moved: boolean;
  completed: boolean;
  progress: number;
  axisX: number;
  axisY: number;
}

const BAR_COUNT = 24;
const SWIPE_THRESHOLD = 0.98;
const CAVA_ANGLE = 17;
const FRAME_INTERVAL_MS = 40;
const SPECTRUM_MIN_HZ = 80;
const SPECTRUM_MAX_HZ = 8000;
const DISPLAY_TOP_RATIO = 0.02;
const DISPLAY_BOTTOM_RATIO = 0.98;

export function Cava({
  analyser,
  playing,
  trackId,
  accent,
  secondary,
  enabled,
  onEnabledChange,
}: CavaProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const originRef = useRef<HTMLSpanElement>(null);
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const levelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const renderedLevelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const gestureRef = useRef<Gesture | null>(null);
  const enabledRef = useRef(enabled);
  const onEnabledChangeRef = useRef(onEnabledChange);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef(0);
  const [holding, setHolding] = useState(false);
  const [dragging, setDragging] = useState(false);

  enabledRef.current = enabled;
  onEnabledChangeRef.current = onEnabledChange;

  useEffect(() => {
    levelsRef.current.fill(0);
    renderedLevelsRef.current.fill(-1);
    for (const bar of barRefs.current) {
      if (bar) {
        bar.style.transform = "scaleY(0)";
      }
    }
  }, [trackId]);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let frequencyData: Uint8Array<ArrayBuffer> | null = null;
    let lastFrame = 0;
    let cancelled = false;

    const draw = (now: number, advance: boolean) => {
      const levels = levelsRef.current;
      const rendered = renderedLevelsRef.current;

      if (advance && playing && analyser) {
        if (!frequencyData || frequencyData.length !== analyser.frequencyBinCount) {
          frequencyData = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(frequencyData);
        const binHz = analyser.context.sampleRate / analyser.fftSize;
        const spectrumRatio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
        for (let index = 0; index < BAR_COUNT; index += 1) {
          const position = (index + 0.5) / BAR_COUNT;
          const frequency = SPECTRUM_MIN_HZ * spectrumRatio ** position;
          const binPosition = clamp(frequency / binHz, 0, frequencyData.length - 1);
          const lowerBin = Math.floor(binPosition);
          const upperBin = Math.min(lowerBin + 1, frequencyData.length - 1);
          const binMix = binPosition - lowerBin;
          const value =
            frequencyData[lowerBin] * (1 - binMix) + frequencyData[upperBin] * binMix;
          const target = Math.min(1.18, (value / 255) ** 1.25 * 1.32);
          levels[index] = Math.max(target, levels[index] * 0.86);
        }
      } else if (advance) {
        for (let index = 0; index < BAR_COUNT; index += 1) {
          levels[index] = levels[index] < 0.002 ? 0 : levels[index] * 0.82;
        }
      }

      for (let index = 0; index < BAR_COUNT; index += 1) {
        const bar = barRefs.current[index];
        if (!bar) {
          continue;
        }
        const shaped = Math.min(1, levels[index]) * 0.965;
        if (Math.abs(shaped - rendered[index]) < 0.002) {
          continue;
        }
        bar.style.transform = `scaleY(${shaped.toFixed(3)})`;
        rendered[index] = shaped;
      }

      lastFrame = now;
    };

    const hasLevels = () => levelsRef.current.some((level) => level > 0.001);
    const shouldAnimate =
      enabled && Boolean(analyser) && !reducedMotion && (playing || hasLevels());

    const loop = (now: number) => {
      if (cancelled) {
        return;
      }
      if (now - lastFrame >= FRAME_INTERVAL_MS) {
        draw(now, true);
      }
      if (playing || hasLevels()) {
        frame = window.requestAnimationFrame(loop);
      }
    };

    if (shouldAnimate) {
      frame = window.requestAnimationFrame(loop);
    } else {
      draw(performance.now(), false);
    }

    return () => {
      cancelled = true;
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [analyser, enabled, playing, trackId]);

  useEffect(() => {
    const surface = surfaceRef.current;
    const origin = originRef.current;
    const root = surface?.closest<HTMLElement>(".lyrics-view");
    if (!surface || !origin || !root) {
      return;
    }

    const armClickSuppression = () => {
      window.clearTimeout(suppressTimerRef.current);
      suppressClickRef.current = true;
      suppressTimerRef.current = window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 360);
    };

    const onDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }
      const target = event.target as Element | null;
      if (target?.closest("[data-gesture-ignore], .cava-return-hint") || gestureRef.current) {
        return;
      }
      const closing = enabledRef.current;
      const bounds = visibleHorizontalBounds(surface);
      if (closing) {
        const barIndex = visibleBarIndexAtPoint(
          barRefs.current,
          root.getBoundingClientRect(),
          event.clientX,
          event.clientY,
        );
        if (barIndex < 0) {
          return;
        }
      } else {
        if (!insideDisplayBand(surface, origin, event.clientX, event.clientY)) {
          return;
        }
        const position = clamp((event.clientX - bounds.left) / bounds.width, 0, 1);
        if (position > 0.14) {
          return;
        }
      }

      if (bounds.width < 48) {
        return;
      }

      const axis = componentAxis(surface);
      gestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: bounds.left,
        right: bounds.right,
        width: bounds.width,
        closing,
        moved: false,
        completed: false,
        progress: 0,
        axisX: axis.x,
        axisY: axis.y,
      };
      root.classList.add("is-cava-holding");
      setHolding(true);
    };

    const onMove = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) {
        return;
      }
      const deltaX = event.clientX - gesture.startX;
      const deltaY = event.clientY - gesture.startY;
      if (!gesture.moved && Math.hypot(deltaX, deltaY) < 8) {
        return;
      }

      const directional = gesture.closing
        ? -(deltaX * gesture.axisX + deltaY * gesture.axisY)
        : deltaX * gesture.axisX + deltaY * gesture.axisY;
      if (!gesture.moved && directional <= 3) {
        return;
      }

      event.preventDefault();
      if (!gesture.moved) {
        gesture.moved = true;
        setDragging(true);
        root.classList.add("is-cava-dragging");
        document.documentElement.classList.add("is-cava-gesture");
        window.getSelection()?.removeAllRanges();
      }
      armClickSuppression();

      const position = clamp(
        gesture.closing
          ? (gesture.right - event.clientX) / gesture.width
          : (event.clientX - gesture.left) / gesture.width,
        0,
        1,
      );
      gesture.progress = Math.max(gesture.progress, position);
      surface.dataset.cavaWipe = gesture.progress.toFixed(3);
      surface.dataset.cavaDirection = gesture.closing ? "closing" : "opening";
      if (
        gesture.closing &&
        !gesture.completed &&
        gesture.progress >= SWIPE_THRESHOLD
      ) {
        gesture.completed = true;
        onEnabledChangeRef.current(false);
      }
    };

    const finishGesture = (event: PointerEvent, cancelled: boolean) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) {
        return;
      }

      if (
        !cancelled &&
        gesture.moved &&
        !gesture.completed &&
        gesture.progress >= SWIPE_THRESHOLD
      ) {
        onEnabledChangeRef.current(!gesture.closing);
      }

      if (gesture.moved) {
        armClickSuppression();
      }
      gestureRef.current = null;
      delete surface.dataset.cavaWipe;
      delete surface.dataset.cavaDirection;
      setDragging(false);
      setHolding(false);
      root.classList.remove("is-cava-holding", "is-cava-dragging");
      document.documentElement.classList.remove("is-cava-gesture");
      window.getSelection()?.removeAllRanges();
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClickRef.current) {
        return;
      }
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const onUp = (event: PointerEvent) => finishGesture(event, false);
    const onCancel = (event: PointerEvent) => finishGesture(event, true);
    root.addEventListener("pointerdown", onDown);
    root.addEventListener("click", onClickCapture, true);
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.clearTimeout(suppressTimerRef.current);
      root.classList.remove("is-cava-holding", "is-cava-dragging");
      document.documentElement.classList.remove("is-cava-gesture");
    };
  }, []);

  const step = 100 / (BAR_COUNT + 1);
  const bars = Array.from({ length: BAR_COUNT }, (_, index) => (
    <span
      key={index}
      ref={(element) => {
        barRefs.current[index] = element;
      }}
      className="cava-bar"
      style={{
        left: `${step * (index + 0.72)}%`,
        width: `${step * 0.5}%`,
        backgroundImage: barGradient(index, accent, secondary),
      }}
    />
  ));

  return (
    <div
      ref={surfaceRef}
      className={`cava-surface ${enabled ? "is-on" : "is-off"} ${playing ? "is-playing" : ""} ${holding ? "is-cava-holding" : ""} ${dragging ? "is-cava-dragging" : ""}`}
      data-cava-enabled={enabled ? "true" : "false"}
      data-cava-playing={playing ? "true" : "false"}
      aria-hidden="true"
    >
      <div className="cava-stage">
        <div className="cava-glow" />
        <div className="cava-bars">{bars}</div>
        <div className="cava-reflection" />
      </div>
      <span ref={originRef} className="cava-origin" aria-hidden="true" />
    </div>
  );
}

function insideDisplayBand(
  surface: HTMLElement,
  origin: HTMLElement,
  clientX: number,
  clientY: number,
): boolean {
  const point = pointerToLocal(surface, origin, clientX, clientY);
  const height = Math.max(surface.clientHeight, 1);
  const top = -height * DISPLAY_BOTTOM_RATIO;
  const bottom = -height * DISPLAY_TOP_RATIO;
  return point.y >= top && point.y <= bottom;
}

function pointerToLocal(
  surface: HTMLElement,
  origin: HTMLElement,
  clientX: number,
  clientY: number,
): DOMPoint {
  const originRect = origin.getBoundingClientRect();
  const matrix = new DOMMatrixReadOnly(getComputedStyle(surface).transform);
  return matrix.inverse().transformPoint(
    new DOMPoint(clientX - originRect.left, clientY - originRect.top),
  );
}

function visibleHorizontalBounds(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const clip = element.closest<HTMLElement>(".lyrics-view")?.getBoundingClientRect();
  const left = Math.max(rect.left, clip?.left ?? 0);
  const right = Math.min(rect.right, clip?.right ?? window.innerWidth, window.innerWidth);
  return {
    left,
    right,
    width: Math.max(right - left, 1),
  };
}

function componentAxis(element: HTMLElement): { x: number; y: number } {
  const transform = getComputedStyle(element).transform;
  if (transform && transform !== "none") {
    try {
      const matrix = new DOMMatrixReadOnly(transform);
      const length = Math.hypot(matrix.a, matrix.b);
      if (length > 0.001) {
        return { x: matrix.a / length, y: matrix.b / length };
      }
    } catch {}
  }
  const radians = (CAVA_ANGLE * Math.PI) / 180;
  return { x: Math.cos(radians), y: -Math.sin(radians) };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function visibleBarIndexAtPoint(
  bars: Array<HTMLSpanElement | null>,
  clip: DOMRect,
  clientX: number,
  clientY: number,
): number {
  let visibleTop = Number.POSITIVE_INFINITY;
  let bestIndex = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < bars.length; index += 1) {
    const rect = bars[index]?.getBoundingClientRect();
    if (!rect || rect.height <= 2 || rect.bottom <= clip.top || rect.top >= clip.bottom) {
      continue;
    }
    visibleTop = Math.min(visibleTop, Math.max(rect.top, clip.top));
    const left = Math.max(rect.left - 14, clip.left);
    const right = Math.min(rect.right + 14, clip.right);
    if (clientX < left || clientX > right) {
      continue;
    }
    const distance = Math.abs(clientX - (left + right) / 2);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  if (
    bestIndex < 0 ||
    clientY < Math.max(clip.top, visibleTop - 16) ||
    clientY > clip.bottom
  ) {
    return -1;
  }
  return bestIndex;
}

function barGradient(index: number, accent: RGB, secondary: RGB): string {
  const position = index / Math.max(BAR_COUNT - 1, 1);
  const mix = position <= 0.55 ? position / 0.55 : (1 - position) / 0.45;
  return `linear-gradient(180deg, ${rgb(secondary, 0.78)}, ${rgb(
    mixRGB(secondary, accent, clamp(mix, 0, 1)),
  )})`;
}

function mixRGB(from: RGB, to: RGB, amount: number): RGB {
  const mix = clamp(amount, 0, 1);
  return [
    Math.round(from[0] + (to[0] - from[0]) * mix),
    Math.round(from[1] + (to[1] - from[1]) * mix),
    Math.round(from[2] + (to[2] - from[2]) * mix),
  ];
}

function rgb(color: RGB, alpha = 1): string {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}
