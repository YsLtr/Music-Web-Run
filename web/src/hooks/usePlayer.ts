import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { audioURL, recordPlay } from "../lib/api";
import { useCoverObjectURL } from "../lib/coverResources";
import { prefetchLyrics } from "../lib/lyrics";
import {
  cancelNextPrefetch,
  claimNextPrefetch,
  isNextPrefetchEnabled,
  scheduleNextPrefetch,
} from "../lib/prefetch";
import { queueForIndex, resolveNextIndex } from "../lib/queue";
import type { Track } from "../types";

interface AudioContextConstructor {
  new (options?: AudioContextOptions): AudioContext;
}

interface CapturableMediaElement extends HTMLAudioElement {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
}

export type AudioGraphMode = "none" | "capture" | "element";

const MAX_RETRIES = 2;
const LOAD_STALL_MS = 25000;
const NEXT_TRACK_PREFETCH_LEAD_SECONDS = 15;

const MEDIA_ERR_ABORTED = 1;
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

type FailureKind = "network" | "decode" | "autoplay" | "unsupported";

function captureMethodFor(element: HTMLAudioElement): (() => MediaStream) | null {
  const candidate = element as CapturableMediaElement;
  const method = candidate.captureStream ?? candidate.mozCaptureStream;
  return method ? method.bind(candidate) : null;
}

function liveAudioTracks(stream: MediaStream | null): MediaStreamTrack[] {
  if (!stream) {
    return [];
  }
  return stream.getAudioTracks().filter((track) => track.readyState === "live");
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function classifyPlayError(error: unknown, audio: HTMLAudioElement): FailureKind {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "autoplay";
  }
  if (error instanceof DOMException && error.name === "NotSupportedError") {
    return audio.readyState >= HTMLMediaElement.HAVE_METADATA ? "unsupported" : "network";
  }
  return "network";
}

function classifyMediaError(audio: HTMLAudioElement): FailureKind | null {
  const code = audio.error?.code;
  if (code === MEDIA_ERR_ABORTED) {
    return null;
  }
  if (code === MEDIA_ERR_DECODE) {
    return "decode";
  }
  if (code === MEDIA_ERR_NETWORK) {
    return "network";
  }
  if (code === MEDIA_ERR_SRC_NOT_SUPPORTED) {
    return audio.readyState >= HTMLMediaElement.HAVE_METADATA ? "unsupported" : "network";
  }
  return audio.error ? "network" : null;
}

export interface Player {
  currentTrack: Track | null;
  previousTrack: Track | null;
  currentIndex: number;
  /** True only while the media element reports that playback is actually running. */
  isPlaying: boolean;
  /** True while playback is requested but has not actually started/resumed. */
  buffering: boolean;
  retrying: boolean;
  currentTime: number;
  duration: number;
  getCurrentTime: () => number;
  error: string | null;
  analyser: AnalyserNode | null;
  audioGraph: AudioGraphMode;
  playTrack: (index: number, autoplay?: boolean) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  clearError: () => void;
}

export function usePlayer(
  tracks: Track[],
  appName: string,
  playlistIndices: number[] = [],
  analysisEnabled = true,
): Player {
  const [audio] = useState(() => {
    const element = new Audio();
    element.preload = "none";
    element.crossOrigin = "anonymous";
    element.setAttribute("playsinline", "");
    return element;
  });
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [previousTrack, setPreviousTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [audioGraph, setAudioGraph] = useState<AudioGraphMode>("none");
  const [prefetchEnabled] = useState(isNextPrefetchEnabled);

  const tracksRef = useRef(tracks);
  const playlistRef = useRef<number[]>(playlistIndices);
  const allIndicesRef = useRef<number[]>(tracks.map((_, index) => index));
  const currentIndexRef = useRef(-1);
  const contextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const graphModeRef = useRef<AudioGraphMode>("none");
  const graphInitRef = useRef<Promise<AnalyserNode | null> | null>(null);
  const sourceRef = useRef<AudioNode | null>(null);
  const silentSinkRef = useRef<GainNode | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const captureTrackRef = useRef<MediaStreamTrack | null>(null);
  const captureAddTrackRef = useRef<((event: MediaStreamTrackEvent) => void) | null>(null);
  const seekingRef = useRef(false);
  const requestRef = useRef(0);
  const currentSrcRef = useRef("");
  const playRequestedRef = useRef(false);
  const playingRef = useRef(false);
  const loadGuardRef = useRef(0);
  const bufferGuardRef = useRef(0);
  const retryRef = useRef({ attempts: 0, timer: 0, handling: false, resumeAt: 0 });
  const retryingRef = useRef(false);
  const reportedPlayRef = useRef("");
  const handleFailureRef = useRef<(generation: number, kind: FailureKind) => void>(() => undefined);

  const syncTransport = useCallback(() => {
    setIsPlaying(playingRef.current);
    setBuffering(playRequestedRef.current && !playingRef.current);
    setRetrying(retryingRef.current);
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = playRequestedRef.current ? "playing" : "paused";
    }
  }, []);

  const setActualPlaying = useCallback(
    (playing: boolean) => {
      playingRef.current = playing;
      syncTransport();
    },
    [syncTransport],
  );

  useEffect(() => {
    tracksRef.current = tracks;
    allIndicesRef.current = tracks.map((_, index) => index);
  }, [tracks]);

  useEffect(() => {
    playlistRef.current = playlistIndices;
  }, [playlistIndices]);

  useEffect(() => {
    audio.tabIndex = -1;
    audio.setAttribute("aria-hidden", "true");
    audio.style.display = "none";
    document.body.appendChild(audio);
    return () => audio.remove();
  }, [audio]);

  const syncCaptureSource = useCallback((): boolean => {
    const context = contextRef.current;
    const node = analyserRef.current;
    const stream = captureStreamRef.current;
    if (!context || !node || !stream) {
      return false;
    }
    const tracks = liveAudioTracks(stream);
    const track = tracks[tracks.length - 1];
    if (!track) {
      return false;
    }
    if (captureTrackRef.current === track && sourceRef.current) {
      return true;
    }
    try {
      const source = context.createMediaStreamSource(new MediaStream([track]));
      source.connect(node);
      sourceRef.current?.disconnect();
      sourceRef.current = source;
      captureTrackRef.current = track;
      return true;
    } catch {
      return false;
    }
  }, []);

  const fallbackToElementSource = useCallback((): AnalyserNode | null => {
    const context = contextRef.current;
    const node = analyserRef.current;
    if (!context || !node) {
      return null;
    }
    if (graphModeRef.current === "element") {
      return node;
    }
    const stream = captureStreamRef.current;
    if (stream && captureAddTrackRef.current) {
      stream.removeEventListener("addtrack", captureAddTrackRef.current);
    }
    captureStreamRef.current = null;
    captureAddTrackRef.current = null;
    captureTrackRef.current = null;
    sourceRef.current?.disconnect();
    sourceRef.current = null;
    try {
      const source = context.createMediaElementSource(audio);
      source.connect(node);
      node.connect(context.destination);
      sourceRef.current = source;
      graphModeRef.current = "element";
      setAudioGraph("element");
      return node;
    } catch {
      graphModeRef.current = "none";
      analyserRef.current = null;
      silentSinkRef.current?.disconnect();
      silentSinkRef.current = null;
      node.disconnect();
      setAnalyser(null);
      setAudioGraph("none");
      contextRef.current = null;
      void context.close().catch(() => undefined);
      return null;
    }
  }, [audio]);

  const ensureAudioGraph = useCallback(
    async (allowElementFallback = false): Promise<AnalyserNode | null> => {
      if (!analysisEnabled) {
        return null;
      }
      if (graphModeRef.current !== "none" && analyserRef.current) {
        if (graphModeRef.current === "capture") {
          syncCaptureSource();
        }
        if (contextRef.current?.state === "suspended") {
          await contextRef.current.resume().catch(() => undefined);
        }
        return analyserRef.current;
      }
      if (graphInitRef.current) {
        return graphInitRef.current;
      }

      const attempt = (async (): Promise<AnalyserNode | null> => {
        const ContextClass =
          window.AudioContext ??
          (window as typeof window & { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
        if (!ContextClass) {
          return null;
        }
        let context: AudioContext;
        try {
          context = new ContextClass({ latencyHint: "playback" });
        } catch {
          try {
            context = new ContextClass();
          } catch {
            return null;
          }
        }

        const node = context.createAnalyser();
        node.fftSize = 4096;
        node.smoothingTimeConstant = 0.35;

        const capture = captureMethodFor(audio);
        let stream: MediaStream | null = null;
        if (capture) {
          try {
            stream = capture();
          } catch {
            stream = null;
          }
        }

        if (!stream) {
          if (capture && !allowElementFallback) {
            await context.close().catch(() => undefined);
            return null;
          }
          try {
            const source = context.createMediaElementSource(audio);
            source.connect(node);
            node.connect(context.destination);
            contextRef.current = context;
            analyserRef.current = node;
            sourceRef.current = source;
            graphModeRef.current = "element";
            setAudioGraph("element");
            setAnalyser(node);
            if (context.state === "suspended") {
              await context.resume().catch(() => undefined);
            }
            return node;
          } catch {
            await context.close().catch(() => undefined);
            return null;
          }
        }

        const silentSink = context.createGain();
        silentSink.gain.value = 0;
        node.connect(silentSink);
        silentSink.connect(context.destination);
        contextRef.current = context;
        analyserRef.current = node;
        silentSinkRef.current = silentSink;
        captureStreamRef.current = stream;
        graphModeRef.current = "capture";
        setAudioGraph("capture");
        const onAddTrack = () => {
          void syncCaptureSource();
        };
        captureAddTrackRef.current = onAddTrack;
        stream.addEventListener("addtrack", onAddTrack);
        syncCaptureSource();
        setAnalyser(node);
        if (context.state === "suspended") {
          await context.resume().catch(() => undefined);
        }
        return node;
      })().catch(() => null);

      graphInitRef.current = attempt;
      try {
        return await attempt;
      } finally {
        if (graphInitRef.current === attempt) {
          graphInitRef.current = null;
        }
      }
    },
    [analysisEnabled, audio, fallbackToElementSource, syncCaptureSource],
  );

  const clearLoadGuard = useCallback(() => {
    if (loadGuardRef.current) {
      window.clearTimeout(loadGuardRef.current);
      loadGuardRef.current = 0;
    }
  }, []);

  const clearBufferGuard = useCallback(() => {
    if (bufferGuardRef.current) {
      window.clearTimeout(bufferGuardRef.current);
      bufferGuardRef.current = 0;
    }
  }, []);

  const clearStallGuards = useCallback(() => {
    clearLoadGuard();
    clearBufferGuard();
  }, [clearBufferGuard, clearLoadGuard]);

  const cancelRetry = useCallback(() => {
    if (retryRef.current.timer) {
      window.clearTimeout(retryRef.current.timer);
    }
    retryRef.current.timer = 0;
    retryRef.current.handling = false;
    retryingRef.current = false;
  }, []);

  const armLoadGuard = useCallback(
    (generation: number) => {
      clearLoadGuard();
      loadGuardRef.current = window.setTimeout(() => {
        loadGuardRef.current = 0;
        if (generation !== requestRef.current) {
          return;
        }
        if (
          !playRequestedRef.current ||
          playingRef.current ||
          audio.error !== null ||
          audio.readyState >= HTMLMediaElement.HAVE_METADATA
        ) {
          return;
        }
        handleFailureRef.current(generation, "network");
      }, LOAD_STALL_MS);
    },
    [audio, clearLoadGuard],
  );

  const armBufferGuard = useCallback(
    (generation: number) => {
      clearBufferGuard();
      bufferGuardRef.current = window.setTimeout(() => {
        bufferGuardRef.current = 0;
        if (generation !== requestRef.current) {
          return;
        }
        if (
          !playRequestedRef.current ||
          playingRef.current ||
          retryingRef.current ||
          audio.error !== null ||
          audio.ended ||
          audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
        ) {
          return;
        }
        handleFailureRef.current(generation, "network");
      }, LOAD_STALL_MS);
    },
    [audio, clearBufferGuard],
  );

  const armPlaybackGuard = useCallback(
    (generation: number) => {
      if (playingRef.current) {
        clearStallGuards();
        return;
      }
      if (
        !playRequestedRef.current ||
        retryingRef.current ||
        audio.error !== null ||
        audio.ended
      ) {
        return;
      }
      if (audio.readyState < HTMLMediaElement.HAVE_METADATA) {
        clearBufferGuard();
        armLoadGuard(generation);
      } else if (audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
        clearLoadGuard();
        armBufferGuard(generation);
      } else {
        clearStallGuards();
      }
    },
    [
      armBufferGuard,
      armLoadGuard,
      audio,
      clearBufferGuard,
      clearLoadGuard,
      clearStallGuards,
    ],
  );

  const startPlayback = useCallback(
    (generation: number) => {
      playRequestedRef.current = true;
      syncTransport();
      let promise: Promise<void> | undefined;
      try {
        promise = audio.play();
      } catch (playError: unknown) {
        console.error("playback failed", playError);
        handleFailureRef.current(generation, classifyPlayError(playError, audio));
        return;
      }
      if (!promise) {
        return;
      }
      promise.catch((playError: unknown) => {
        if (generation !== requestRef.current || isAbortError(playError)) {
          return;
        }
        console.error("playback failed", playError);
        handleFailureRef.current(generation, classifyPlayError(playError, audio));
      });
    },
    [audio, syncTransport],
  );

  const handleFailure = useCallback(
    (generation: number, kind: FailureKind) => {
      if (generation !== requestRef.current) {
        return;
      }
      clearStallGuards();
      setActualPlaying(false);
      const retry = retryRef.current;
      if (kind === "autoplay") {
        cancelRetry();
        playRequestedRef.current = false;
        setError("浏览器阻止了自动播放，请再次点击播放按钮");
        syncTransport();
        return;
      }
      if (kind === "decode") {
        cancelRetry();
        playRequestedRef.current = false;
        setError("音频解码失败");
        syncTransport();
        return;
      }
      if (retry.handling) {
        return;
      }
      if (kind === "unsupported" || retry.attempts >= MAX_RETRIES) {
        cancelRetry();
        playRequestedRef.current = false;
        setError(
          kind === "unsupported"
            ? "音频加载失败：音频格式不受支持"
            : "音频加载失败：未获取到可播放的音频数据",
        );
        syncTransport();
        return;
      }
      if (!playRequestedRef.current) {
        syncTransport();
        return;
      }
      retry.handling = true;
      retryingRef.current = true;
      retry.attempts += 1;
      retry.resumeAt = Number.isFinite(audio.currentTime) && audio.currentTime > 0.5 ? audio.currentTime : 0;
      const attempt = retry.attempts;
      setError(`音频加载失败，正在重试（${attempt}/${MAX_RETRIES}）…`);
      syncTransport();
      retry.timer = window.setTimeout(() => {
        retry.timer = 0;
        retry.handling = false;
        if (generation !== requestRef.current) {
          return;
        }
        if (!playRequestedRef.current) {
          retryingRef.current = false;
          syncTransport();
          return;
        }
        const resumeAt = retry.resumeAt;
        if (resumeAt > 0) {
          const onLoaded = () => {
            audio.removeEventListener("loadedmetadata", onLoaded);
            if (generation !== requestRef.current) {
              return;
            }
            const maximum = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - 0.25) : resumeAt;
            try {
              audio.currentTime = Math.min(resumeAt, maximum);
            } catch {}
          };
          audio.addEventListener("loadedmetadata", onLoaded);
        }
        audio.pause();
        audio.load();
        retryingRef.current = false;
        void ensureAudioGraph();
        startPlayback(generation);
        armPlaybackGuard(generation);
      }, 1000 * attempt);
    },
    [
      armPlaybackGuard,
      audio,
      cancelRetry,
      clearStallGuards,
      ensureAudioGraph,
      setActualPlaying,
      startPlayback,
      syncTransport,
    ],
  );

  useEffect(() => {
    handleFailureRef.current = handleFailure;
  }, [handleFailure]);

  const pausePlayback = useCallback(
    (clearError = false) => {
      const hadRetry = retryRef.current.attempts > 0;
      cancelRetry();
      playRequestedRef.current = false;
      clearStallGuards();
      audio.pause();
      setActualPlaying(false);
      if (clearError || hadRetry) {
        setError(null);
      }
      syncTransport();
    },
    [audio, cancelRetry, clearStallGuards, setActualPlaying, syncTransport],
  );

  const playTrack = useCallback(
    (index: number, autoplay = true) => {
      const list = tracksRef.current;
      const track = list[index];
      if (!track) {
        return;
      }
      if (!claimNextPrefetch(track)) {
        cancelNextPrefetch();
      }
      prefetchLyrics(track);
      const generation = requestRef.current + 1;
      requestRef.current = generation;
      cancelRetry();
      retryRef.current = { attempts: 0, timer: 0, handling: false, resumeAt: 0 };
      clearStallGuards();
      const priorTrack =
        currentIndexRef.current >= 0 ? list[currentIndexRef.current] ?? null : null;
      if (priorTrack && priorTrack.id !== track.id) {
        setPreviousTrack(priorTrack);
      }
      currentIndexRef.current = index;
      reportedPlayRef.current = "";
      setCurrentIndex(index);
      setCurrentTime(0);
      setDuration(0);
      setError(null);
      const source = audioURL(track);
      currentSrcRef.current = source;
      playRequestedRef.current = autoplay;
      setActualPlaying(false);
      audio.pause();
      audio.src = source;
      audio.load();
      if (autoplay) {
        void ensureAudioGraph();
        startPlayback(generation);
        armPlaybackGuard(generation);
      }
    },
    [
      armPlaybackGuard,
      audio,
      cancelRetry,
      clearStallGuards,
      ensureAudioGraph,
      setActualPlaying,
      startPlayback,
    ],
  );

  const resumePlayback = useCallback(() => {
    const list = tracksRef.current;
    if (list.length === 0) {
      return;
    }
    if (currentIndexRef.current < 0) {
      const playlist = playlistRef.current;
      playTrack(playlist.length > 0 ? playlist[0] : 0, true);
      return;
    }
    const generation = requestRef.current;
    cancelRetry();
    clearStallGuards();
    retryRef.current = { attempts: 0, timer: 0, handling: false, resumeAt: 0 };
    setError(null);
    if (audio.error !== null) {
      audio.pause();
      audio.load();
    }
    void ensureAudioGraph();
    startPlayback(generation);
    armPlaybackGuard(generation);
  }, [
    armPlaybackGuard,
    audio,
    cancelRetry,
    clearStallGuards,
    ensureAudioGraph,
    playTrack,
    startPlayback,
  ]);

  const toggle = useCallback(() => {
    const list = tracksRef.current;
    if (list.length === 0) {
      return;
    }
    if (retryingRef.current) {
      pausePlayback(true);
      return;
    }
    if (playingRef.current || playRequestedRef.current) {
      pausePlayback();
    } else {
      resumePlayback();
    }
  }, [pausePlayback, resumePlayback]);

  const queueFor = useCallback((index: number) => {
    return queueForIndex(index, playlistRef.current, allIndicesRef.current);
  }, []);

  const next = useCallback(() => {
    const index = resolveNextIndex(
      currentIndexRef.current,
      playlistRef.current,
      allIndicesRef.current,
    );
    if (index < 0) {
      return;
    }
    playTrack(index, true);
  }, [playTrack]);

  const previous = useCallback(() => {
    const list = tracksRef.current;
    if (list.length === 0) {
      return;
    }
    const queue = queueFor(currentIndexRef.current);
    if (queue.length === 0) {
      return;
    }
    const found = queue.indexOf(currentIndexRef.current);
    const position = found >= 0 ? found : 0;
    const index = queue[(position - 1 + queue.length) % queue.length];
    playTrack(index, true);
  }, [playTrack, queueFor]);

  useEffect(() => {
    if (!prefetchEnabled || !isPlaying || !Number.isFinite(duration) || duration <= 0) {
      return;
    }
    if (duration - currentTime > NEXT_TRACK_PREFETCH_LEAD_SECONDS) {
      return;
    }
    const nextIndex = resolveNextIndex(
      currentIndexRef.current,
      playlistRef.current,
      allIndicesRef.current,
    );
    if (nextIndex < 0 || nextIndex === currentIndexRef.current) {
      return;
    }
    scheduleNextPrefetch(tracksRef.current[nextIndex]);
  }, [currentIndex, currentTime, duration, isPlaying, playlistIndices, prefetchEnabled, tracks]);

  const seek = useCallback(
    (seconds: number) => {
      if (currentIndexRef.current < 0 || !Number.isFinite(seconds)) {
        return;
      }
      const maximum = Number.isFinite(audio.duration) ? audio.duration : seconds;
      const target = Math.min(Math.max(seconds, 0), maximum);
      seekingRef.current = true;
      audio.currentTime = target;
      setCurrentTime(target);
      window.setTimeout(() => {
        seekingRef.current = false;
      }, 250);
    },
    [audio],
  );

  const clearError = useCallback(() => setError(null), []);
  const getCurrentTime = useCallback(() => audio.currentTime || 0, [audio]);
  const isCurrentSource = useCallback(
    () => !currentSrcRef.current || !audio.currentSrc || audio.currentSrc === currentSrcRef.current,
    [audio],
  );

  useEffect(() => {
    const onPlay = () => {
      if (contextRef.current?.state === "suspended") {
        void contextRef.current.resume().catch(() => undefined);
      }
    };
    const onPause = () => {
      if (!audio.paused) {
        return;
      }
      const hadRetry = retryingRef.current || retryRef.current.attempts > 0;
      cancelRetry();
      playRequestedRef.current = false;
      clearStallGuards();
      setActualPlaying(false);
      if (hadRetry) {
        setError(null);
      }
    };
    const onPlaying = () => {
      if (!playRequestedRef.current || !isCurrentSource() || audio.paused) {
        return;
      }
      retryRef.current.attempts = 0;
      retryingRef.current = false;
      setError(null);
      setActualPlaying(true);
      clearStallGuards();
      const track = tracksRef.current[currentIndexRef.current];
      if (track && reportedPlayRef.current !== track.id) {
        reportedPlayRef.current = track.id;
        recordPlay(track);
      }
      void ensureAudioGraph(true);
    };
    const onWaiting = () => {
      if (!isCurrentSource()) {
        return;
      }
      setActualPlaying(false);
      if (playRequestedRef.current && !retryingRef.current) {
        armPlaybackGuard(requestRef.current);
      }
    };
    const onDataEvent = () => {
      if (playRequestedRef.current && !retryingRef.current) {
        armPlaybackGuard(requestRef.current);
      }
    };
    const onTimeUpdate = () => {
      if (!seekingRef.current) {
        setCurrentTime(audio.currentTime || 0);
      }
    };
    const onDurationChange = () => {
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    };
    const onLoadedMetadata = () => {
      clearLoadGuard();
      onDurationChange();
      onDataEvent();
    };
    const onLoadedData = () => {
      clearLoadGuard();
      onDataEvent();
    };
    const onReady = () => {
      armPlaybackGuard(requestRef.current);
    };
    const onEnded = () => {
      if (!audio.ended || !isCurrentSource()) {
        return;
      }
      clearStallGuards();
      setActualPlaying(false);
      const before = requestRef.current;
      next();
      if (requestRef.current === before) {
        playRequestedRef.current = false;
        syncTransport();
      }
    };
    const onError = () => {
      if (!isCurrentSource()) {
        return;
      }
      console.error("audio element error", audio.error);
      setActualPlaying(false);
      const kind = classifyMediaError(audio);
      if (!kind) {
        return;
      }
      handleFailureRef.current(requestRef.current, kind);
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("waiting", onWaiting);
    audio.addEventListener("stalled", onDataEvent);
    audio.addEventListener("progress", onDataEvent);
    audio.addEventListener("suspend", onDataEvent);
    audio.addEventListener("abort", onDataEvent);
    audio.addEventListener("emptied", onDataEvent);
    audio.addEventListener("seeking", onDataEvent);
    audio.addEventListener("seeked", onDataEvent);
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("durationchange", onDurationChange);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("loadeddata", onLoadedData);
    audio.addEventListener("canplay", onReady);
    audio.addEventListener("canplaythrough", onReady);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("waiting", onWaiting);
      audio.removeEventListener("stalled", onDataEvent);
      audio.removeEventListener("progress", onDataEvent);
      audio.removeEventListener("suspend", onDataEvent);
      audio.removeEventListener("abort", onDataEvent);
      audio.removeEventListener("emptied", onDataEvent);
      audio.removeEventListener("seeking", onDataEvent);
      audio.removeEventListener("seeked", onDataEvent);
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("durationchange", onDurationChange);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("loadeddata", onLoadedData);
      audio.removeEventListener("canplay", onReady);
      audio.removeEventListener("canplaythrough", onReady);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [
    armPlaybackGuard,
    audio,
    cancelRetry,
    clearLoadGuard,
    clearStallGuards,
    ensureAudioGraph,
    isCurrentSource,
    next,
    setActualPlaying,
    syncTransport,
  ]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) {
      return;
    }
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      ["play", () => {
        if (playingRef.current) {
          return;
        }
        if (retryingRef.current || !playRequestedRef.current) {
          resumePlayback();
        }
      }],
      ["pause", () => pausePlayback()],
      ["previoustrack", () => previous()],
      ["nexttrack", () => next()],
      ["seekbackward", (details) => seek(audio.currentTime - (details.seekOffset || 10))],
      ["seekforward", (details) => seek(audio.currentTime + (details.seekOffset || 10))],
      ["seekto", (details) => {
        if (typeof details.seekTime === "number") {
          seek(details.seekTime);
        }
      }],
    ];
    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    }
    return () => {
      for (const [action] of handlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {}
      }
    };
  }, [audio, next, pausePlayback, previous, resumePlayback, seek]);

  const currentTrack = currentIndex >= 0 ? tracks[currentIndex] ?? null : null;
  const coverArtworkURL = useCoverObjectURL(currentTrack, "large");

  useEffect(() => {
    document.title = currentTrack
      ? `${currentTrack.title}${currentTrack.artist ? ` · ${currentTrack.artist}` : ""} — ${appName}`
      : `${appName} · 本地音乐`;
    if (!("mediaSession" in navigator)) {
      return;
    }
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist || "未知艺术家",
      album: currentTrack.album || "",
      artwork: currentTrack.hasCover && coverArtworkURL
        ? [
            {
              src: coverArtworkURL,
              sizes: "720x720",
              type: "image/jpeg",
            },
          ]
        : [],
    });
  }, [appName, coverArtworkURL, currentTrack]);

  useEffect(() => {
    return () => {
      cancelRetry();
      clearStallGuards();
      playRequestedRef.current = false;
      playingRef.current = false;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      const stream = captureStreamRef.current;
      if (stream && captureAddTrackRef.current) {
        stream.removeEventListener("addtrack", captureAddTrackRef.current);
      }
      sourceRef.current?.disconnect();
      silentSinkRef.current?.disconnect();
      analyserRef.current?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      if (contextRef.current) {
        void contextRef.current.close().catch(() => undefined);
      }
    };
  }, [audio, cancelRetry, clearStallGuards]);

  return {
    currentTrack,
    previousTrack,
    currentIndex,
    isPlaying,
    buffering,
    retrying,
    currentTime,
    duration,
    getCurrentTime,
    error,
    analyser,
    audioGraph,
    playTrack,
    toggle,
    next,
    previous,
    seek,
    clearError,
  };
}
