import { useEffect, useRef, useState } from "preact/hooks";
import type { RGB } from "../lib/colors";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
  trackId: string;
  accent: RGB;
  secondary: RGB;
  enabled: boolean;
  suspended: boolean;
  onEnabledChange: (enabled: boolean) => void;
}

interface WipeState {
  active: boolean;
  progress: number;
  closing: boolean;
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
  progress: number;
  axisX: number;
  axisY: number;
}

const BAR_COUNT_DESKTOP = 72;
const BAR_COUNT_MOBILE = 44;
const SWIPE_THRESHOLD = 0.86;
const CAVA_ANGLE = 17;
const FRAME_INTERVAL_MS = 40;

export function Cava({
  analyser,
  playing,
  trackId,
  accent,
  secondary,
  enabled,
  suspended,
  onEnabledChange,
}: CavaProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const levelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT_DESKTOP));
  const fadesRef = useRef<Float32Array>(new Float32Array(BAR_COUNT_DESKTOP));
  const drawRef = useRef<() => void>(() => undefined);
  const gestureRef = useRef<Gesture | null>(null);
  const wipeRef = useRef<WipeState>({ active: false, progress: 0, closing: true });
  const enabledRef = useRef(enabled);
  const onEnabledChangeRef = useRef(onEnabledChange);
  const [holding, setHolding] = useState(false);
  const [dragging, setDragging] = useState(false);

  enabledRef.current = enabled;
  onEnabledChangeRef.current = onEnabledChange;

  useEffect(() => {
    levelsRef.current.fill(0);
    wipeRef.current = { active: false, progress: 0, closing: true };
  }, [trackId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) {
      return;
    }

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let frequencyData: Uint8Array<ArrayBuffer> | null = null;
    let lastFrame = 0;
    let cancelled = false;
    let cssWidth = Math.max(canvas.clientWidth, 1);
    let cssHeight = Math.max(canvas.clientHeight, 1);

    const draw = (now: number, advance: boolean) => {
      const width = cssWidth;
      const height = cssHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(width * ratio);
      const pixelHeight = Math.round(height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      const count = width < 700 ? BAR_COUNT_MOBILE : BAR_COUNT_DESKTOP;
      if (levelsRef.current.length !== count) {
        const resized = new Float32Array(count);
        resized.set(levelsRef.current.subarray(0, Math.min(count, levelsRef.current.length)));
        levelsRef.current = resized;
      }
      const levels = levelsRef.current;
      const wipe = wipeRef.current;
      if (fadesRef.current.length !== count) {
        fadesRef.current = new Float32Array(count);
      }
      const fades = fadesRef.current;

      if (advance && analyser) {
        if (!frequencyData || frequencyData.length !== analyser.frequencyBinCount) {
          frequencyData = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(frequencyData);
        const usableBins = Math.max(frequencyData.length - 3, 2);
        for (let index = 0; index < count; index += 1) {
          const fade = barFade(index, count, wipe);
          fades[index] = fade;
          if (fade > 0.001) {
            continue;
          }
          const position = index / Math.max(count - 1, 1);
          const bin = Math.min(
            frequencyData.length - 1,
            2 + Math.floor(position ** 1.62 * usableBins),
          );
          const previousBin = Math.max(0, bin - 1);
          const nextBin = Math.min(frequencyData.length - 1, bin + 1);
          const value = (frequencyData[previousBin] + frequencyData[bin] * 2 + frequencyData[nextBin]) / 4;
          const target = Math.min(1.32, (value / 255) ** 0.92 * 1.82);
          levels[index] = Math.max(target, levels[index] * 0.86);
        }
      } else {
        for (let index = 0; index < count; index += 1) {
          fades[index] = barFade(index, count, wipe);
        }
      }

      const baseline = height * 0.74;
      const barArea = height * 0.62;
      const step = width / (count + 1);
      const barWidth = Math.max(2, step * 0.53);
      const gradient = context.createLinearGradient(0, baseline - barArea, width, baseline);
      gradient.addColorStop(0, rgb(secondary, 0.74));
      gradient.addColorStop(0.42, rgb(accent, 1));
      gradient.addColorStop(0.82, rgb(accent, 0.84));
      gradient.addColorStop(1, rgb(secondary, 0.66));

      context.fillStyle = gradient;
      if (!wipe.active) {
        context.beginPath();
        for (let index = 0; index < count; index += 1) {
          const x = step * (index + 0.72);
          const value = levels[index];
          const shaped = 0.035 + Math.min(1, value) * 0.965;
          const barHeight = Math.max(2, barArea * shaped);
          const rounded = Math.min(barWidth / 2, 3);
          context.roundRect(x, baseline - barHeight, barWidth, barHeight, rounded);
        }
        context.fill();
      } else {
        for (let index = 0; index < count; index += 1) {
          const alpha = 1 - fades[index];
          if (alpha <= 0.002) {
            continue;
          }
          const x = step * (index + 0.72);
          const value = levels[index];
          const shaped = 0.035 + Math.min(1, value) * 0.965;
          const barHeight = Math.max(2, barArea * shaped);
          const rounded = Math.min(barWidth / 2, 3);
          context.globalAlpha = alpha;
          context.beginPath();
          context.roundRect(x, baseline - barHeight, barWidth, barHeight, rounded);
          context.fill();
        }
        context.globalAlpha = 1;
      }

      for (let index = 0; index < count; index += 1) {
        const alpha = 0.14 * (wipe.active ? 1 - fades[index] : 1);
        if (alpha <= 0.001) {
          continue;
        }
        const x = step * (index + 0.72);
        const barHeight = Math.max(2, barArea * levels[index]);
        context.globalAlpha = alpha;
        context.fillRect(x, baseline + 3, barWidth, Math.min(barHeight * 0.22, baseline + 3));
      }
      context.globalAlpha = 1;

      const baselineGradient = context.createLinearGradient(0, 0, width, 0);
      baselineGradient.addColorStop(0, rgb(secondary, 0));
      baselineGradient.addColorStop(0.34, rgb(secondary, 0.24));
      baselineGradient.addColorStop(0.65, rgb(accent, 0.32));
      baselineGradient.addColorStop(1, rgb(accent, 0));
      context.strokeStyle = baselineGradient;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0, baseline + 1.5);
      context.lineTo(width, baseline + 1.5);
      context.stroke();

      lastFrame = now;
    };

    drawRef.current = () => draw(performance.now(), false);
    const shouldAnimate = enabled && !suspended && playing && Boolean(analyser) && !reducedMotion;

    const loop = (now: number) => {
      if (cancelled) {
        return;
      }
      if (now - lastFrame >= FRAME_INTERVAL_MS) {
        draw(now, true);
      }
      frame = window.requestAnimationFrame(loop);
    };

    if (shouldAnimate) {
      frame = window.requestAnimationFrame(loop);
    } else {
      draw(performance.now(), false);
    }

    const observer = new ResizeObserver((entries) => {
      const size = entries[0]?.contentRect;
      if (!size || size.width <= 0 || size.height <= 0) {
        return;
      }
      cssWidth = size.width;
      cssHeight = size.height;
      draw(performance.now(), false);
    });
    observer.observe(canvas);

    return () => {
      cancelled = true;
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      observer.disconnect();
    };
  }, [accent, analyser, enabled, playing, secondary, suspended, trackId]);

  useEffect(() => {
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
      }

      const travel = gesture.closing
        ? Math.max(gesture.startX - gesture.left, gesture.width * 0.22)
        : Math.max(gesture.right - gesture.startX, gesture.width * 0.22);
      const progress = clamp(
        gesture.closing
          ? (gesture.startX - event.clientX) / travel
          : (event.clientX - gesture.startX) / travel,
        0,
        1,
      );
      gesture.progress = progress;
      wipeRef.current = { active: true, progress, closing: gesture.closing };

      const surface = surfaceRef.current;
      if (surface) {
        surface.dataset.cavaWipe = progress.toFixed(3);
        surface.dataset.cavaDirection = gesture.closing ? "closing" : "opening";
      }
      drawRef.current();
    };

    const finishGesture = (event: PointerEvent, cancelled: boolean) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) {
        return;
      }

      if (!cancelled && gesture.moved && gesture.progress >= SWIPE_THRESHOLD) {
        onEnabledChangeRef.current(!gesture.closing);
      }

      wipeRef.current.active = false;
      wipeRef.current.progress = 0;
      gestureRef.current = null;
      const surface = surfaceRef.current;
      if (surface) {
        delete surface.dataset.cavaWipe;
        delete surface.dataset.cavaDirection;
      }
      drawRef.current();
      setDragging(false);
      setHolding(false);
      document.documentElement.classList.remove("is-cava-gesture");
      window.getSelection()?.removeAllRanges();
    };

    const onUp = (event: PointerEvent) => finishGesture(event, false);
    const onCancel = (event: PointerEvent) => finishGesture(event, true);
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      document.documentElement.classList.remove("is-cava-gesture");
    };
  }, []);

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const target = event.target as Element | null;
    if (target?.closest("button, a, [data-gesture-ignore]")) {
      return;
    }
    const surface = surfaceRef.current;
    if (!surface || gestureRef.current) {
      return;
    }

    const bounds = visibleHorizontalBounds(surface);
    if (bounds.width < 48) {
      return;
    }
    const position = clamp((event.clientX - bounds.left) / bounds.width, 0, 1);
    const closing = enabledRef.current;
    if (closing ? position < 0.5 : position > 0.5) {
      return;
    }

    const axis = componentAxis(surface);
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("is-cava-gesture");
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: bounds.left,
      right: bounds.right,
      width: bounds.width,
      closing,
      moved: false,
      progress: 0,
      axisX: axis.x,
      axisY: axis.y,
    };
    wipeRef.current = { active: false, progress: 0, closing };
    setHolding(true);
  };

  return (
    <div
      ref={surfaceRef}
      className={`cava-surface ${enabled ? "is-on" : "is-off"} ${suspended ? "is-suspended" : ""} ${holding ? "is-cava-holding" : ""} ${dragging ? "is-cava-dragging" : ""}`}
      data-cava-enabled={enabled ? "true" : "false"}
      data-cava-suspended={suspended ? "true" : "false"}
      aria-hidden="true"
      onPointerDown={onPointerDown}
    >
      <div className="cava-stage">
        <div className="cava-blur" />
        <div className="cava-glow" />
        <canvas ref={canvasRef} />
        <div className="cava-reflection" />
      </div>
    </div>
  );
}

function barFade(index: number, count: number, wipe: WipeState): number {
  if (!wipe.active || wipe.progress <= 0) {
    return 0;
  }
  const position = index / Math.max(count - 1, 1);
  const feather = 1.35 / Math.max(count - 1, 1);
  const distance = wipe.closing
    ? position - (1 - wipe.progress - feather)
    : wipe.progress + feather - position;
  return clamp(distance / feather, 0, 1);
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

function rgb(color: RGB, alpha = 1): string {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}
