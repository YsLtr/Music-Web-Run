import { useEffect, useRef } from "preact/hooks";
import type { RGB } from "../lib/colors";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
  frozen: boolean;
  trackId: string;
  accent: RGB;
  secondary: RGB;
}

const BAR_COUNT_DESKTOP = 72;
const BAR_COUNT_MOBILE = 44;

export function Cava({ analyser, playing, frozen, trackId, accent, secondary }: CavaProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const levelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT_DESKTOP));
  const drawRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    levelsRef.current.fill(0);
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

    const draw = (now: number, advance: boolean) => {
      const width = Math.max(canvas.clientWidth, 1);
      const height = Math.max(canvas.clientHeight, 1);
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

      if (advance && analyser) {
        if (!frequencyData || frequencyData.length !== analyser.frequencyBinCount) {
          frequencyData = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(frequencyData);
        const usableBins = Math.max(frequencyData.length - 3, 2);
        for (let index = 0; index < count; index += 1) {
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

      context.globalAlpha = 0.14;
      for (let index = 0; index < count; index += 1) {
        const x = step * (index + 0.72);
        const barHeight = Math.max(2, barArea * levels[index]);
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
    const shouldAnimate = playing && !frozen && Boolean(analyser) && !reducedMotion;

    const loop = (now: number) => {
      if (cancelled) {
        return;
      }
      if (now - lastFrame >= 33) {
        draw(now, true);
      }
      frame = window.requestAnimationFrame(loop);
    };

    if (shouldAnimate) {
      frame = window.requestAnimationFrame(loop);
    } else {
      draw(performance.now(), false);
    }

    const onResize = () => drawRef.current();
    window.addEventListener("resize", onResize);
    return () => {
      cancelled = true;
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      window.removeEventListener("resize", onResize);
    };
  }, [accent, analyser, frozen, playing, secondary, trackId]);

  return (
    <div className="cava-stage" aria-hidden="true">
      <div
        className="cava-blur cava-blur-soft"
        style={{ backdropFilter: "blur(2px) saturate(0.9) brightness(0.82)" }}
      />
      <div
        className="cava-blur cava-blur-deep"
        style={{ backdropFilter: "blur(7px) saturate(0.8) brightness(0.72)" }}
      />
      <div className="cava-glow" />
      <canvas ref={canvasRef} />
      <div className="cava-reflection" />
    </div>
  );
}

function rgb(color: RGB, alpha = 1): string {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}
