import { useEffect, useRef, useState } from "preact/hooks";
import { fetchLyrics } from "../lib/api";
import { lyricIndexAtTime, parseLRC } from "../lib/lrc";
import type { LyricDocument, LyricLine, Track } from "../types";
import { MusicNoteIcon, SparkIcon } from "./Icons";

const EMPTY_LINES: LyricLine[] = [];
const REDUCED_MOTION =
  typeof window === "undefined"
    ? null
    : window.matchMedia("(prefers-reduced-motion: reduce)");

interface LyricsViewProps {
  track: Track;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  getCurrentTime: () => number;
  onSeek: (seconds: number) => void;
}

interface LyricState {
  trackId: string;
  document: LyricDocument | null;
  loading: boolean;
  error: string | null;
}

interface LyricScrollMetrics {
  targets: number[];
}

export function LyricsView({
  track,
  currentTime,
  duration,
  isPlaying,
  getCurrentTime,
  onSeek,
}: LyricsViewProps) {
  const [retryToken, setRetryToken] = useState(0);
  const [lyrics, setLyrics] = useState<LyricState>(() => initialLyricState(track));
  const [scrolling, setScrolling] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollMetricsRef = useRef<LyricScrollMetrics | null>(null);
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
    fetchLyrics(track, controller.signal)
      .then((raw) => {
        if (controller.signal.aborted) {
          return;
        }
        setLyrics({
          trackId: track.id,
          document: raw ? parseLRC(raw) : null,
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

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [track.id]);

  const lines = visibleLyrics.document?.synced
    ? visibleLyrics.document.lines
    : EMPTY_LINES;

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) {
      scrollMetricsRef.current = null;
      return;
    }
    const measure = () => {
      scrollMetricsRef.current = measureLyricScroll(container);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(container);
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [highlightIndex, lines, visibleLyrics.document]);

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
    let lastIndex = -2;
    let frame = 0;
    const tick = () => {
      const actualTime = getCurrentTime();
      const currentIndex = lyricIndexAtTime(lines, actualTime);
      if (currentIndex !== lastIndex) {
        lastIndex = currentIndex;
        setHighlightIndex(currentIndex);
      }
      if (
        currentIndex >= 0 &&
        Date.now() >= pauseAutoScrollUntilRef.current
      ) {
        applyLyricScroll(
          container,
          lines,
          scrollMetricsRef.current,
          actualTime,
        );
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
    if (currentIndex >= 0 && Date.now() >= pauseAutoScrollUntilRef.current) {
      applyLyricScroll(
        scrollRef.current,
        lines,
        scrollMetricsRef.current,
        actualTime,
      );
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
      className={`view-stage lyrics-view ${scrolling ? "is-scrolling" : ""}`}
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
    </section>
  );
}

function measureLyricScroll(
  container: HTMLDivElement,
): LyricScrollMetrics | null {
  const lineElements = container.querySelectorAll<HTMLElement>(".lyric-line");
  if (lineElements.length === 0) {
    return null;
  }
  const containerRect = container.getBoundingClientRect();
  const vinylRect =
    document.querySelector<HTMLElement>(".vinyl-float")?.getBoundingClientRect();
  const playheadY = vinylRect
    ? vinylRect.top + vinylRect.height / 2
    : containerRect.top + containerRect.height * 0.44;
  const playheadOffset = playheadY - containerRect.top;
  const maxScroll = Math.max(
    0,
    container.scrollHeight - container.clientHeight,
  );
  const targets: number[] = [];
  for (const line of lineElements) {
    const center = line.offsetTop + line.offsetHeight / 2;
    targets.push(
      Math.min(Math.max(0, center - playheadOffset), maxScroll),
    );
  }
  return { targets };
}

function applyLyricScroll(
  container: HTMLDivElement | null,
  lines: LyricLine[],
  metrics: LyricScrollMetrics | null,
  currentTime: number,
): void {
  if (!container || !metrics) {
    return;
  }
  const top = scrollTopAtTime(
    lines,
    metrics.targets,
    container.clientHeight,
    currentTime,
  );
  if (top !== null && Math.abs(container.scrollTop - top) > 0.5) {
    container.scrollTop = top;
  }
}

function scrollTopAtTime(
  lines: LyricLine[],
  targets: number[],
  viewportHeight: number,
  currentTime: number,
): number | null {
  const index = lyricIndexAtTime(lines, currentTime);
  if (index < 0) {
    return null;
  }
  const from = targets[index];
  if (from === undefined) {
    return null;
  }
  if (REDUCED_MOTION?.matches || index >= lines.length - 1) {
    return from;
  }
  const startTime = lines[index].time;
  const nextTime = lines[index + 1].time;
  const to = targets[index + 1] ?? from;
  const span = nextTime - startTime;
  const distance = Math.abs(to - from);
  if (!(span > 0) || !(viewportHeight > 0) || distance === 0) {
    return to;
  }
  const travelRatio = Math.min(1, distance / viewportHeight);
  const duration = span * travelRatio;
  const remaining = nextTime - currentTime;
  if (!(duration > 0) || remaining >= duration) {
    return from;
  }
  const progress = Math.min(Math.max(1 - remaining / duration, 0), 1);
  const eased = progress * progress * (3 - 2 * progress);
  return from + (to - from) * eased;
}

function initialLyricState(track: Track): LyricState {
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
