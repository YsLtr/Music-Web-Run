import type { CSSProperties } from "preact";
import { useEffect, useRef } from "preact/hooks";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
  orbital: boolean;
  compact: boolean;
}

const FLOOR_BAR_COUNT = 24;
const ORBIT_BAR_COUNT = 32;
const COMPACT_BAR_COUNT = 48;
const MAX_BAR_COUNT = Math.max(FLOOR_BAR_COUNT, ORBIT_BAR_COUNT, COMPACT_BAR_COUNT);
const TARGET_FPS = 60;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
const SPECTRUM_MIN_HZ = 55;
const SPECTRUM_MAX_HZ = 4500;
const CAVA_NOISE_REDUCTION = 0.77;
const CAVA_RELEASE_RETENTION = 0.95;
const SILENCE_LEVEL = 0.006;
const ACTIVITY_ATTACK_SECONDS = 0.16;
const ACTIVITY_RELEASE_SECONDS = 0.26;

export function Cava({ analyser, playing, orbital, compact }: CavaProps) {
  const barCount = orbital ? ORBIT_BAR_COUNT : compact ? COMPACT_BAR_COUNT : FLOOR_BAR_COUNT;
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const levelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const activityRef = useRef(0);
  const renderedLevelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let frequencyData: Uint8Array<ArrayBuffer> | null = null;
    let lastFrame = performance.now();
    let cancelled = false;

    const draw = (now: number) => {
      const levels = levelsRef.current;
      const rendered = renderedLevelsRef.current;
      const deltaSeconds = clamp((now - lastFrame) / 1000, 1 / 240, 0.1);
      const frameScale = deltaSeconds * TARGET_FPS;
      const attackRetention = CAVA_NOISE_REDUCTION ** frameScale;
      const releaseRetention = CAVA_RELEASE_RETENTION ** frameScale;
      const activityTarget = playing ? 1 : 0;
      const activitySeconds =
        activityTarget > activityRef.current
          ? ACTIVITY_ATTACK_SECONDS
          : ACTIVITY_RELEASE_SECONDS;
      activityRef.current =
        activityTarget +
        (activityRef.current - activityTarget) *
          Math.exp(-deltaSeconds / activitySeconds);
      if (activityRef.current < 0.0005) {
        activityRef.current = 0;
      }

      if (playing && analyser) {
        if (!frequencyData || frequencyData.length !== analyser.frequencyBinCount) {
          frequencyData = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(frequencyData);
        const binHz = analyser.context.sampleRate / analyser.fftSize;
        const spectrumRatio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
        for (let index = 0; index < barCount; index += 1) {
          const position = (index + 0.5) / barCount;
          const frequency = SPECTRUM_MIN_HZ * spectrumRatio ** position;
          const binPosition = clamp(frequency / binHz, 0, frequencyData.length - 1);
          const lowerBin = Math.floor(binPosition);
          const upperBin = Math.min(lowerBin + 1, frequencyData.length - 1);
          const binMix = binPosition - lowerBin;
          const value =
            frequencyData[lowerBin] * (1 - binMix) + frequencyData[upperBin] * binMix;
          const rawTarget = Math.min(1, (value / 255) ** 1.12 * 1.28);
          const target = rawTarget < SILENCE_LEVEL ? 0 : rawTarget;
          const retention =
            target > levels[index] ? attackRetention : releaseRetention;
          levels[index] =
            levels[index] * retention + target * (1 - retention);
        }
      } else {
        for (let index = 0; index < barCount; index += 1) {
          levels[index] *= releaseRetention;
          if (levels[index] < 0.0015) {
            levels[index] = 0;
          }
        }
      }

      for (let index = 0; index < barCount; index += 1) {
        const bar = barRefs.current[index];
        if (!bar) {
          continue;
        }
        const shaped = clamp(levels[index], 0, 1) * activityRef.current * 0.965;
        if (Math.abs(shaped - rendered[index]) < 0.001) {
          continue;
        }
        bar.style.setProperty("--cava-level", shaped.toFixed(3));
        rendered[index] = shaped;
      }
    };

    const hasLevels = () =>
      activityRef.current > 0.001 ||
      levelsRef.current.some((level) => level > 0.001);
    const shouldAnimate =
      Boolean(analyser) && !reducedMotion && (playing || hasLevels());

    const loop = (now: number) => {
      if (cancelled) {
        return;
      }
      if (now - lastFrame >= FRAME_INTERVAL_MS - 1) {
        draw(now);
        lastFrame = now;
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
  }, [analyser, barCount, playing]);

  const step = 100 / (barCount + 1);
  const bars = Array.from({ length: barCount }, (_, index) => (
    <span
      key={index}
      className="cava-spoke"
      style={
        {
          "--cava-angle": `${((index + 0.5) * 360) / barCount}deg`,
        } as CSSProperties
      }
    >
      <span
        ref={(element) => {
          barRefs.current[index] = element;
        }}
        className="cava-bar"
        style={
          {
            "--cava-left": `${step * (index + 0.72)}%`,
            "--cava-width": `${step * 0.5}%`,
          } as CSSProperties
        }
      />
    </span>
  ));

  return (
    <div
      className={`cava-surface ${playing ? "is-playing" : ""} ${orbital ? "is-orbital" : ""}`}
      data-cava-playing={playing ? "true" : "false"}
      data-cava-layout={orbital ? "orbit" : compact ? "column" : "floor"}
      data-cava-count={barCount}
      data-cava-angle="17"
      data-cava-render="flat-backdrop-brightness"
      aria-hidden="true"
    >
      <div className="cava-stage">
        <div className="cava-bars" key={orbital ? "orbit" : compact ? "column" : "floor"}>
          {bars}
        </div>
      </div>
    </div>
  );
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
