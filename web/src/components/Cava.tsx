import { useCallback, useEffect, useLayoutEffect, useRef } from "preact/hooks";
import {
  createCavaBarFills,
  drawCavaCanvas,
  expandCavaCrop,
  measureCavaFloorCrop,
  measureCavaGeometry,
  type CavaBackdropSampler,
  type CavaCropBox,
  type CavaFlatGeometry,
  type CavaGeometry,
} from "../lib/cavaCanvas";
import { CavaBackdrop } from "../lib/cavaBackdrop";
import {
  isVisualActivityActive,
  subscribeVisualActivity,
} from "../lib/visualActivity";

interface CavaProps {
  analyser: AnalyserNode | null;
  playing: boolean;
  orbital: boolean;
  portraitMobile: boolean;
}

const FLOOR_BAR_COUNT = 24;
const ORBIT_BAR_COUNT = 32;
const MAX_BAR_COUNT = Math.max(FLOOR_BAR_COUNT, ORBIT_BAR_COUNT);
const SIMULATION_FPS = 60;
const SIMULATION_STEP_SECONDS = 1 / SIMULATION_FPS;
const MAX_SIMULATION_STEPS = 4;
const MAX_FRAME_DELTA_SECONDS = 0.25;
const FLOOR_CROP_PADDING = 4;
const FLOOR_CROP_HEADROOM = 24;
const FLOOR_CROP_SHRINK_DELAY_MS = 500;
const SPECTRUM_MIN_HZ = 50;
const SPECTRUM_MAX_HZ = 10000;

// cava's decibel scaling uses a 70 dB range; keep the same display span here.
const DISPLAY_MIN_DB = -70;
const DISPLAY_MAX_DB = 0;
const NOISE_FLOOR_DB = -75;
const GATE_RANGE_DB = 12;

// cava's linear EQ boosts each band by cutoff^0.85 to compensate music's
// natural spectral rolloff.
const TILT_EXPONENT = 0.85;

const AGC_TARGET = 0.82;
const AGC_MIN = 0.4;
const AGC_MAX = 3;
const AGC_CUT_SECONDS = 0.5;
const AGC_BOOST_SECONDS = 8;
const AGC_PEAK_RELEASE_SECONDS = 2.5;

// cavacore's smoothing defaults: noise_reduction 0.77, fall step 0.028 per
// frame, gravity scaling by framerate, and an integral filter.
const NOISE_REDUCTION = 0.77;
const GRAVITY_FALL_STEP = 0.028;
const SILENCE_LEVEL = 0.003;
const ACTIVITY_ATTACK_SECONDS = 0.16;
const ACTIVITY_RELEASE_SECONDS = 0.26;

interface FloorCropState {
  initialized: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
  lastResizeAt: number;
}

interface CavaBand {
  bins: number[];
  weights: Float32Array;
  tiltDb: number;
}

export function Cava({ analyser, playing, orbital, portraitMobile }: CavaProps) {
  const barCount = orbital ? ORBIT_BAR_COUNT : FLOOR_BAR_COUNT;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const geometryRef = useRef<CavaGeometry | null>(null);
  const previousHeightsRef = useRef(new Float32Array(MAX_BAR_COUNT));
  const backdropRef = useRef<CavaBackdrop | null>(null);
  const fillsRef = useRef<string[]>([]);
  const fillsGeometryRef = useRef<CavaGeometry | null>(null);
  const fillsBackdropVersionRef = useRef(-2);
  const fullClearRef = useRef(true);
  const levelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const previousLevelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const currentLevelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const displayLevelsRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const activityRef = useRef(0);
  const peakRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const fallRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const gravityRef = useRef<Float32Array>(new Float32Array(MAX_BAR_COUNT));
  const agcRef = useRef(1);
  const agcPeakRef = useRef(0);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const floorCropRef = useRef<FloorCropState>({
    initialized: false,
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    lastResizeAt: 0,
  });
  const floorDesiredRef = useRef<CavaCropBox>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const floorTargetRef = useRef<CavaCropBox>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const geometry = geometryRef.current;
    if (!canvas || !geometry) {
      return;
    }

    const backdrop = backdropRef.current;
    const backdropVersion = backdrop ? backdrop.version : -1;
    if (
      fillsGeometryRef.current !== geometry ||
      fillsBackdropVersionRef.current !== backdropVersion
    ) {
      const sampler: CavaBackdropSampler = backdrop
        ? (x, y) => backdrop.sample(x, y)
        : () => [16, 18, 20];
      fillsRef.current = createCavaBarFills(geometry, sampler);
      fillsGeometryRef.current = geometry;
      fillsBackdropVersionRef.current = backdropVersion;
      fullClearRef.current = true;
    }

    if (geometry.kind === "flat") {
      const crop = floorCropRef.current;
      const desired = floorDesiredRef.current;
      const target = floorTargetRef.current;
      const now = performance.now();
      if (
        measureCavaFloorCrop(
          geometry,
          displayLevelsRef.current,
          FLOOR_CROP_PADDING,
          desired,
        )
      ) {
        let cropChanged = !crop.initialized;
        if (!cropChanged) {
          const desiredRight = desired.left + desired.width;
          const desiredBottom = desired.top + desired.height;
          const cropRight = crop.left + crop.width;
          const cropBottom = crop.top + crop.height;
          if (
            desired.left < crop.left ||
            desired.top < crop.top ||
            desiredRight > cropRight ||
            desiredBottom > cropBottom
          ) {
            cropChanged = true;
          } else if (now - crop.lastResizeAt >= FLOOR_CROP_SHRINK_DELAY_MS) {
            expandCavaCrop(geometry, desired, FLOOR_CROP_HEADROOM, target);
            const targetRight = target.left + target.width;
            const targetBottom = target.top + target.height;
            if (
              target.left >= crop.left &&
              target.top >= crop.top &&
              targetRight <= cropRight &&
              targetBottom <= cropBottom &&
              target.width * target.height < crop.width * crop.height - 1
            ) {
              cropChanged = true;
            }
          }
        }
        if (cropChanged) {
          expandCavaCrop(geometry, desired, FLOOR_CROP_HEADROOM, target);
          applyFloorCanvasCrop(canvas, geometry, crop, target);
          fullClearRef.current = true;
        }
      } else {
        const minimal = 1 / geometry.dpr;
        if (
          !crop.initialized ||
          crop.width > minimal * 1.01 ||
          crop.height > minimal * 1.01
        ) {
          target.left = 0;
          target.top = 0;
          target.width = minimal;
          target.height = minimal;
          applyFloorCanvasCrop(canvas, geometry, crop, target);
          fullClearRef.current = true;
        }
      }
    }

    const fullClear = fullClearRef.current;
    fullClearRef.current = false;
    const originLeft =
      geometry.kind === "flat" ? floorCropRef.current.left : geometry.canvasLeft;
    const originTop =
      geometry.kind === "flat" ? floorCropRef.current.top : geometry.canvasTop;
    drawCavaCanvas(
      canvas,
      geometry,
      displayLevelsRef.current,
      previousHeightsRef.current,
      fillsRef.current,
      fullClear,
      originLeft,
      originTop,
    );
  }, []);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!surface || !stage || !canvas) {
      return;
    }

    let frame = 0;
    let lastBarCount = geometryRef.current?.barCount ?? 0;
    const updateGeometry = () => {
      frame = 0;
      const geometry = measureCavaGeometry(surface, orbital, portraitMobile);
      geometryRef.current = geometry;

      if (geometry.kind === "orbit") {
        const pixelWidth = Math.max(
          1,
          Math.round(geometry.canvasWidth * geometry.dpr),
        );
        const pixelHeight = Math.max(
          1,
          Math.round(geometry.canvasHeight * geometry.dpr),
        );
        if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
          canvas.width = pixelWidth;
          canvas.height = pixelHeight;
        }
        clearFloorCanvasCrop(canvas);
        applyStageBox(stage, geometry);
      } else {
        applyStageBox(stage, geometry);
        floorCropRef.current.initialized = false;
      }

      if (lastBarCount !== geometry.barCount) {
        levelsRef.current.fill(0);
        previousLevelsRef.current.fill(0);
        currentLevelsRef.current.fill(0);
        displayLevelsRef.current.fill(0);
        lastBarCount = geometry.barCount;
      }
      backdropRef.current?.invalidate();
      paint();
    };
    const scheduleGeometry = () => {
      if (!frame) {
        frame = window.requestAnimationFrame(updateGeometry);
      }
    };

    updateGeometry();
    const observer = new ResizeObserver(scheduleGeometry);
    observer.observe(surface);
    if (orbital) {
      const vinyl = surface.closest(".app-shell")?.querySelector(".vinyl-float");
      if (vinyl) {
        observer.observe(vinyl);
      }
    }
    window.addEventListener("resize", scheduleGeometry);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", scheduleGeometry);
    };
  }, [orbital, paint, portraitMobile]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) {
      return;
    }
    const backdrop = new CavaBackdrop(surface, paint);
    backdropRef.current = backdrop;
    backdrop.start();
    return () => {
      backdrop.dispose();
      if (backdropRef.current === backdrop) {
        backdropRef.current = null;
      }
    };
  }, [paint]);

  useEffect(() => {
    if (!analyser) {
      return;
    }

    if (analyserRef.current !== analyser) {
      analyserRef.current = analyser;
      peakRef.current.fill(0);
      fallRef.current.fill(0);
      gravityRef.current.fill(0);
      agcRef.current = 1;
      agcPeakRef.current = 0;
    }

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const bands = buildBands(analyser, barCount);
    const frequencyData = new Float32Array(analyser.frequencyBinCount);
    const tiltedDbs = new Float32Array(MAX_BAR_COUNT);
    const gates = new Float32Array(MAX_BAR_COUNT);
    const targets = new Float32Array(MAX_BAR_COUNT);
    let frame = 0;
    let lastFrame = performance.now();
    let accumulator = 0;
    let cancelled = false;
    previousLevelsRef.current.set(currentLevelsRef.current);
    displayLevelsRef.current.set(currentLevelsRef.current);

    const simulate = () => {
      const levels = levelsRef.current;
      const deltaSeconds = SIMULATION_STEP_SECONDS;
      previousLevelsRef.current.set(currentLevelsRef.current);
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
          let amplitudeSum = 0;

          for (let binIndex = 0; binIndex < band.bins.length; binIndex += 1) {
            const decibels = frequencyData[band.bins[binIndex]];
            if (!Number.isFinite(decibels) || decibels < -160) {
              continue;
            }
            const amplitude = 10 ** (decibels / 20);
            amplitudeSum += amplitude * band.weights[binIndex];
          }

          const rawDb = 20 * Math.log10(Math.max(amplitudeSum, 1e-8));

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
            const level =
              (tiltedDb - DISPLAY_MIN_DB) / (DISPLAY_MAX_DB - DISPLAY_MIN_DB);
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
            (tiltedDbs[index] + agcDb - DISPLAY_MIN_DB) /
              (DISPLAY_MAX_DB - DISPLAY_MIN_DB),
            0,
            1,
          );
          const rawTarget = level * gates[index];
          targets[index] = rawTarget < SILENCE_LEVEL ? 0 : rawTarget;
        }
      } else {
        agcPeakRef.current *= Math.exp(-deltaSeconds / AGC_PEAK_RELEASE_SECONDS);
        agcRef.current +=
          (1 - agcRef.current) * (1 - Math.exp(-deltaSeconds / 4));
        for (let index = 0; index < barCount; index += 1) {
          targets[index] = 0;
        }
      }

      const frameScale = deltaSeconds * 60;
      const framerateMod = 1.1 * frameScale;
      const gravityMod = (framerateMod ** 2.5) * 2 / NOISE_REDUCTION;
      const integralMod = framerateMod ** 0.1;
      const retention = NOISE_REDUCTION / integralMod;
      const peaks = peakRef.current;
      const falls = fallRef.current;
      const gravities = gravityRef.current;

      for (let index = 0; index < barCount; index += 1) {
        const target = targets[index];
        let gravityLevel: number;

        if (target < gravities[index]) {
          const fall = falls[index] + GRAVITY_FALL_STEP;
          falls[index] = fall;
          gravityLevel = peaks[index] * (1 - fall * fall * gravityMod);
          if (gravityLevel < 0) {
            gravityLevel = 0;
          }
        } else {
          gravityLevel = target;
          peaks[index] = target;
          falls[index] = 0;
        }

        gravities[index] = gravityLevel;
        levels[index] =
          levels[index] * retention + gravityLevel * (1 - retention);
        if (levels[index] < 0.0015) {
          levels[index] = 0;
        }
      }

      const currentLevels = currentLevelsRef.current;
      for (let index = 0; index < barCount; index += 1) {
        currentLevels[index] = clamp(levels[index], 0, 1) * activityRef.current;
      }
    };

    const interpolateLevels = (alpha: number) => {
      const previous = previousLevelsRef.current;
      const current = currentLevelsRef.current;
      const display = displayLevelsRef.current;
      for (let index = 0; index < barCount; index += 1) {
        display[index] = previous[index] + (current[index] - previous[index]) * alpha;
      }
    };

    const hasLevels = () =>
      activityRef.current > 0.001 ||
      levelsRef.current.some((level) => level > 0.001);
    const hasPendingLevels = () => {
      const previous = previousLevelsRef.current;
      const current = currentLevelsRef.current;
      for (let index = 0; index < barCount; index += 1) {
        if (previous[index] > 0.0005 || current[index] > 0.0005) {
          return true;
        }
      }
      return false;
    };
    const shouldRun = () => playing || hasLevels() || hasPendingLevels();
    const shouldAnimate = !reducedMotion && shouldRun();

    const loop = (now: number) => {
      frame = 0;
      if (cancelled || !isVisualActivityActive()) {
        return;
      }
      const elapsed = clamp(
        (now - lastFrame) / 1000,
        0,
        MAX_FRAME_DELTA_SECONDS,
      );
      lastFrame = now;
      accumulator += elapsed;

      let steps = 0;
      while (
        accumulator >= SIMULATION_STEP_SECONDS &&
        steps < MAX_SIMULATION_STEPS
      ) {
        simulate();
        accumulator -= SIMULATION_STEP_SECONDS;
        steps += 1;
      }
      if (accumulator >= SIMULATION_STEP_SECONDS) {
        accumulator = 0;
      }

      interpolateLevels(
        clamp(accumulator / SIMULATION_STEP_SECONDS, 0, 1),
      );
      paint();

      if (isVisualActivityActive() && shouldRun()) {
        frame = window.requestAnimationFrame(loop);
      }
    };

    const resume = () => {
      if (cancelled || reducedMotion || !isVisualActivityActive()) {
        return;
      }
      if (!shouldRun()) {
        return;
      }
      // Do not replay the hidden interval through the smoothing filters.
      lastFrame = performance.now();
      accumulator = 0;
      previousLevelsRef.current.set(currentLevelsRef.current);
      displayLevelsRef.current.set(currentLevelsRef.current);
      if (!frame) {
        frame = window.requestAnimationFrame(loop);
      }
    };

    const unsubscribe = subscribeVisualActivity((active) => {
      if (!active) {
        if (frame) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
        return;
      }
      resume();
    });

    if (shouldAnimate && isVisualActivityActive()) {
      frame = window.requestAnimationFrame(loop);
    }

    return () => {
      cancelled = true;
      unsubscribe();
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [analyser, barCount, paint, playing]);

  return (
    <div
      ref={surfaceRef}
      className={`cava-surface ${playing ? "is-playing" : ""} ${orbital ? "is-orbital" : ""}`}
      data-cava-playing={playing ? "true" : "false"}
      data-cava-layout={orbital ? "orbit" : "floor"}
      data-cava-count={barCount}
      data-cava-angle="17"
      data-cava-render="flat-backdrop-brightness"
      aria-hidden="true"
    >
      <div className="cava-stage" ref={stageRef}>
        <canvas ref={canvasRef} className="cava-canvas" aria-hidden="true" />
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

    const tiltDb =
      TILT_EXPONENT * 20 * Math.log10(upperFrequency / SPECTRUM_MIN_HZ);
    bands.push({ bins, weights, tiltDb });
    lowerFrequency = upperFrequency;
  }

  return bands;
}

function applyFloorCanvasCrop(
  canvas: HTMLCanvasElement,
  geometry: CavaFlatGeometry,
  state: FloorCropState,
  crop: CavaCropBox,
): void {
  const pixelWidth = Math.max(1, Math.round(crop.width * geometry.dpr));
  const pixelHeight = Math.max(1, Math.round(crop.height * geometry.dpr));
  if (canvas.width !== pixelWidth) {
    canvas.width = pixelWidth;
  }
  if (canvas.height !== pixelHeight) {
    canvas.height = pixelHeight;
  }
  canvas.style.left = `${crop.left}px`;
  canvas.style.top = `${crop.top}px`;
  canvas.style.width = `${crop.width}px`;
  canvas.style.height = `${crop.height}px`;
  state.initialized = true;
  state.left = crop.left;
  state.top = crop.top;
  state.width = crop.width;
  state.height = crop.height;
  state.lastResizeAt = performance.now();
}

function clearFloorCanvasCrop(canvas: HTMLCanvasElement): void {
  canvas.style.removeProperty("left");
  canvas.style.removeProperty("top");
  canvas.style.removeProperty("width");
  canvas.style.removeProperty("height");
}

function applyStageBox(stage: HTMLDivElement, geometry: CavaGeometry): void {
  if (geometry.kind === "orbit") {
    stage.style.inset = "auto";
    stage.style.left = `${geometry.canvasLeft}px`;
    stage.style.top = `${geometry.canvasTop}px`;
    stage.style.width = `${geometry.canvasWidth}px`;
    stage.style.height = `${geometry.canvasHeight}px`;
    stage.style.transformOrigin = `${geometry.centerX - geometry.canvasLeft}px ${geometry.centerY - geometry.canvasTop}px`;
    return;
  }
  stage.style.removeProperty("inset");
  stage.style.removeProperty("left");
  stage.style.removeProperty("top");
  stage.style.removeProperty("width");
  stage.style.removeProperty("height");
  stage.style.removeProperty("transform-origin");
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
