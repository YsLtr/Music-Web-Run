import { useEffect, useRef } from "preact/hooks";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
}

const BAR_COUNT = 24;
const TARGET_FPS = 60;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
const SPECTRUM_MIN_HZ = 55;
const SPECTRUM_MAX_HZ = 4500;
const CAVA_FRAME_RATE = 66;
const CAVA_NOISE_REDUCTION = 0.77;
const CAVA_FALL_STEP = 0.028;
const LEVEL_DEADBAND = 0.006;
const SILENCE_LEVEL = 0.012;
const ACTIVITY_ATTACK_SECONDS = 0.16;
const ACTIVITY_RELEASE_SECONDS = 0.26;

export function Cava({ analyser, playing }: CavaProps) {
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const levelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const envelopeRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const peakRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const fallRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const activityRef = useRef(0);
  const renderedLevelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let frequencyData: Uint8Array<ArrayBuffer> | null = null;
    let lastFrame = performance.now();
    let cancelled = false;

    const draw = (now: number) => {
      const levels = levelsRef.current;
      const envelopes = envelopeRef.current;
      const peaks = peakRef.current;
      const falls = fallRef.current;
      const rendered = renderedLevelsRef.current;
      const deltaSeconds = clamp((now - lastFrame) / 1000, 1 / 240, 0.1);
      const frameScale = deltaSeconds * TARGET_FPS;
      const frameRate = 1 / deltaSeconds;
      const frameRateModifier = CAVA_FRAME_RATE / frameRate;
      const gravityModifier =
        (frameRateModifier ** 2.5 * 2) / CAVA_NOISE_REDUCTION;
      const integralRetention = CAVA_NOISE_REDUCTION ** frameScale;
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
        for (let index = 0; index < BAR_COUNT; index += 1) {
          const position = (index + 0.5) / BAR_COUNT;
          const frequency = SPECTRUM_MIN_HZ * spectrumRatio ** position;
          const binPosition = clamp(frequency / binHz, 0, frequencyData.length - 1);
          const lowerBin = Math.floor(binPosition);
          const upperBin = Math.min(lowerBin + 1, frequencyData.length - 1);
          const binMix = binPosition - lowerBin;
          const value =
            frequencyData[lowerBin] * (1 - binMix) + frequencyData[upperBin] * binMix;
          const rawTarget = Math.min(1, (value / 255) ** 1.12 * 1.28);
          const target = rawTarget < SILENCE_LEVEL ? 0 : rawTarget;
          if (target < envelopes[index] - LEVEL_DEADBAND) {
            envelopes[index] = Math.max(
              0,
              peaks[index] * (1 - falls[index] ** 2 * gravityModifier),
            );
            falls[index] += CAVA_FALL_STEP * frameScale;
          } else {
            peaks[index] = target;
            falls[index] = 0;
            envelopes[index] = target;
          }
          levels[index] =
            levels[index] * integralRetention +
            envelopes[index] * (1 - integralRetention);
        }
      } else {
        for (let index = 0; index < BAR_COUNT; index += 1) {
          if (envelopes[index] > 0) {
            envelopes[index] = Math.max(
              0,
              peaks[index] * (1 - falls[index] ** 2 * gravityModifier),
            );
            falls[index] += CAVA_FALL_STEP * frameScale;
          }
          levels[index] =
            levels[index] * integralRetention +
            envelopes[index] * (1 - integralRetention);
          if (levels[index] < 0.0015) {
            levels[index] = 0;
            envelopes[index] = 0;
            peaks[index] = 0;
            falls[index] = 0;
          }
        }
      }

      for (let index = 0; index < BAR_COUNT; index += 1) {
        const bar = barRefs.current[index];
        if (!bar) {
          continue;
        }
        const shaped = clamp(levels[index], 0, 1) * activityRef.current * 0.965;
        if (Math.abs(shaped - rendered[index]) < 0.001) {
          continue;
        }
        bar.style.transform = `scaleY(${shaped.toFixed(3)})`;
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
  }, [analyser, playing]);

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
      }}
    />
  ));

  return (
    <div
      className={`cava-surface ${playing ? "is-playing" : ""}`}
      data-cava-playing={playing ? "true" : "false"}
      data-cava-angle="17"
      data-cava-render="flat-backdrop-brightness"
      aria-hidden="true"
    >
      <div className="cava-stage">
        <div className="cava-bars">{bars}</div>
      </div>
    </div>
  );
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
