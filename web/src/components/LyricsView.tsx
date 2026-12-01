import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { fetchLyrics } from "../lib/api";
import { lyricIndexAtTime, parseLRC } from "../lib/lrc";
import type { LyricDocument, LyricLine, Track } from "../types";
import { MusicNoteIcon, SparkIcon } from "./Icons";

const EMPTY_LINES: LyricLine[] = [];
const LYRIC_CACHE_LIMIT = 24;
const lyricCache = new Map<string, LyricDocument | null>();
const REDUCED_MOTION =
  typeof window === "undefined"
    ? null
    : window.matchMedia("(prefers-reduced-motion: reduce)");

interface LyricsViewProps {
  track: Track;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  instrumental: boolean;
  getCurrentTime: () => number;
  onSeek: (seconds: number) => void;
}

interface LyricState {
  trackId: string;
  document: LyricDocument | null;
  loading: boolean;
  error: string | null;
}

function lyricCacheKey(track: Track): string {
  return `${track.id}@${track.revision}`;
}

function rememberLyrics(track: Track, document: LyricDocument | null): void {
  const key = lyricCacheKey(track);
  lyricCache.delete(key);
  lyricCache.set(key, document);
  while (lyricCache.size > LYRIC_CACHE_LIMIT) {
    const oldest = lyricCache.keys().next();
    if (oldest.done) {
      break;
    }
    lyricCache.delete(oldest.value);
  }
}

export function LyricsView({
  track,
  currentTime,
  duration,
  isPlaying,
  instrumental,
  getCurrentTime,
  onSeek,
}: LyricsViewProps) {
  const [retryToken, setRetryToken] = useState(0);
  const [lyrics, setLyrics] = useState<LyricState>(() => initialLyricState(track));
  const [scrolling, setScrolling] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastAlignedIndexRef = useRef(-1);
  const pauseAutoScrollUntilRef = useRef(0);
  const scrollingRef = useRef(false);
  const manualScrollingRef = useRef(false);
  const scrollStopTimerRef = useRef(0);

  const onLyricsScroll = () => {
    if (!manualScrollingRef.current) {
      return;
    }
    window.clearTimeout(scrollStopTimerRef.current);
    scrollStopTimerRef.current = window.setTimeout(() => {
      manualScrollingRef.current = false;
      scrollingRef.current = false;
      setScrolling(false);
    }, 140);
  };

  const beginManualScroll = () => {
    pauseAutoScrollUntilRef.current = Date.now() + 4500;
    manualScrollingRef.current = true;
    if (!scrollingRef.current) {
      scrollingRef.current = true;
      setScrolling(true);
    }
    onLyricsScroll();
  };

  useEffect(() => {
    return () => window.clearTimeout(scrollStopTimerRef.current);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLyrics(initialLyricState(track));
    if (!track.hasLyrics) {
      setLyrics({ trackId: track.id, document: null, loading: false, error: null });
      return () => controller.abort();
    }
    if (lyricCache.has(lyricCacheKey(track))) {
      return () => controller.abort();
    }
    fetchLyrics(track, controller.signal)
      .then((raw) => {
        if (controller.signal.aborted) {
          return;
        }
        const document = raw ? parseLRC(raw) : null;
        rememberLyrics(track, document);
        setLyrics({
          trackId: track.id,
          document,
          loading: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setLyrics({
          trackId: track.id,
          document: null,
          loading: false,
          error: error instanceof Error ? error.message : "歌词加载失败",
        });
      });
    return () => controller.abort();
  }, [retryToken, track.hasLyrics, track.id, track.revision]);

  const visibleLyrics = lyrics.trackId === track.id ? lyrics : initialLyricState(track);

  const lines = visibleLyrics.document?.synced
    ? visibleLyrics.document.lines
    : EMPTY_LINES;

  useLayoutEffect(() => {
    if (!visibleLyrics.document?.synced) {
      lastAlignedIndexRef.current = -1;
      setHighlightIndex(-1);
      return;
    }
    const currentIndex = lyricIndexAtTime(lines, getCurrentTime());
    lastAlignedIndexRef.current = currentIndex;
    setHighlightIndex(currentIndex);
    if (currentIndex >= 0 && Date.now() >= pauseAutoScrollUntilRef.current) {
      scrollLyricLineToPlayhead(scrollRef.current, currentIndex);
    }
  }, [getCurrentTime, lines, visibleLyrics.document]);

  useEffect(() => {
    if (!visibleLyrics.document?.synced) {
      setHighlightIndex(-1);
      return;
    }
    if (!isPlaying) {
      return;
    }
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    let lastIndex = lastAlignedIndexRef.current;
    let frame = 0;
    const tick = () => {
      const actualTime = getCurrentTime();
      const currentIndex = lyricIndexAtTime(lines, actualTime);
      if (currentIndex !== lastIndex) {
        lastIndex = currentIndex;
        lastAlignedIndexRef.current = currentIndex;
        setHighlightIndex(currentIndex);
        if (
          currentIndex >= 0 &&
          Date.now() >= pauseAutoScrollUntilRef.current
        ) {
          scrollLyricLineToPlayhead(container, currentIndex, true);
        }
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [getCurrentTime, isPlaying, lines, visibleLyrics.document]);

  useEffect(() => {
    if (!visibleLyrics.document?.synced) {
      setHighlightIndex(-1);
      return;
    }
    if (isPlaying) {
      return;
    }
    const actualTime = getCurrentTime();
    const currentIndex = lyricIndexAtTime(lines, actualTime);
    setHighlightIndex(currentIndex);
    if (currentIndex !== lastAlignedIndexRef.current) {
      lastAlignedIndexRef.current = currentIndex;
      if (currentIndex >= 0 && Date.now() >= pauseAutoScrollUntilRef.current) {
        scrollLyricLineToPlayhead(scrollRef.current, currentIndex);
      }
    }
  }, [
    currentTime,
    getCurrentTime,
    isPlaying,
    lines,
    visibleLyrics.document,
  ]);

  const synced = Boolean(visibleLyrics.document?.synced);
  const hasLines = Boolean(visibleLyrics.document && visibleLyrics.document.lines.length > 0);
  const playbackLabel = isPlaying ? "PLAYING" : "PAUSED";

  return (
    <section
      className={`view-stage lyrics-view ${scrolling ? "is-scrolling" : ""} ${instrumental ? "is-instrumental" : ""}`}
      aria-label={`${track.title} 的歌词`}
    >
      <div className="view-meta lyrics-meta">
        <div>
          <span className="eyebrow">
            <SparkIcon />
            NOW PLAYING / LYRICS
          </span>
          <h1>{track.title}</h1>
          <p>
            {track.artist || "未知艺术家"}
            {track.album ? ` · ${track.album}` : ""}
            <span className={`playback-state ${isPlaying ? "is-live" : ""}`}>{playbackLabel}</span>
          </p>
        </div>
        <div className="lyrics-state">
          <span>{synced ? "SYNCED LRC" : hasLines ? "PLAIN TEXT" : visibleLyrics.loading ? "LOADING" : "INSTRUMENTAL"}</span>
          <small>
            {formatClock(currentTime)} / {duration > 0 ? formatClock(duration) : "--:--"}
          </small>
        </div>
      </div>

      {instrumental ? (
        <div className="lyrics-instrumental-stage">
          <div className="lyrics-empty lyrics-instrumental-copy">
            <h2>让音乐自己说话</h2>
            <p>这首歌没有内嵌 LRC 歌词。CAVA 正在环绕唱片呼吸。</p>
          </div>
        </div>
      ) : (
        <div className="view-scroll-shell lyrics-scroll-shell">
          <div
            className={`view-scroll lyrics-scroll ${synced ? "is-synced" : "is-unsynced"}`}
            ref={scrollRef}
            onWheel={() => {
              beginManualScroll();
            }}
            onTouchMove={() => {
              beginManualScroll();
            }}
            onScroll={onLyricsScroll}
          >
            <div className="lyrics-spacer" aria-hidden="true" />
            {visibleLyrics.loading ? (
              <div className="lyrics-loading" role="status">
                <span />
                <span />
                <span />
              </div>
            ) : visibleLyrics.error ? (
              <div className="lyrics-empty" role="alert">
                <MusicNoteIcon size={28} />
                <h2>歌词没有抵达</h2>
                <p>{visibleLyrics.error}</p>
                <button type="button" data-gesture-ignore onClick={() => setRetryToken((value) => value + 1)}>
                  重新加载
                </button>
              </div>
            ) : hasLines ? (
              <div className="lyric-lines">
                {visibleLyrics.document?.lines.map((line, index) => {
                  const active = synced && index === highlightIndex;
                  return (
                    <button
                      key={line.id}
                      type="button"
                      className={`lyric-line ${active ? "is-active" : ""}`}
                      disabled={!synced}
                      onClick={() => {
                        if (synced && line.time >= 0) {
                          onSeek(line.time);
                        }
                      }}
                    >
                      <span className="lyric-text">{line.text}</span>
                      {line.translation ? <span className="lyric-translation">{line.translation}</span> : null}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="lyrics-empty">
                <div className="instrumental-mark" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <h2>让音乐自己说话</h2>
                <p>这首歌没有内嵌 LRC 歌词。CAVA 仍会随声音呼吸。</p>
              </div>
            )}
            <div className="lyrics-spacer is-tail" aria-hidden="true" />
          </div>
        </div>
      )}
    </section>
  );
}

function scrollLyricLineToPlayhead(
  container: HTMLDivElement | null,
  index: number,
  animate = false,
): void {
  const line = container?.querySelectorAll<HTMLElement>(".lyric-line")[index];
  if (!container || !line) {
    return;
  }
  const containerRect = container.getBoundingClientRect();
  const vinylRect =
    document.querySelector<HTMLElement>(".vinyl-float")?.getBoundingClientRect();
  const playheadY = vinylRect
    ? vinylRect.top + vinylRect.height / 2
    : containerRect.top + containerRect.height * 0.44;
  const target =
    line.offsetTop + line.offsetHeight / 2 - (playheadY - containerRect.top);
  const maxScroll = container.scrollHeight - container.clientHeight;
  container.scrollTo({
    top: Math.min(Math.max(0, target), maxScroll),
    behavior: animate && !REDUCED_MOTION?.matches ? "smooth" : "auto",
  });
}

function initialLyricState(track: Track): LyricState {
  const cached = lyricCache.get(lyricCacheKey(track));
  if (cached !== undefined) {
    return {
      trackId: track.id,
      document: cached,
      loading: false,
      error: null,
    };
  }
  return {
    trackId: track.id,
    document: null,
    loading: track.hasLyrics,
    error: null,
  };
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}
