import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { audioURL, coverURL } from "../lib/api";
import type { Track } from "../types";

interface AudioContextConstructor {
  new (): AudioContext;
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

  const startPlayback = useCallback(() => {
    const promise = audio.play();
    if (promise) {
      promise.catch((playError: unknown) => {
        if (playError instanceof DOMException && playError.name === "AbortError") {
          return;
        }
        console.error("playback failed", playError);
        if (playError instanceof DOMException && playError.name === "NotAllowedError") {
          setError("浏览器阻止了自动播放，请再次点击播放按钮");
        } else if (playError instanceof DOMException && playError.name === "NotSupportedError") {
          setError("浏览器不支持这首歌曲的音频格式");
        } else {
          setError("音频开始播放失败，请检查文件格式与 CDN 的 CORS 配置");
        }
        setIsPlaying(false);
      });
    }
  }, [audio]);

  const playTrack = useCallback(
    (index: number, autoplay = true) => {
      const list = tracksRef.current;
      const track = list[index];
      if (!track) {
        return;
      }
      currentIndexRef.current = index;
      setCurrentIndex(index);
      setCurrentTime(0);
      setDuration(0);
      setError(null);
      setBuffering(autoplay);
      audio.pause();
      audio.src = audioURL(track);
      audio.load();
      if (autoplay) {
        void ensureAudioGraph();
        startPlayback();
      }
    },
    [audio, ensureAudioGraph, startPlayback],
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
      setError(null);
      void ensureAudioGraph();
      startPlayback();
    } else {
      audio.pause();
    }
  }, [audio, ensureAudioGraph, playTrack, startPlayback]);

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
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "playing";
      }
      if (contextRef.current?.state === "suspended") {
        void contextRef.current.resume().catch(() => undefined);
      }
    };
    const onPause = () => {
      setIsPlaying(false);
      setBuffering(false);
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "paused";
      }
    };
    const onPlaying = () => setBuffering(false);
    const onWaiting = () => setBuffering(true);
    const onTimeUpdate = () => {
      if (!seekingRef.current) {
        setCurrentTime(audio.currentTime || 0);
      }
    };
    const onDurationChange = () => {
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    };
    const onEnded = () => {
      next();
    };
    const onError = () => {
      setBuffering(false);
      console.error("audio element error", audio.error);
      setError(
        audio.error
          ? `音频加载失败（${audio.error.code}），请检查文件格式、网络连接或 CDN 的 CORS 配置`
          : "音频加载失败，请检查文件格式、网络连接或 CDN 的 CORS 配置",
      );
      setIsPlaying(false);
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("waiting", onWaiting);
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("durationchange", onDurationChange);
    audio.addEventListener("loadedmetadata", onDurationChange);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("waiting", onWaiting);
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("durationchange", onDurationChange);
      audio.removeEventListener("loadedmetadata", onDurationChange);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [audio, next]);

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
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      if (contextRef.current) {
        void contextRef.current.close().catch(() => undefined);
      }
    };
  }, [audio]);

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
