import { useEffect, useRef } from "preact/hooks";
import type { RGB } from "../lib/colors";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
  accent: RGB;
  secondary: RGB;
}

const BAR_COUNT = 24;
const FRAME_INTERVAL_MS = 40;
const SPECTRUM_MIN_HZ = 55;
const SPECTRUM_MAX_HZ = 4500;
const FALL_RATE = 0.86;

export function Cava({ analyser, playing, accent, secondary }: CavaProps) {
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const levelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const renderedLevelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let frequencyData: Uint8Array<ArrayBuffer> | null = null;
    let lastFrame = 0;
    let cancelled = false;

    const draw = (now: number) => {
      const levels = levelsRef.current;
      const rendered = renderedLevelsRef.current;

      if (playing && analyser) {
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
          const target = Math.min(1.12, (value / 255) ** 1.12 * 1.28);
          levels[index] = Math.max(target, levels[index] * FALL_RATE);
        }
      } else {
        for (let index = 0; index < BAR_COUNT; index += 1) {
          levels[index] = levels[index] < 0.002 ? 0 : levels[index] * FALL_RATE;
        }
      }

      for (let index = 0; index < BAR_COUNT; index += 1) {
        const bar = barRefs.current[index];
        if (!bar) {
          continue;
        }
        const shaped = Math.min(1, levels[index]) * 0.965;
        if (Math.abs(shaped - rendered[index]) < 0.001) {
          continue;
        }
        bar.style.transform = `scaleY(${shaped.toFixed(3)})`;
        rendered[index] = shaped;
      }

      lastFrame = now;
    };

    const hasLevels = () => levelsRef.current.some((level) => level > 0.001);
    const shouldAnimate =
      Boolean(analyser) && !reducedMotion && (playing || hasLevels());

    const loop = (now: number) => {
      if (cancelled) {
        return;
      }
      if (now - lastFrame >= FRAME_INTERVAL_MS) {
        draw(now);
      }
      if (playing || hasLevels()) {
        frame = window.requestAnimationFrame(loop);
      }
    };

    if (shouldAnimate) {
      frame = window.requestAnimationFrame(loop);
    }

    return () => {
      cancelled = true;
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [accent, analyser, playing, secondary]);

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
      className={`cava-surface ${playing ? "is-playing" : ""}`}
      data-cava-playing={playing ? "true" : "false"}
      data-cava-angle="17"
      aria-hidden="true"
    >
      <div className="cava-stage">
        <div className="cava-bars">{bars}</div>
      </div>
    </div>
  );
}

function barGradient(index: number, accent: RGB, secondary: RGB): string {
  const position = index / Math.max(BAR_COUNT - 1, 1);
  const mix = position <= 0.55 ? position / 0.55 : (1 - position) / 0.45;
  return `linear-gradient(180deg, ${rgb(secondary, 0.72)}, ${rgb(
    mixRGB(secondary, accent, clamp(mix, 0, 1)),
    0.88,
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

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function rgb(color: RGB, alpha = 1): string {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}
