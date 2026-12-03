import type { CSSProperties } from "preact";
import { useEffect, useRef } from "preact/hooks";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
  orbital: boolean;
}

const FLOOR_BAR_COUNT = 24;
const ORBIT_BAR_COUNT = 32;
const MAX_BAR_COUNT = Math.max(FLOOR_BAR_COUNT, ORBIT_BAR_COUNT);
const TARGET_FPS = 60;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
const SPECTRUM_MIN_HZ = 50;
const SPECTRUM_MAX_HZ = 10000;

const FLOOR_DB = -90;
const CEIL_DB = -10;
const NOISE_FLOOR_DB = -75;
const GATE_RANGE_DB = 12;

// cava's linear EQ uses roughly a +0.85 power tilt. A slightly softer exponent
// keeps the existing ambient look while compensating music's spectral rolloff.
const TILT_EXPONENT = 0.7;
const PEAK_WEIGHT = 0.62;
const RMS_WEIGHT = 1 - PEAK_WEIGHT;

const AGC_TARGET = 0.82;
const AGC_MIN = 0.4;
const AGC_MAX = 3;
const AGC_CUT_SECONDS = 0.5;
const AGC_BOOST_SECONDS = 8;
const AGC_PEAK_RELEASE_SECONDS = 2.5;

const CAVA_ATTACK_SECONDS = 0.04;
const CAVA_RELEASE_SECONDS = 0.22;
const SILENCE_LEVEL = 0.003;
const ACTIVITY_ATTACK_SECONDS = 0.16;
const ACTIVITY_RELEASE_SECONDS = 0.26;

interface CavaBand {
  bins: number[];
  weights: Float32Array;
  tiltDb: number;
}

export function Cava({ analyser, playing, orbital }: CavaProps) {
  const barCount = orbital ? ORBIT_BAR_COUNT : FLOOR_BAR_COUNT;
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const levelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const activityRef = useRef(0);
  const renderedLevelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const agcRef = useRef(1);
  const agcPeakRef = useRef(0);
  const analyserRef = useRef<AnalyserNode | null>(null);

  useEffect(() => {
    if (!analyser) {
      return;
    }

    if (analyserRef.current !== analyser) {
      analyserRef.current = analyser;
      agcRef.current = 1;
      agcPeakRef.current = 0;
    }

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const bands = buildBands(analyser, barCount);
    const frequencyData = new Float32Array(analyser.frequencyBinCount);
    const tiltedDbs = new Float32Array(MAX_BAR_COUNT);
    const gates = new Float32Array(MAX_BAR_COUNT);
    let frame = 0;
    let lastFrame = performance.now();
    let cancelled = false;
    renderedLevelsRef.current.fill(-1);

    const draw = (now: number) => {
      const levels = levelsRef.current;
      const rendered = renderedLevelsRef.current;
      const deltaSeconds = clamp((now - lastFrame) / 1000, 1 / 240, 0.1);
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

      if (playing) {
        analyser.getFloatFrequencyData(frequencyData);
        let strongest = 0;
        let secondStrongest = 0;

        for (let index = 0; index < barCount; index += 1) {
          const band = bands[index];
          let peak = 0;
          let power = 0;

          for (let binIndex = 0; binIndex < band.bins.length; binIndex += 1) {
            const decibels = frequencyData[band.bins[binIndex]];
            if (!Number.isFinite(decibels) || decibels < -160) {
              continue;
            }
            const amplitude = 10 ** (decibels / 20);
            const weight = band.weights[binIndex];
            const weightedAmplitude = amplitude * Math.sqrt(weight);
            if (weightedAmplitude > peak) {
              peak = weightedAmplitude;
            }
            power += amplitude * amplitude * weight;
          }

          const rms = Math.sqrt(power);
          const amplitude = peak * PEAK_WEIGHT + rms * RMS_WEIGHT;
          const rawDb = 20 * Math.log10(Math.max(amplitude, 1e-8));

          const gatePosition = clamp(
            (rawDb - NOISE_FLOOR_DB) / GATE_RANGE_DB,
            0,
            1,
          );
          const gate = gatePosition * gatePosition * (3 - 2 * gatePosition);
          gates[index] = gate;

          const tiltedDb = rawDb + band.tiltDb;
          tiltedDbs[index] = tiltedDb;
          if (gate > 0.05) {
            const level = (tiltedDb - FLOOR_DB) / (CEIL_DB - FLOOR_DB);
            if (level > strongest) {
              secondStrongest = strongest;
              strongest = level;
            } else if (level > secondStrongest) {
              secondStrongest = level;
            }
          }
        }

        const agcPeak = strongest * 0.8 + secondStrongest * 0.2;
        if (agcPeak > 0.02) {
          agcPeakRef.current = Math.max(
            agcPeak,
            agcPeakRef.current * Math.exp(-deltaSeconds / AGC_PEAK_RELEASE_SECONDS),
          );
          const targetGain = clamp(
            AGC_TARGET / Math.max(agcPeakRef.current, 0.04),
            AGC_MIN,
            AGC_MAX,
          );
          const gainSeconds =
            targetGain < agcRef.current ? AGC_CUT_SECONDS : AGC_BOOST_SECONDS;
          agcRef.current +=
            (targetGain - agcRef.current) *
            (1 - Math.exp(-deltaSeconds / gainSeconds));
        } else {
          agcPeakRef.current *= Math.exp(-deltaSeconds / AGC_PEAK_RELEASE_SECONDS);
          agcRef.current +=
            (1 - agcRef.current) * (1 - Math.exp(-deltaSeconds / 4));
        }

        const agcDb = 20 * Math.log10(agcRef.current);
        for (let index = 0; index < barCount; index += 1) {
          const level = clamp(
            (tiltedDbs[index] + agcDb - FLOOR_DB) / (CEIL_DB - FLOOR_DB),
            0,
            1,
          );
          const rawTarget = level * gates[index];
          const target = rawTarget < SILENCE_LEVEL ? 0 : rawTarget;
          const envelopeSeconds =
            target > levels[index] ? CAVA_ATTACK_SECONDS : CAVA_RELEASE_SECONDS;
          const envelope = 1 - Math.exp(-deltaSeconds / envelopeSeconds);
          levels[index] += (target - levels[index]) * envelope;
          if (levels[index] < 0.0015) {
            levels[index] = 0;
          }
        }
      } else {
        agcPeakRef.current *= Math.exp(-deltaSeconds / AGC_PEAK_RELEASE_SECONDS);
        agcRef.current +=
          (1 - agcRef.current) * (1 - Math.exp(-deltaSeconds / 4));
        for (let index = 0; index < barCount; index += 1) {
          const envelope = 1 - Math.exp(-deltaSeconds / CAVA_RELEASE_SECONDS);
          levels[index] -= levels[index] * envelope;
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
    const shouldAnimate = !reducedMotion && (playing || hasLevels());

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
      data-cava-layout={orbital ? "orbit" : "floor"}
      data-cava-count={barCount}
      data-cava-angle="17"
      data-cava-render="flat-backdrop-brightness"
      aria-hidden="true"
    >
      <div className="cava-stage">
        <div className="cava-bars" key={orbital ? "orbit" : "floor"}>
          {bars}
        </div>
      </div>
    </div>
  );
}

function buildBands(analyser: AnalyserNode, barCount: number): CavaBand[] {
  const binHz = analyser.context.sampleRate / analyser.fftSize;
  const lastBin = analyser.frequencyBinCount - 1;
  const spectrumRatio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
  const bands: CavaBand[] = [];
  let lowerFrequency = SPECTRUM_MIN_HZ;

  for (let index = 0; index < barCount; index += 1) {
    const idealUpperFrequency =
      SPECTRUM_MIN_HZ * spectrumRatio ** ((index + 1) / barCount);
    // cava enforces at least one FFT bin per band so the lowest bars do not
    // collapse onto the same bin. This slightly widens the first low bands.
    const upperFrequency = Math.min(
      SPECTRUM_MAX_HZ,
      Math.max(idealUpperFrequency, lowerFrequency + binHz),
    );
    const firstBin = clamp(
      Math.floor((lowerFrequency - binHz / 2) / binHz),
      0,
      lastBin,
    );
    const lastBandBin = clamp(
      Math.ceil((upperFrequency + binHz / 2) / binHz),
      0,
      lastBin,
    );
    const bins: number[] = [];
    const rawWeights: number[] = [];
    let totalWeight = 0;

    for (let bin = firstBin; bin <= lastBandBin; bin += 1) {
      const binLower = (bin - 0.5) * binHz;
      const binUpper = (bin + 0.5) * binHz;
      const overlap =
        Math.min(upperFrequency, binUpper) - Math.max(lowerFrequency, binLower);
      if (overlap > 0) {
        bins.push(bin);
        rawWeights.push(overlap);
        totalWeight += overlap;
      }
    }

    if (totalWeight <= 0) {
      const centerFrequency = Math.sqrt(lowerFrequency * upperFrequency);
      bins.push(clamp(Math.round(centerFrequency / binHz), 0, lastBin));
      rawWeights.push(1);
      totalWeight = 1;
    }

    const weights = new Float32Array(rawWeights.length);
    for (let binIndex = 0; binIndex < rawWeights.length; binIndex += 1) {
      weights[binIndex] = rawWeights[binIndex] / totalWeight;
    }

    const centerFrequency = Math.sqrt(lowerFrequency * upperFrequency);
    const tiltDb =
      TILT_EXPONENT * 20 * Math.log10(centerFrequency / SPECTRUM_MIN_HZ);
    bands.push({ bins, weights, tiltDb });
    lowerFrequency = upperFrequency;
  }

  return bands;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
