import type { Track } from "../types";
import { audioURL } from "./api";
import { cancelAudioPrefetchInWorker, prefetchAudioInWorker } from "./audioPrefetchWorker";
import { preloadCover } from "./coverResources";
import { prefetchLyrics } from "./lyrics";

const AUDIO_PREFETCH_DIVISOR = 4;
const AUDIO_PREFETCH_MAX_BYTES = 10 * 1024 * 1024;
const AUDIO_TIMEOUT_MS = 60000;
const FAILURE_COOLDOWN_MS = 30000;

type PrefetchMode = "all" | "noaudio" | "off";

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

function loadPrefetchMode(): PrefetchMode {
  if (typeof window === "undefined") {
    return "all";
  }
  try {
    const value = new URLSearchParams(window.location.search).get("prefetch")?.trim().toLowerCase();
    if (value === "0" || value === "off" || value === "false") {
      return "off";
    }
    if (value === "noaudio" || value === "cover" || value === "cover,lyrics") {
      return "noaudio";
    }
  } catch {}
  return "all";
}

const prefetchMode = loadPrefetchMode();
const audioPrefetchEnabled = prefetchMode === "all";
const completed = new Set<string>();
const failedAudioAt = new Map<string, number>();

let target: Track | null = null;
let targetKey = "";
let timer = 0;
let activeController: AbortController | null = null;
let activeAudioURL = "";

function trackKey(track: Track): string {
  return `${track.id}@${track.revision}`;
}

function networkInformation(): NetworkInformationLike | undefined {
  if (typeof navigator === "undefined") {
    return undefined;
  }
  return (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
}

function saveDataEnabled(): boolean {
  return networkInformation()?.saveData === true;
}

function slowNetwork(): boolean {
  const connection = networkInformation();
  if (!connection) {
    return false;
  }
  return (
    connection.saveData === true ||
    connection.effectiveType === "slow-2g" ||
    connection.effectiveType === "2g"
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function clearTimer(): void {
  if (timer) {
    window.clearTimeout(timer);
    timer = 0;
  }
}

function abortActive(): void {
  const audioURLToCancel = activeAudioURL;
  activeAudioURL = "";
  if (audioURLToCancel) {
    cancelAudioPrefetchInWorker(audioURLToCancel);
  }
  const controller = activeController;
  activeController = null;
  controller?.abort();
}

function cancelScheduled(): void {
  clearTimer();
  abortActive();
}

function arm(): void {
  clearTimer();
  if (!target || targetKey === "" || prefetchMode === "off" || saveDataEnabled()) {
    return;
  }
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return;
  }
  if (completed.has(targetKey)) {
    return;
  }
  const failedAt = failedAudioAt.get(targetKey);
  if (failedAt && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
    return;
  }
  const scheduled = target;
  timer = window.setTimeout(() => {
    timer = 0;
    void run(scheduled);
  }, 0);
}

export function isNextPrefetchEnabled(): boolean {
  return prefetchMode !== "off";
}

export function scheduleNextPrefetch(track: Track | null | undefined): void {
  if (!track || prefetchMode === "off") {
    cancelNextPrefetch();
    return;
  }
  const key = trackKey(track);
  if (key === targetKey && (timer || activeController || completed.has(key))) {
    return;
  }
  cancelScheduled();
  target = track;
  targetKey = key;
  arm();
}

export function cancelNextPrefetch(): void {
  cancelScheduled();
  target = null;
  targetKey = "";
}

export function claimNextPrefetch(track: Track | null | undefined): boolean {
  if (!track || targetKey === "" || targetKey !== trackKey(track)) {
    return false;
  }
  clearTimer();
  target = null;
  targetKey = "";
  activeController = null;
  activeAudioURL = "";
  return true;
}

async function run(track: Track): Promise<void> {
  const key = trackKey(track);
  if (prefetchMode === "off" || targetKey !== key || saveDataEnabled()) {
    return;
  }
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return;
  }
  if (completed.has(key)) {
    return;
  }
  const failedAt = failedAudioAt.get(key);
  if (failedAt && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
    return;
  }

  const controller = new AbortController();
  activeController = controller;
  const timeout = window.setTimeout(() => controller.abort(), AUDIO_TIMEOUT_MS);
  try {
    if (track.hasCover) {
      preloadCover(track, "large");
    }
    prefetchLyrics(track);

    if (audioPrefetchEnabled && !slowNetwork()) {
      const prefixBytes = audioPrefetchBytes(track);
      if (prefixBytes > 0) {
        const url = audioURL(track);
        activeAudioURL = url;
        const workerStarted = await prefetchAudioInWorker(url, prefixBytes);
        if (!workerStarted) {
          activeAudioURL = "";
        }
        const ok = workerStarted || (await prefetchAudioPrefix(track, prefixBytes, controller.signal));
        if (!ok) {
          throw new Error("audio prefix prefetch failed");
        }
      }
    }

    if (activeController === controller && !controller.signal.aborted) {
      completed.add(key);
    }
  } catch (error) {
    if (!isAbortError(error) || activeController === controller) {
      failedAudioAt.set(key, Date.now());
    }
  } finally {
    window.clearTimeout(timeout);
    if (activeController === controller) {
      activeController = null;
    }
  }
}

function audioPrefetchBytes(track: Track): number {
  if (track.format.toUpperCase() === "WAV") {
    return 0;
  }
  const totalBytes = Math.trunc(track.bytes);
  if (totalBytes <= 0) {
    return 0;
  }
  return Math.max(
    1,
    Math.min(
      Math.ceil(totalBytes / AUDIO_PREFETCH_DIVISOR),
      AUDIO_PREFETCH_MAX_BYTES,
    ),
  );
}

async function prefetchAudioPrefix(
  track: Track,
  size: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (size <= 0) {
    return false;
  }

  const response = await fetch(audioURL(track), {
    headers: {
      Range: `bytes=0-${size - 1}`,
    },
    cache: "default",
    signal,
  });

  if (response.status === 304) {
    if (response.body) {
      await response.body.cancel().catch(() => undefined);
    }
    return true;
  }
  if (response.status !== 206 && response.status !== 200) {
    if (response.body) {
      await response.body.cancel().catch(() => undefined);
    }
    return false;
  }
  const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? "";
  if (contentType.startsWith("text/html")) {
    if (response.body) {
      await response.body.cancel().catch(() => undefined);
    }
    return false;
  }
  const contentRange = response.headers.get("Content-Range")?.toLowerCase() ?? "";
  if (response.status === 206 && contentRange && !contentRange.startsWith("bytes 0-")) {
    if (response.body) {
      await response.body.cancel().catch(() => undefined);
    }
    return false;
  }
  if (!response.body) {
    return false;
  }

  const reader = response.body.getReader();
  let received = 0;
  try {
    while (received < size) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      received += chunk.value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return received > 0;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      clearTimer();
      abortActive();
      return;
    }
    arm();
  });
  window.addEventListener("pagehide", cancelNextPrefetch);
}
