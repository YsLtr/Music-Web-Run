import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { audioURL, coverURL } from "../lib/api";
import type { Track } from "../types";

interface AudioContextConstructor {
  new (): AudioContext;
}

const MAX_RETRIES = 2;
const LOAD_STALL_MS = 25000;

const MEDIA_ERR_ABORTED = 1;
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

type FailureKind = "network" | "decode" | "autoplay" | "unsupported";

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
  currentIndex: number;
  isPlaying: boolean;
  buffering: boolean;
  currentTime: number;
  duration: number;
  getCurrentTime: () => number;
  error: string | null;
  analyser: AnalyserNode | null;
  playTrack: (index: number, autoplay?: boolean) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  clearError: () => void;
}

export function usePlayer(tracks: Track[], appName: string, playlistIndices: number[] = []): Player {
  const [audio] = useState(() => {
    const element = new Audio();
    element.preload = "none";
    element.crossOrigin = "anonymous";
    element.setAttribute("playsinline", "");
    return element;
  });
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);

  const tracksRef = useRef(tracks);
  const playlistRef = useRef<number[]>(playlistIndices);
  const allIndicesRef = useRef<number[]>(tracks.map((_, index) => index));
  const currentIndexRef = useRef(-1);
  const contextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const graphReadyRef = useRef(false);
  const seekingRef = useRef(false);
  const requestRef = useRef(0);
  const currentSrcRef = useRef("");
  const loadGuardRef = useRef(0);
  const retryRef = useRef({ attempts: 0, timer: 0, handling: false, resumeAt: 0 });
  const retryingRef = useRef(false);
  const handleFailureRef = useRef<(generation: number, kind: FailureKind) => void>(() => undefined);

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

  const ensureAudioGraph = useCallback(async (): Promise<AnalyserNode | null> => {
    if (graphReadyRef.current && analyserRef.current) {
      if (contextRef.current?.state === "suspended") {
        await contextRef.current.resume().catch(() => undefined);
      }
      return analyserRef.current;
    }
    try {
      const ContextClass =
        window.AudioContext ??
        (window as typeof window & { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
      if (!ContextClass) {
        return null;
      }
      const context = new ContextClass();
      const source = context.createMediaElementSource(audio);
      const node = context.createAnalyser();
      node.fftSize = 2048;
      node.smoothingTimeConstant = 0.6;
      node.minDecibels = -90;
      node.maxDecibels = -10;
      source.connect(node);
      node.connect(context.destination);
      contextRef.current = context;
      analyserRef.current = node;
      graphReadyRef.current = true;
      setAnalyser(node);
      if (context.state === "suspended") {
        await context.resume().catch(() => undefined);
      }
      return node;
    } catch {
      return null;
    }
  }, [audio]);

  const clearLoadGuard = useCallback(() => {
    if (loadGuardRef.current) {
      window.clearTimeout(loadGuardRef.current);
      loadGuardRef.current = 0;
    }
  }, []);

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
        if (audio.readyState >= HTMLMediaElement.HAVE_METADATA || !audio.paused) {
          return;
        }
        handleFailureRef.current(generation, "network");
      }, LOAD_STALL_MS);
    },
    [audio, clearLoadGuard],
  );

  const startPlayback = useCallback(
    (generation: number) => {
      const promise = audio.play();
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
    [audio],
  );

  const handleFailure = useCallback(
    (generation: number, kind: FailureKind) => {
      if (generation !== requestRef.current) {
        return;
      }
      clearLoadGuard();
      const retry = retryRef.current;
      if (kind === "autoplay") {
        cancelRetry();
        setError("浏览器阻止了自动播放，请再次点击播放按钮");
        setIsPlaying(false);
        setBuffering(false);
        return;
      }
      if (kind === "decode") {
        cancelRetry();
        setError("音频解码失败，文件可能损坏或浏览器不支持其编码");
        setIsPlaying(false);
        setBuffering(false);
        return;
      }
      if (retry.handling) {
        return;
      }
      if (kind === "unsupported" || retry.attempts >= MAX_RETRIES) {
        cancelRetry();
        setError(
          kind === "unsupported"
            ? "音频加载失败：可能是 CDN 冷启动超时，也可能是浏览器不支持该格式"
            : "音频加载失败：CDN 首包超时或网络中断，请重试",
        );
        setIsPlaying(false);
        setBuffering(false);
        return;
      }
      retry.handling = true;
      retryingRef.current = true;
      retry.attempts += 1;
      retry.resumeAt = Number.isFinite(audio.currentTime) && audio.currentTime > 0.5 ? audio.currentTime : 0;
      const attempt = retry.attempts;
      setError(`CDN 冷启动超时，正在重试（${attempt}/${MAX_RETRIES}）…`);
      setBuffering(true);
      setIsPlaying(false);
      retry.timer = window.setTimeout(() => {
        retry.timer = 0;
        retry.handling = false;
        if (generation !== requestRef.current) {
          retryingRef.current = false;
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
        setBuffering(true);
        void ensureAudioGraph();
        armLoadGuard(generation);
        startPlayback(generation);
      }, 1000 * attempt);
    },
    [armLoadGuard, audio, cancelRetry, clearLoadGuard, ensureAudioGraph, startPlayback],
  );

  useEffect(() => {
    handleFailureRef.current = handleFailure;
  }, [handleFailure]);

  const playTrack = useCallback(
    (index: number, autoplay = true) => {
      const list = tracksRef.current;
      const track = list[index];
      if (!track) {
        return;
      }
      const generation = requestRef.current + 1;
      requestRef.current = generation;
      cancelRetry();
      retryRef.current = { attempts: 0, timer: 0, handling: false, resumeAt: 0 };
      clearLoadGuard();
      currentIndexRef.current = index;
      setCurrentIndex(index);
      setCurrentTime(0);
      setDuration(0);
      setError(null);
      setBuffering(autoplay);
      const source = audioURL(track);
      currentSrcRef.current = source;
      audio.pause();
      audio.src = source;
      audio.load();
      if (autoplay) {
        void ensureAudioGraph();
        armLoadGuard(generation);
        startPlayback(generation);
      }
    },
    [armLoadGuard, audio, cancelRetry, clearLoadGuard, ensureAudioGraph, startPlayback],
  );

  const toggle = useCallback(() => {
    const list = tracksRef.current;
    if (list.length === 0) {
      return;
    }
    if (currentIndexRef.current < 0) {
      const playlist = playlistRef.current;
      playTrack(playlist.length > 0 ? playlist[0] : 0, true);
      return;
    }
    if (audio.paused) {
      const generation = requestRef.current;
      cancelRetry();
      retryRef.current = { attempts: 0, timer: 0, handling: false, resumeAt: 0 };
      setError(null);
      void ensureAudioGraph();
      armLoadGuard(generation);
      startPlayback(generation);
    } else {
      audio.pause();
    }
  }, [armLoadGuard, audio, cancelRetry, ensureAudioGraph, playTrack, startPlayback]);

  const queueFor = useCallback((index: number) => {
    const playlist = playlistRef.current;
    if (index >= 0 && playlist.includes(index)) {
      return playlist;
    }
    return allIndicesRef.current;
  }, []);

  const next = useCallback(() => {
    const list = tracksRef.current;
    if (list.length === 0) {
      return;
    }
    const queue = queueFor(currentIndexRef.current);
    if (queue.length === 0) {
      return;
    }
    const position = queue.indexOf(currentIndexRef.current);
    const index = queue[(position + 1 + queue.length) % queue.length];
    playTrack(index, true);
  }, [playTrack, queueFor]);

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

  useEffect(() => {
    const onPlay = () => {
      setIsPlaying(true);
      setBuffering(false);
      clearLoadGuard();
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "playing";
      }
      if (contextRef.current?.state === "suspended") {
        void contextRef.current.resume().catch(() => undefined);
      }
    };
    const onPause = () => {
      setIsPlaying(false);
      if (!retryingRef.current) {
        setBuffering(false);
        clearLoadGuard();
      }
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "paused";
      }
    };
    const onPlaying = () => {
      clearLoadGuard();
      retryRef.current.attempts = 0;
      retryingRef.current = false;
      setBuffering(false);
      setError(null);
    };
    const onWaiting = () => {
      setBuffering(true);
      if (!audio.paused && audio.readyState < HTMLMediaElement.HAVE_METADATA) {
        armLoadGuard(requestRef.current);
      }
    };
    const onProgress = () => {
      if (!audio.paused && audio.readyState < HTMLMediaElement.HAVE_METADATA) {
        armLoadGuard(requestRef.current);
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
    };
    const onReady = () => clearLoadGuard();
    const onEnded = () => {
      clearLoadGuard();
      next();
    };
    const onError = () => {
      if (currentSrcRef.current && audio.currentSrc && audio.currentSrc !== currentSrcRef.current) {
        return;
      }
      console.error("audio element error", audio.error);
      const kind = classifyMediaError(audio);
      if (!kind) {
        setBuffering(false);
        return;
      }
      handleFailureRef.current(requestRef.current, kind);
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("waiting", onWaiting);
    audio.addEventListener("stalled", onWaiting);
    audio.addEventListener("progress", onProgress);
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("durationchange", onDurationChange);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("loadeddata", onReady);
    audio.addEventListener("canplay", onReady);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("waiting", onWaiting);
      audio.removeEventListener("stalled", onWaiting);
      audio.removeEventListener("progress", onProgress);
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("durationchange", onDurationChange);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("loadeddata", onReady);
      audio.removeEventListener("canplay", onReady);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [armLoadGuard, audio, clearLoadGuard, next]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) {
      return;
    }
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      ["play", () => toggle()],
      ["pause", () => audio.pause()],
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
  }, [audio, next, previous, seek, toggle]);

  const currentTrack = currentIndex >= 0 ? tracks[currentIndex] ?? null : null;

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
      artwork: currentTrack.hasCover
        ? [
            {
              src: coverURL(currentTrack, "large"),
              sizes: "720x720",
              type: "image/jpeg",
            },
          ]
        : [],
    });
  }, [appName, currentTrack]);

  useEffect(() => {
    return () => {
      cancelRetry();
      clearLoadGuard();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      if (contextRef.current) {
        void contextRef.current.close().catch(() => undefined);
      }
    };
  }, [audio, cancelRetry, clearLoadGuard]);

  return {
    currentTrack,
    currentIndex,
    isPlaying,
    buffering,
    currentTime,
    duration,
    getCurrentTime,
    error,
    analyser,
    playTrack,
    toggle,
    next,
    previous,
    seek,
    clearError,
  };
}
