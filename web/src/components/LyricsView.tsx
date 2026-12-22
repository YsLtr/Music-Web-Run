import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { lyricIndexAtTime } from "../lib/lrc";
import { getCachedLyrics, loadLyrics } from "../lib/lyrics";
import { copyTrackLink } from "../lib/share";
import {
  isVisualActivityActive,
  subscribeVisualActivity,
} from "../lib/visualActivity";
import type { LyricDocument, LyricLine, Track } from "../types";
import { MusicNoteIcon } from "./Icons";

const EMPTY_LINES: LyricLine[] = [];
const DOUBLE_TAP_INTERVAL_MS = 450;
const DOUBLE_TAP_DISTANCE = 40;
const TAP_MOVE_TOLERANCE = 24;
const REDUCED_MOTION =
  typeof window === "undefined"
    ? null
    : window.matchMedia("(prefers-reduced-motion: reduce)");

interface LyricsViewProps {
  track: Track;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  buffering: boolean;
  retrying: boolean;
  getCurrentTime: () => number;
  onSeek: (seconds: number) => void;
}

interface LyricState {
  trackId: string;
  document: LyricDocument | null;
  loading: boolean;
  error: string | null;
}

export function LyricsView({
  track,
  currentTime,
  duration,
  isPlaying,
  buffering,
  retrying,
  getCurrentTime,
  onSeek,
}: LyricsViewProps) {
  const [retryToken, setRetryToken] = useState(0);
  const [lyrics, setLyrics] = useState<LyricState>(() => initialLyricState(track));
  const [scrolling, setScrolling] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastAlignedIndexRef = useRef(-1);
  const pauseAutoScrollUntilRef = useRef(0);
  const scrollingRef = useRef(false);
  const manualScrollingRef = useRef(false);
  const scrollStopTimerRef = useRef(0);
  const copyStateTimerRef = useRef(0);
  const tapStartRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);

  const copyLink = () => {
    void copyTrackLink(track.id).then((copied) => {
      setCopyState(copied ? "copied" : "failed");
      window.clearTimeout(copyStateTimerRef.current);
      copyStateTimerRef.current = window.setTimeout(() => setCopyState("idle"), 1600);
    });
  };

  const handleTitlePointerDown = (event: PointerEvent) => {
    if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    tapStartRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
  };

  const handleTitlePointerUp = (event: PointerEvent) => {
    if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    const start = tapStartRef.current;
    tapStartRef.current = null;
    if (!start || start.pointerId !== event.pointerId) {
      return;
    }
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_MOVE_TOLERANCE) {
      lastTapRef.current = null;
      return;
    }
    const now = Date.now();
    const previous = lastTapRef.current;
    if (
      previous &&
      now - previous.time <= DOUBLE_TAP_INTERVAL_MS &&
      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= DOUBLE_TAP_DISTANCE
    ) {
      lastTapRef.current = null;
      if (event.pointerType !== "mouse") {
        event.preventDefault();
      }
      copyLink();
      return;
    }
    lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
  };

  const handleTitlePointerCancel = () => {
    tapStartRef.current = null;
    lastTapRef.current = null;
  };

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
    return () => {
      window.clearTimeout(scrollStopTimerRef.current);
      window.clearTimeout(copyStateTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLyrics(initialLyricState(track));
    if (!track.hasLyrics) {
      setLyrics({ trackId: track.id, document: null, loading: false, error: null });
      return () => {
        cancelled = true;
      };
    }
    if (getCachedLyrics(track) !== undefined) {
      return () => {
        cancelled = true;
      };
    }
    loadLyrics(track)
      .then((document) => {
        if (cancelled) {
          return;
        }
        setLyrics({
          trackId: track.id,
          document,
          loading: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setLyrics({
          trackId: track.id,
          document: null,
          loading: false,
          error: error instanceof Error ? error.message : "歌词加载失败",
        });
      });
    return () => {
      cancelled = true;
    };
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
    let cancelled = false;
    const tick = () => {
      frame = 0;
      if (cancelled || !isVisualActivityActive()) {
        return;
      }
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

    const resume = () => {
      if (cancelled || !isVisualActivityActive()) {
        return;
      }
      if (!frame) {
        frame = window.requestAnimationFrame(tick);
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

    resume();

    return () => {
      cancelled = true;
      unsubscribe();
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
    };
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
  const playbackLabel = retrying ? "RETRYING" : buffering ? "LOADING" : isPlaying ? "PLAYING" : "PAUSED";

  return (
    <section
      className={`view-stage lyrics-view ${scrolling ? "is-scrolling" : ""}`}
      aria-label={`${track.title} 的歌词`}
    >
      <div className="view-meta lyrics-meta">
        <div>
          <h1
            onPointerDown={handleTitlePointerDown}
            onPointerUp={handleTitlePointerUp}
            onPointerCancel={handleTitlePointerCancel}
            title="双击复制歌曲链接"
          >
            {track.title}
          </h1>
          <p>
            {track.artist || "未知艺术家"}
            {track.album ? ` · ${track.album}` : ""}
            <span className={`playback-state ${isPlaying ? "is-live" : ""}`}>{playbackLabel}</span>
            {copyState !== "idle" ? (
              <span className={`playback-state ${copyState === "copied" ? "is-live" : ""}`} role="status">
                {copyState === "copied" ? "链接已复制" : "复制失败"}
              </span>
            ) : null}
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
          ) : null}
          <div className="lyrics-spacer is-tail" aria-hidden="true" />
        </div>
      </div>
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
  const app = document.querySelector<HTMLElement>(".app-shell");
  const vinylRect =
    document.querySelector<HTMLElement>(".vinyl-float")?.getBoundingClientRect();
  const dockedMini =
    (app?.classList.contains("is-portrait-mobile") ?? false) &&
    !app?.classList.contains("is-instrumental-stage");
  const playheadY =
    vinylRect && vinylRect.width > 0 && vinylRect.height > 0 && !dockedMini
      ? vinylRect.top + vinylRect.height / 2
      : containerRect.top + (containerRect.height * 3) / 7;
  const target =
    line.offsetTop + line.offsetHeight / 2 - (playheadY - containerRect.top);
  const maxScroll = container.scrollHeight - container.clientHeight;
  container.scrollTo({
    top: Math.min(Math.max(0, target), maxScroll),
    behavior: animate && !REDUCED_MOTION?.matches ? "smooth" : "auto",
  });
}

function initialLyricState(track: Track): LyricState {
  const cached = getCachedLyrics(track);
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
