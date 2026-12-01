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
  const [scrolling, setScrolling] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pauseAutoScrollUntilRef = useRef(0);
  const scrollingRef = useRef(false);
  const scrollStopTimerRef = useRef(0);

  const onLyricsScroll = () => {
    if (!scrollingRef.current) {
      scrollingRef.current = true;
      setScrolling(true);
    }
    window.clearTimeout(scrollStopTimerRef.current);
    scrollStopTimerRef.current = window.setTimeout(() => {
      scrollingRef.current = false;
      setScrolling(false);
    }, 140);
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
    const containerRect = container.getBoundingClientRect();
    const vinylRect = document.querySelector<HTMLElement>(".vinyl-float")?.getBoundingClientRect();
    const playheadY = vinylRect
      ? vinylRect.top + vinylRect.height / 2
      : containerRect.top + containerRect.height * 0.44;
    const target =
      line.offsetTop + line.offsetHeight / 2 - (playheadY - containerRect.top);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({ top: Math.max(0, target), behavior: reduceMotion ? "auto" : "smooth" });
  }, [activeIndex, visibleLyrics.document]);

  const cover = coverURL(track, "large");
  const synced = Boolean(visibleLyrics.document?.synced);
  const hasLines = Boolean(visibleLyrics.document && visibleLyrics.document.lines.length > 0);
  const playbackLabel = isPlaying ? "PLAYING" : "PAUSED";

  return (
    <section
      className={`lyrics-view ${scrolling ? "is-scrolling" : ""}`}
      aria-label={`${track.title} 的歌词`}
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

      <div className="lyrics-scroll-shell">
        <div
          className={`lyrics-scroll ${synced ? "is-synced" : "is-unsynced"}`}
          ref={scrollRef}
          onWheel={() => {
            pauseAutoScrollUntilRef.current = Date.now() + 4500;
            onLyricsScroll();
          }}
          onTouchMove={() => {
            pauseAutoScrollUntilRef.current = Date.now() + 4500;
            onLyricsScroll();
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
        <div className="lyrics-scroll-fade is-bottom" aria-hidden="true" />
      </div>

      <Cava
        analyser={analyser}
        playing={isPlaying}
        trackId={track.id}
        accent={theme.accent}
        secondary={theme.secondary}
        enabled={cavaEnabled}
        onEnabledChange={onCavaChange}
      />

      {cavaEnabled ? (
        <div className="cava-hint" aria-hidden="true">
          <span className="cava-mark">CAVA</span>
          <span>17° / 在波形显示区按住，向左下完整划过关闭</span>
        </div>
      ) : (
        <button
          type="button"
          className="cava-return-hint"
          onClick={() => onCavaChange(true)}
          aria-label="重新开启 CAVA 音乐可视化"
        >
          <span className="cava-mark">CAVA OFF</span>
          <span>在左侧波形区域向右上划动重新开启</span>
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
