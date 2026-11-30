import { useEffect, useRef, useState } from "preact/hooks";
import type { Theme } from "../lib/colors";
import { coverURL, fetchLyrics } from "../lib/api";
import { activeLyricIndex, parseLRC } from "../lib/lrc";
import type { LyricDocument, Track } from "../types";
import { Cava } from "./Cava";
import { MusicNoteIcon, SparkIcon } from "./Icons";

interface LyricsViewProps {
  track: Track;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  analyser: AnalyserNode | null;
  theme: Theme;
  cavaEnabled: boolean;
  onCavaChange: (enabled: boolean) => void;
  onSeek: (seconds: number) => void;
}

interface LyricState {
  trackId: string;
  document: LyricDocument | null;
  loading: boolean;
  error: string | null;
}

interface Gesture {
  pointerId: number;
  startX: number;
  startY: number;
  width: number;
  height: number;
  closing: boolean;
  moved: boolean;
  progress: number;
}

const GESTURE_THRESHOLD = 0.86;

export function LyricsView({
  track,
  currentTime,
  duration,
  isPlaying,
  analyser,
  theme,
  cavaEnabled,
  onCavaChange,
  onSeek,
}: LyricsViewProps) {
  const [retryToken, setRetryToken] = useState(0);
  const [lyrics, setLyrics] = useState<LyricState>(() => initialLyricState(track));
  const [holding, setHolding] = useState(false);
  const [dragging, setDragging] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number>(0);
  const pauseAutoScrollUntilRef = useRef(0);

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

  const activeIndex =
    visibleLyrics.document && visibleLyrics.document.synced
      ? activeLyricIndex(visibleLyrics.document.lines, currentTime)
      : -1;

  useEffect(() => {
    if (activeIndex < 0 || Date.now() < pauseAutoScrollUntilRef.current) {
      return;
    }
    const container = scrollRef.current;
    const line = container?.querySelector<HTMLElement>(`[data-lyric-index="${activeIndex}"]`);
    if (!container || !line) {
      return;
    }
    const target = line.offsetTop - container.clientHeight * 0.44;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({ top: Math.max(0, target), behavior: reduceMotion ? "auto" : "smooth" });
  }, [activeIndex, visibleLyrics.document]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    const onMove = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) {
        return;
      }
      const deltaX = event.clientX - gesture.startX;
      const deltaY = event.clientY - gesture.startY;
      if (!gesture.moved && Math.abs(deltaX) + Math.abs(deltaY) < 9) {
        return;
      }
      const directional = gesture.closing
        ? (-deltaX + deltaY) / Math.SQRT2
        : (deltaX - deltaY) / Math.SQRT2;
      if (directional <= 3 && !gesture.moved) {
        return;
      }
      event.preventDefault();
      if (!gesture.moved) {
        gesture.moved = true;
        setDragging(true);
      }
      const travel = Math.max(140, Math.min(gesture.width, gesture.height) * 0.72);
      const progress = Math.min(Math.max(directional / travel, 0), 1);
      gesture.progress = progress;
      if (gesture.closing) {
        const followX = Math.min(Math.max(deltaX * 0.9, -gesture.width), gesture.width);
        const followY = Math.min(Math.max(deltaY * 0.9, -gesture.height), gesture.height);
        root.style.setProperty("--cava-follow-x", `${followX.toFixed(1)}px`);
        root.style.setProperty("--cava-follow-y", `${followY.toFixed(1)}px`);
      }
      root.style.setProperty("--cava-wipe", `${gesture.progress * 68}%`);
      root.style.setProperty("--summon-progress", `${gesture.progress * 100}%`);
      suppressClickRef.current = true;
    };

    const finishGesture = (event: PointerEvent, cancelled: boolean) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) {
        return;
      }
      if (!cancelled && gesture.moved) {
        if (gesture.progress >= GESTURE_THRESHOLD) {
          onCavaChange(!gesture.closing);
        }
      }
      root.style.setProperty("--cava-wipe", "0%");
      root.style.setProperty("--summon-progress", "0%");
      root.style.setProperty("--cava-follow-x", "0px");
      root.style.setProperty("--cava-follow-y", "0px");
      gestureRef.current = null;
      setDragging(false);
      setHolding(false);
      document.documentElement.classList.remove("is-cava-gesture");
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 300);
    };

    const onUp = (event: PointerEvent) => finishGesture(event, false);
    const onCancel = (event: PointerEvent) => finishGesture(event, true);
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.clearTimeout(suppressTimerRef.current);
      document.documentElement.classList.remove("is-cava-gesture");
    };
  }, [onCavaChange]);

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const target = event.target as Element | null;
    if (target?.closest("[data-gesture-ignore]")) {
      return;
    }
    const root = rootRef.current;
    if (!root) {
      return;
    }
    const bounds = root.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / Math.max(bounds.width, 1);
    const y = (event.clientY - bounds.top) / Math.max(bounds.height, 1);
    const validStart = cavaEnabled ? x > 0.5 && y < 0.6 : x < 0.5 && y > 0.4;
    if (!validStart) {
      return;
    }
    if (gestureRef.current) {
      return;
    }
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("is-cava-gesture");
    root.style.setProperty("--cava-follow-x", "0px");
    root.style.setProperty("--cava-follow-y", "0px");
    setHolding(true);
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: bounds.width,
      height: bounds.height,
      closing: cavaEnabled,
      moved: false,
      progress: 0,
    };
  };

  const cover = coverURL(track, "large");
  const synced = Boolean(visibleLyrics.document?.synced);
  const hasLines = Boolean(visibleLyrics.document && visibleLyrics.document.lines.length > 0);
  const playbackLabel = isPlaying ? "PLAYING" : "PAUSED";

  return (
    <section
      className={`lyrics-view ${dragging ? "is-cava-dragging" : ""} ${holding ? "is-cava-holding" : ""}`}
      aria-label={`${track.title} 的歌词`}
      ref={rootRef}
      onPointerDown={onPointerDown}
      onClickCapture={(event) => {
        if (suppressClickRef.current) {
          event.preventDefault();
          event.stopPropagation();
          suppressClickRef.current = false;
        }
      }}
    >
      <div className="lyrics-ambient" style={{ backgroundImage: `url("${cover}")` }} aria-hidden="true" />
      <div className="lyrics-veil" aria-hidden="true" />
      <div className="lyrics-grid" aria-hidden="true" />

      <div className="lyrics-meta">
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

      <div
        className={`lyrics-scroll ${synced ? "is-synced" : "is-unsynced"}`}
        ref={scrollRef}
        onWheel={() => {
          pauseAutoScrollUntilRef.current = Date.now() + 4500;
        }}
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
              const active = synced && index === activeIndex;
              return (
                <button
                  key={line.id}
                  type="button"
                  className={`lyric-line ${active ? "is-active" : ""}`}
                  data-lyric-index={index}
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

      {cavaEnabled ? (
        <>
          <Cava
            analyser={analyser}
            playing={isPlaying}
            frozen={dragging}
            trackId={track.id}
            accent={theme.accent}
            secondary={theme.secondary}
          />
          <div className="cava-hint" aria-hidden="true">
            <span className="cava-mark">CAVA</span>
            <span>17° / 右上 → 左下 按住划过即可收起</span>
          </div>
        </>
      ) : (
        <button
          type="button"
          className="cava-return-hint"
          onClick={() => onCavaChange(true)}
          aria-label="重新开启 CAVA 音乐可视化"
        >
          <span className="cava-mark">CAVA OFF</span>
          <span>左下 → 右上 划动重新开启</span>
        </button>
      )}
    </section>
  );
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
